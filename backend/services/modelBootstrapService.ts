import { execFile, spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { promisify } from 'node:util';
import { getConfig, PATHS } from '../config/env.ts';
import { getDb } from '../database/db.ts';
import { detectHardware, type HardwareProfile } from './hardwareService.ts';
import { writeLog } from './logger.ts';
import { installAptPackagesSerialized, type PackageManagerDeps } from './packageManager.ts';

const execFileAsync = promisify(execFile);

export const DEFAULT_MODEL_REPOSITORY = 'https://huggingface.co/Qwen/Qwen3-0.6B-GGUF';
export const DEFAULT_MODEL_URL =
  'https://huggingface.co/Qwen/Qwen3-0.6B-GGUF/resolve/main/Qwen3-0.6B-Q8_0.gguf';
export const DEFAULT_MODEL_FILENAME = 'Qwen3-0.6B-Q8_0.gguf';
export const DEFAULT_MODEL_SHA256 =
  '9465e63a22add5354d9bb4b99e90117043c7124007664907259bd16d043bb031';
export const DEFAULT_MODEL_BYTES = 639446688;
export const DEFAULT_LLAMACPP_RELEASE_URL =
  'https://github.com/ggml-org/llama.cpp/releases/download/b12925/llama-b12925-bin-ubuntu-x64.tar.gz';

export type BootstrapStage =
  | 'idle'
  | 'checking_local_models'
  | 'preparing_installation'
  | 'downloading_model'
  | 'verifying_model'
  | 'initializing_engine'
  | 'testing_model'
  | 'ready'
  | 'hardware_insufficient'
  | 'download_failed'
  | 'inference_test_failed'
  | 'engine_offline';

export interface BootstrapStatusSnapshot {
  stage: BootstrapStage;
  stageLabel: string;
  progressPercent: number;
  downloadedBytes: number;
  totalBytes: number;
  activeModelId: string | null;
  activeModelName: string | null;
  modelPath: string | null;
  usingDefaultUrl: boolean;
  customModelUrl: string;
  defaultModelRepository: string;
  defaultModelUrl: string;
  engineOnline: boolean;
  engineEndpointConfigured: boolean;
  errorMessage: string | null;
  remediation: string | null;
  lastTestedAt: string | null;
  updatedAt: string;
}

export interface ModelConfigFile {
  version?: string;
  defaultProvider?: string;
  modelsDir?: string;
  defaultModel?: {
    modelId?: string;
    name?: string;
    repository?: string;
    downloadUrl?: string;
    fileName?: string;
    localPath?: string;
    quantization?: string;
    sha256?: string;
    expectedBytes?: number;
    minRamMb?: number;
    minDiskMb?: number;
  };
  customModelUrl?: string;
  context?: {
    contextLength?: number;
    maxTokens?: number;
    threads?: number;
    parallel?: number;
  };
  endpoint?: {
    host?: string;
    port?: number;
    url?: string;
  };
  engine?: {
    binaryDir?: string;
    releaseUrl?: string;
  };
  startup?: {
    autoInstallDefault?: boolean;
    autoStartEngine?: boolean;
    healthTimeoutMs?: number;
  };
  installationStatus?: {
    state?: string;
    message?: string;
    updatedAt?: string | null;
  };
  [key: string]: unknown;
}

const STAGE_LABELS: Record<BootstrapStage, string> = {
  idle: 'Checking local models',
  checking_local_models: 'Checking local models',
  preparing_installation: 'Preparing installation',
  downloading_model: 'Downloading model',
  verifying_model: 'Verifying model',
  initializing_engine: 'Initializing inference engine',
  testing_model: 'Testing model',
  ready: 'Ready',
  hardware_insufficient: 'Hardware insufficient',
  download_failed: 'Installation failed',
  inference_test_failed: 'Installation failed',
  engine_offline: 'Inference engine offline',
};

let statusState: BootstrapStatusSnapshot = {
  stage: 'idle',
  stageLabel: STAGE_LABELS.idle,
  progressPercent: 0,
  downloadedBytes: 0,
  totalBytes: 0,
  activeModelId: null,
  activeModelName: null,
  modelPath: null,
  usingDefaultUrl: true,
  customModelUrl: '',
  defaultModelRepository: DEFAULT_MODEL_REPOSITORY,
  defaultModelUrl: DEFAULT_MODEL_URL,
  engineOnline: false,
  engineEndpointConfigured: false,
  errorMessage: null,
  remediation: null,
  lastTestedAt: null,
  updatedAt: new Date().toISOString(),
};

let activeBootstrapPromise: Promise<void> | null = null;
let managedLlamaProcess: ChildProcess | null = null;
let managedEndpointUrl: string | null = null;
const activeDownloadLocks = new Map<string, Promise<void>>();

export function cleanupStalePartFiles(dirs: string[] = [PATHS.modelsDir, path.join(PATHS.root, 'ai', 'bin')], maxAgeMs = 24 * 60 * 60 * 1000): number {
  let removed = 0;
  const now = Date.now();
  for (const dir of dirs) {
    if (!fs.existsSync(dir)) continue;
    try {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isFile() || !entry.name.endsWith('.part')) continue;
        const full = path.join(dir, entry.name);
        const st = fs.statSync(full);
        if (now - st.mtimeMs > maxAgeMs) {
          fs.rmSync(full, { force: true });
          removed++;
        }
      }
    } catch {
      // ignore unreadable dirs
    }
  }
  return removed;
}

export function readModelConfig(): ModelConfigFile {
  try {
    if (fs.existsSync(PATHS.modelConfigFile)) {
      const raw = fs.readFileSync(PATHS.modelConfigFile, 'utf8');
      return JSON.parse(raw) as ModelConfigFile;
    }
  } catch {
    // Fallback to clean defaults if malformed
  }
  return {
    version: '1.1.0',
    defaultModel: {
      modelId: 'qwen3-0.6b-q8_0',
      name: 'Qwen3-0.6B-Q8_0',
      repository: DEFAULT_MODEL_REPOSITORY,
      downloadUrl: DEFAULT_MODEL_URL,
      fileName: DEFAULT_MODEL_FILENAME,
      localPath: 'ai/models/Qwen3-0.6B-Q8_0.gguf',
      quantization: 'Q8_0',
      sha256: DEFAULT_MODEL_SHA256,
      expectedBytes: DEFAULT_MODEL_BYTES,
      minRamMb: 1536,
      minDiskMb: 1536,
    },
    customModelUrl: '',
    context: { contextLength: 4096, maxTokens: 1024, threads: 4, parallel: 1 },
    endpoint: { host: '127.0.0.1', port: 18080, url: 'http://127.0.0.1:18080' },
  };
}

function writeModelConfig(cfg: ModelConfigFile): void {
  try {
    fs.mkdirSync(path.dirname(PATHS.modelConfigFile), { recursive: true });
    const tmpPath = `${PATHS.modelConfigFile}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(cfg, null, 2) + '\n', { encoding: 'utf8', mode: 0o644 });
    fs.chmodSync(tmpPath, 0o644);
    fs.renameSync(tmpPath, PATHS.modelConfigFile);
  } catch (err) {
    writeLog('WARN', 'Unable to persist ai/model-config.json', {
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

function setStage(
  stage: BootstrapStage,
  patch: Partial<Omit<BootstrapStatusSnapshot, 'stage' | 'stageLabel' | 'updatedAt'>> = {}
): void {
  statusState = {
    ...statusState,
    ...patch,
    stage,
    stageLabel: STAGE_LABELS[stage],
    updatedAt: new Date().toISOString(),
  };

  if (
    stage === 'ready' ||
    stage === 'download_failed' ||
    stage === 'hardware_insufficient' ||
    stage === 'inference_test_failed' ||
    stage === 'engine_offline'
  ) {
    const fileCfg = readModelConfig();
    const nextMessage = patch.errorMessage || STAGE_LABELS[stage];
    if (
      fileCfg.installationStatus?.state !== stage ||
      fileCfg.installationStatus?.message !== nextMessage
    ) {
      fileCfg.installationStatus = {
        state: stage,
        message: nextMessage,
        updatedAt: statusState.updatedAt,
      };
      writeModelConfig(fileCfg);
    }
  }
}

export function resolveEffectiveModelSource(customUrlOverride?: string): {
  url: string;
  usingDefault: boolean;
  fileName: string;
  expectedSha256: string | null;
  expectedBytes: number | null;
} {
  const fileCfg = readModelConfig();
  const rawCustom =
    customUrlOverride !== undefined
      ? customUrlOverride.trim()
      : String(fileCfg.customModelUrl || '').trim();

  if (rawCustom) {
    let parsed: URL;
    try {
      parsed = new URL(rawCustom);
    } catch {
      throw new Error('Custom model URL is not a valid URL.');
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('Custom model URL must use http:// or https://.');
    }
    const base = path.basename(parsed.pathname) || DEFAULT_MODEL_FILENAME;
    const safeName = base.toLowerCase().endsWith('.gguf') ? base.replace(/[^\w.-]+/g, '_') : `${base.replace(/[^\w.-]+/g, '_')}.gguf`;
    const isSameAsDefault = rawCustom === DEFAULT_MODEL_URL;
    return {
      url: rawCustom,
      usingDefault: isSameAsDefault,
      fileName: safeName,
      expectedSha256: isSameAsDefault ? DEFAULT_MODEL_SHA256 : null,
      expectedBytes: isSameAsDefault ? DEFAULT_MODEL_BYTES : null,
    };
  }

  return {
    url: fileCfg.defaultModel?.downloadUrl || DEFAULT_MODEL_URL,
    usingDefault: true,
    fileName: fileCfg.defaultModel?.fileName || DEFAULT_MODEL_FILENAME,
    expectedSha256: fileCfg.defaultModel?.sha256 || DEFAULT_MODEL_SHA256,
    expectedBytes: fileCfg.defaultModel?.expectedBytes || DEFAULT_MODEL_BYTES,
  };
}

export async function validateGgufFile(
  filePath: string,
  options?: { expectedBytes?: number | null; expectedSha256?: string | null; minBytes?: number }
): Promise<{ valid: boolean; reason?: string; sizeBytes: number; sha256?: string }> {
  if (!fs.existsSync(filePath)) {
    return { valid: false, reason: 'Model file does not exist.', sizeBytes: 0 };
  }
  const stat = fs.statSync(filePath);
  const minBytes = options?.minBytes ?? 10 * 1024 * 1024;
  if (!stat.isFile() || stat.size < minBytes) {
    return { valid: false, reason: 'Model file is incomplete or too small.', sizeBytes: stat.size };
  }
  if (options?.expectedBytes && stat.size !== options.expectedBytes) {
    return {
      valid: false,
      reason: `Expected ${options.expectedBytes} bytes, found ${stat.size} bytes.`,
      sizeBytes: stat.size,
    };
  }

  const fd = fs.openSync(filePath, 'r');
  try {
    const header = Buffer.alloc(4);
    fs.readSync(fd, header, 0, 4, 0);
    if (header.toString('ascii') !== 'GGUF') {
      return { valid: false, reason: 'Invalid GGUF file header.', sizeBytes: stat.size };
    }
  } finally {
    fs.closeSync(fd);
  }

  if (options?.expectedSha256) {
    const hash = crypto.createHash('sha256');
    await new Promise<void>((resolve, reject) => {
      const stream = fs.createReadStream(filePath);
      stream.on('data', (chunk) => hash.update(chunk));
      stream.on('end', resolve);
      stream.on('error', reject);
    });
    const digest = hash.digest('hex').toLowerCase();
    if (digest !== options.expectedSha256.toLowerCase()) {
      return {
        valid: false,
        reason: `SHA-256 verification failed (expected ${options.expectedSha256.slice(0, 12)}..., got ${digest.slice(0, 12)}...).`,
        sizeBytes: stat.size,
        sha256: digest,
      };
    }
    return { valid: true, sizeBytes: stat.size, sha256: digest };
  }

  return { valid: true, sizeBytes: stat.size };
}

function findInstalledGgufModels(modelsDir: string = PATHS.modelsDir): Array<{ name: string; filePath: string; sizeBytes: number }> {
  if (!fs.existsSync(modelsDir)) return [];
  const results: Array<{ name: string; filePath: string; sizeBytes: number }> = [];
  for (const entry of fs.readdirSync(modelsDir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.gguf')) continue;
    const full = path.join(modelsDir, entry.name);
    try {
      const stat = fs.statSync(full);
      if (stat.size >= 10 * 1024 * 1024) {
        const fd = fs.openSync(full, 'r');
        const magic = Buffer.alloc(4);
        fs.readSync(fd, magic, 0, 4, 0);
        fs.closeSync(fd);
        if (magic.toString('ascii') === 'GGUF') {
          results.push({ name: entry.name, filePath: full, sizeBytes: stat.size });
        }
      }
    } catch {
      // skip unreadable entry
    }
  }
  return results;
}

async function probeLlamaHealth(baseUrl: string, timeoutMs = 1000): Promise<'ok' | 'loading' | 'offline'> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${baseUrl}/health`, { signal: controller.signal });
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    if (!ct.includes('application/json')) return 'offline';
    const data = (await res.json().catch(() => ({}))) as { status?: string; error?: unknown };
    if (res.ok && (data.status === 'ok' || 'slots_idle' in data)) return 'ok';
    if (res.status === 503 || data.status === 'loading model') return 'loading';
    return 'offline';
  } catch {
    return 'offline';
  } finally {
    clearTimeout(timer);
  }
}

async function probeOllamaOnline(ollamaUrl: string): Promise<Array<{ name: string }>> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 900);
  try {
    const res = await fetch(`${ollamaUrl}/api/tags`, { signal: controller.signal });
    if (!res.ok) return [];
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    if (!ct.includes('application/json')) return [];
    const data = (await res.json()) as { models?: Array<{ name?: string }> };
    return Array.isArray(data.models) ? data.models.filter((m): m is { name: string } => Boolean(m.name)) : [];
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

async function isPortFreeOnLoopback(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    srv.once('listening', () => {
      srv.close(() => resolve(true));
    });
    srv.listen(port, '127.0.0.1');
  });
}

async function findFreeLoopbackPort(preferredPort = 18080): Promise<number> {
  for (let p = preferredPort; p < preferredPort + 20; p++) {
    if (await isPortFreeOnLoopback(p)) return p;
  }
  throw new Error('No available loopback port found for local llama-server.');
}

const SHARED_LIB_TO_APT_PACKAGE: Record<string, string> = {
  'libgomp.so.1': 'libgomp1',
  'libstdc++.so.6': 'libstdc++6',
  'libgcc_s.so.1': 'libgcc-s1',
  'libssl.so.3': 'libssl3',
  'libcrypto.so.3': 'libssl3',
  'libcurl.so.4': 'libcurl4',
};

export interface BinarySharedLibCheckResult {
  ok: boolean;
  executable: boolean;
  missingLibraries: string[];
  requiredPackages: string[];
  libgompDiscoverable: boolean;
  archMatched: boolean;
  lddOutput: string;
}

export interface LlamaRuntimeDepsOptions {
  execFn?: (
    file: string,
    args: string[],
    options?: { timeout?: number; env?: NodeJS.ProcessEnv }
  ) => Promise<{ stdout: string; stderr: string }>;
  readOsReleaseFn?: () => string;
  isRootFn?: () => boolean;
  platformFn?: () => NodeJS.Platform;
  archFn?: () => string;
  packageManagerDeps?: PackageManagerDeps;
}

export function parseLddMissingLibraries(lddOutput: string): string[] {
  const missing = new Set<string>();
  for (const rawLine of String(lddOutput || '').split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;
    const arrowNotFound = line.match(/^([^\s=>]+)\s*=>\s*not found\b/i);
    if (arrowNotFound?.[1]) {
      missing.add(path.basename(arrowNotFound[1]));
      continue;
    }
    const bareNotFound = line.match(/^([^\s:]+)\s+not found\b/i);
    if (bareNotFound?.[1]) {
      missing.add(path.basename(bareNotFound[1]));
    }
  }
  return Array.from(missing);
}

export function isMissingSharedLibraryError(errMsg: string): string[] {
  const found = new Set<string>();
  const text = String(errMsg || '');
  const loaderRegex = /error while loading shared libraries:\s*([^\s:]+)\s*:\s*cannot open shared object file/gi;
  for (const match of text.matchAll(loaderRegex)) {
    if (match[1]) found.add(path.basename(match[1]));
  }
  return Array.from(found);
}

export function mapMissingLibsToAptPackages(missingLibraries: string[]): string[] {
  const pkgs = new Set<string>();
  for (const lib of missingLibraries) {
    const clean = path.basename(lib).trim();
    const mapped = SHARED_LIB_TO_APT_PACKAGE[clean];
    if (mapped) {
      pkgs.add(mapped);
    } else if (/^libgomp\.so/i.test(clean)) {
      pkgs.add('libgomp1');
    }
  }
  return Array.from(pkgs);
}

function defaultReadOsRelease(): string {
  try {
    return fs.readFileSync('/etc/os-release', 'utf8');
  } catch {
    return '';
  }
}

function isDebianOrUbuntu(osReleaseContent: string): boolean {
  return /\bID=(debian|ubuntu)\b/i.test(osReleaseContent) || /\bID_LIKE=.*\b(debian|ubuntu)\b/i.test(osReleaseContent);
}

async function defaultExecUtf8(
  file: string,
  args: string[],
  options?: { timeout?: number; env?: NodeJS.ProcessEnv }
): Promise<{ stdout: string; stderr: string }> {
  const res = await execFileAsync(file, args, { ...options, encoding: 'utf8' });
  return {
    stdout: String(res.stdout || ''),
    stderr: String(res.stderr || ''),
  };
}

export async function verifyBinarySharedLibraries(
  binaryPath: string,
  deps: LlamaRuntimeDepsOptions = {}
): Promise<BinarySharedLibCheckResult> {
  const platform = deps.platformFn ? deps.platformFn() : os.platform();
  const arch = deps.archFn ? deps.archFn() : os.arch();
  const execFn = deps.execFn || defaultExecUtf8;

  let executable = true;
  if (!deps.execFn) {
    try {
      fs.accessSync(binaryPath, fs.constants.X_OK);
    } catch {
      try {
        fs.chmodSync(binaryPath, 0o755);
        fs.accessSync(binaryPath, fs.constants.X_OK);
      } catch {
        executable = false;
      }
    }
  }

  if (platform !== 'linux') {
    return {
      ok: executable,
      executable,
      missingLibraries: [],
      requiredPackages: [],
      libgompDiscoverable: true,
      archMatched: true,
      lddOutput: '',
    };
  }

  let lddOutput = '';
  try {
    const res = await execFn('ldd', [binaryPath], { timeout: 5000 });
    lddOutput = `${res.stdout || ''}\n${res.stderr || ''}`.trim();
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; message?: string };
    lddOutput = `${e.stdout || ''}\n${e.stderr || ''}\n${e.message || ''}`.trim();
  }

  const missingLibraries = parseLddMissingLibraries(lddOutput);
  const requiredPackages = mapMissingLibsToAptPackages(missingLibraries);

  const expectedLinkerArch = arch === 'x64' ? 'x86-64' : arch === 'arm64' ? 'aarch64' : arch;
  let libgompDiscoverable = !missingLibraries.some((l) => l.startsWith('libgomp.so'));
  let archMatched = true;

  if (libgompDiscoverable) {
    const gompline = lddOutput
      .split('\n')
      .find((line) => /\blibgomp\.so\.1\b/i.test(line) && line.includes('=>'));
    if (gompline && gompline.includes('not found')) {
      libgompDiscoverable = false;
    } else if (!gompline) {
      // Binary may not link libgomp directly, check ldconfig -p cleanly
      try {
        const ldRes = await execFn('ldconfig', ['-p'], { timeout: 3000 });
        const cacheLine = ldRes.stdout
          .split('\n')
          .find((l) => /\blibgomp\.so\.1\b/i.test(l));
        if (!cacheLine) {
          libgompDiscoverable = false;
        } else if (expectedLinkerArch && !cacheLine.toLowerCase().includes(expectedLinkerArch.toLowerCase())) {
          archMatched = false;
        }
      } catch {
        // ldconfig may not be on non-root PATH; rely on ldd result above
      }
    }
  }

  return {
    ok: executable && missingLibraries.length === 0,
    executable,
    missingLibraries,
    requiredPackages,
    libgompDiscoverable,
    archMatched,
    lddOutput,
  };
}

export async function ensureLlamaBinaryDependencies(
  binaryPath: string,
  deps: LlamaRuntimeDepsOptions = {}
): Promise<{
  ok: boolean;
  installedPackages: string[];
  versionOutput: string;
  sharedLibs: BinarySharedLibCheckResult;
}> {
  const execFn = deps.execFn || defaultExecUtf8;
  const platform = deps.platformFn ? deps.platformFn() : os.platform();
  let sharedLibs = await verifyBinarySharedLibraries(binaryPath, deps);

  // Fast path: if all shared libs resolve, verify --version runs cleanly without invoking APT
  if (sharedLibs.ok) {
    try {
      const verRes = await execFn(binaryPath, ['--version'], { timeout: 3000 });
      return {
        ok: true,
        installedPackages: [],
        versionOutput: `${verRes.stdout || ''}${verRes.stderr || ''}`.trim(),
        sharedLibs,
      };
    } catch (err) {
      const e = err as { stdout?: string; stderr?: string; message?: string };
      const errText = `${e.stderr || ''}\n${e.stdout || ''}\n${e.message || ''}`;
      const loaderMissing = isMissingSharedLibraryError(errText);
      if (loaderMissing.length === 0) {
        throw err;
      }
      sharedLibs = {
        ...sharedLibs,
        ok: false,
        missingLibraries: Array.from(new Set([...sharedLibs.missingLibraries, ...loaderMissing])),
        requiredPackages: mapMissingLibsToAptPackages(
          Array.from(new Set([...sharedLibs.missingLibraries, ...loaderMissing]))
        ),
        libgompDiscoverable: !loaderMissing.some((l) => l.startsWith('libgomp.so')),
      };
    }
  }

  if (platform !== 'linux') {
    throw new Error(
      `llama-server failed dependency verification on ${platform}: ${sharedLibs.missingLibraries.join(', ') || 'not executable'}`
    );
  }

  const missingText = sharedLibs.missingLibraries.join(', ') || 'shared library';
  const packagesNeeded =
    sharedLibs.requiredPackages.length > 0 ? sharedLibs.requiredPackages : ['libgomp1'];

  const osRelease = deps.readOsReleaseFn ? deps.readOsReleaseFn() : defaultReadOsRelease();
  if (osRelease && !isDebianOrUbuntu(osRelease)) {
    throw new Error(
      `MISSING_SHARED_LIBRARY: llama-server is missing ${missingText} on a non-Debian/Ubuntu host. Install the official OpenMP/runtime package (${packagesNeeded.join(', ')}) for your distribution.`
    );
  }

  const isRoot = deps.isRootFn ? deps.isRootFn() : typeof process.getuid === 'function' ? process.getuid() === 0 : false;
  if (!isRoot) {
    throw new Error(
      `MISSING_SHARED_LIBRARY: llama-server is missing ${missingText} (required Debian package: ${packagesNeeded.join(', ')}), and the container is running without root APT privileges (UID ${typeof process.getuid === 'function' ? process.getuid() : 'non-root'}). Bake "${packagesNeeded.join(' ')}" into the Dockerfile before USER switches to non-root, or install as root: apt-get update && apt-get install -y --no-install-recommends ${packagesNeeded.join(' ')}.`
    );
  }

  writeLog('WARN', 'Detected missing llama-server shared libraries; attempting serialized APT install', {
    binaryPath,
    missingLibraries: sharedLibs.missingLibraries,
    packagesNeeded,
  });

  await installAptPackagesSerialized({
    dependencyId: 'llama-server-runtime-libs',
    packages: packagesNeeded,
    minDiskMb: 128,
    minFreeRamMb: 128,
    deps: deps.packageManagerDeps,
    verifyInstalledFn: async () => {
      try {
        await execFn('ldconfig', [], { timeout: 5000 });
      } catch {
        // ldconfig optional if dynamic linker already picks up /lib/x86_64-linux-gnu
      }
      const postLdd = await verifyBinarySharedLibraries(binaryPath, deps);
      if (!postLdd.ok) {
        return {
          ok: false,
          detail: `Shared libraries still missing after install: ${postLdd.missingLibraries.join(', ')}`,
        };
      }
      const verCheck = await execFn(binaryPath, ['--version'], { timeout: 3000 });
      return {
        ok: true,
        detail: `${verCheck.stdout || ''}${verCheck.stderr || ''}`.trim() || 'Shared libraries verified.',
      };
    },
  });

  const finalLibs = await verifyBinarySharedLibraries(binaryPath, deps);
  if (!finalLibs.ok) {
    throw new Error(
      `MISSING_SHARED_LIBRARY: Unresolved shared libraries remain after installing ${packagesNeeded.join(', ')}: ${finalLibs.missingLibraries.join(', ')}`
    );
  }
  const finalVer = await execFn(binaryPath, ['--version'], { timeout: 3000 });

  writeLog('INFO', 'Installed and verified llama-server shared library dependencies', {
    packagesNeeded,
    version: `${finalVer.stdout || ''}`.trim(),
  });

  return {
    ok: true,
    installedPackages: packagesNeeded,
    versionOutput: `${finalVer.stdout || ''}${finalVer.stderr || ''}`.trim(),
    sharedLibs: finalLibs,
  };
}

async function findOrInstallLlamaServerBinary(): Promise<string> {
  try {
    const { stdout } = await execFileAsync('which', ['llama-server'], { timeout: 2000 });
    const p = stdout.trim();
    if (p && fs.existsSync(p)) {
      await ensureLlamaBinaryDependencies(p);
      return p;
    }
  } catch (err) {
    if (err instanceof Error && err.message.includes('MISSING_SHARED_LIBRARY:')) {
      throw err;
    }
    // not on PATH
  }

  const fileCfg = readModelConfig();
  const binDir = path.resolve(PATHS.root, fileCfg.engine?.binaryDir || 'ai/bin');
  const candidatePaths = [
    path.join(binDir, 'llama-server'),
    ...(fs.existsSync(binDir)
      ? fs
          .readdirSync(binDir, { withFileTypes: true })
          .filter((d) => d.isDirectory())
          .map((d) => path.join(binDir, d.name, 'llama-server'))
      : []),
  ];

  for (const cand of candidatePaths) {
    if (fs.existsSync(cand)) {
      try {
        await ensureLlamaBinaryDependencies(cand);
        return cand;
      } catch (err) {
        if (err instanceof Error && err.message.includes('MISSING_SHARED_LIBRARY:')) {
          throw err;
        }
        // Binary itself is corrupted or incompatible; allow fresh archive download below
      }
    }
  }

  if (os.platform() !== 'linux' || os.arch() !== 'x64') {
    throw new Error(
      `Automatic llama-server binary installation currently targets Linux x64 hosts (detected ${os.platform()}/${os.arch()}). Install llama.cpp manually and add llama-server to PATH.`
    );
  }

  fs.mkdirSync(binDir, { recursive: true });
  const releaseUrl = fileCfg.engine?.releaseUrl || DEFAULT_LLAMACPP_RELEASE_URL;
  const archivePart = path.join(binDir, 'llama-server.tar.gz.part');
  const archivePath = path.join(binDir, 'llama-server.tar.gz');

  writeLog('INFO', 'Downloading local llama.cpp CPU runtime binary', { releaseUrl });
  await downloadFileResumable(releaseUrl, archivePart, archivePath, { minBytes: 1_000_000 });

  await execFileAsync('tar', ['-xzf', archivePath, '-C', binDir], { timeout: 30_000 });
  fs.rmSync(archivePath, { force: true });

  // Locate extracted llama-server
  const subDirs = fs.readdirSync(binDir, { withFileTypes: true }).filter((d) => d.isDirectory());
  for (const d of subDirs) {
    const bin = path.join(binDir, d.name, 'llama-server');
    if (fs.existsSync(bin)) {
      fs.chmodSync(bin, 0o755);
      await ensureLlamaBinaryDependencies(bin);
      return bin;
    }
  }
  const direct = path.join(binDir, 'llama-server');
  if (fs.existsSync(direct)) {
    fs.chmodSync(direct, 0o755);
    await ensureLlamaBinaryDependencies(direct);
    return direct;
  }

  throw new Error('llama-server binary was not found inside the downloaded archive.');
}

async function downloadFileResumable(
  url: string,
  partPath: string,
  finalPath: string,
  options?: {
    expectedBytes?: number | null;
    expectedSha256?: string | null;
    minBytes?: number;
    onProgress?: (downloadedBytes: number, totalBytes: number, percent: number) => void;
  }
): Promise<void> {
  const lockKey = path.resolve(finalPath);
  const existingLock = activeDownloadLocks.get(lockKey);
  if (existingLock) {
    await existingLock;
    if (fs.existsSync(finalPath)) return;
  }

  const runDownload = (async () => {
    fs.mkdirSync(path.dirname(finalPath), { recursive: true });

  let existingBytes = 0;
  if (fs.existsSync(partPath)) {
    existingBytes = fs.statSync(partPath).size;
  }

  const headers: Record<string, string> = {
    'User-Agent': 'MoonPro-ModelBootstrap/1.0',
  };
  if (existingBytes > 0) {
    headers.Range = `bytes=${existingBytes}-`;
  }

  const res = await fetch(url, { headers, redirect: 'follow' });

  if (res.status === 416 && existingBytes > 0 && (!options?.expectedBytes || existingBytes === options.expectedBytes)) {
    fs.renameSync(partPath, finalPath);
    return;
  }

  if (!res.ok || !res.body) {
    throw new Error(`HTTP ${res.status} while downloading from ${url}`);
  }

  const isResume = res.status === 206 && existingBytes > 0;
  if (!isResume && existingBytes > 0) {
    existingBytes = 0;
  }

  const contentLengthHeader = Number(res.headers.get('content-length') || 0);
  const totalBytes =
    options?.expectedBytes ||
    (isResume && contentLengthHeader > 0 ? existingBytes + contentLengthHeader : contentLengthHeader);

  let downloadedBytes = existingBytes;
  const writeStream = fs.createWriteStream(partPath, { flags: isResume ? 'a' : 'w' });

  try {
    const nodeStream = Readable.fromWeb(res.body as unknown as import('node:stream/web').ReadableStream);
    for await (const chunk of nodeStream) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      if (!writeStream.write(buf)) {
        await new Promise<void>((resolve) => writeStream.once('drain', resolve));
      }
      downloadedBytes += buf.length;
      const pct = totalBytes > 0 ? Math.min(99, Math.round((downloadedBytes / totalBytes) * 100)) : 0;
      options?.onProgress?.(downloadedBytes, totalBytes, pct);
    }
    await new Promise<void>((resolve, reject) => {
      writeStream.end(() => resolve());
      writeStream.on('error', reject);
    });
  } catch (err) {
    writeStream.destroy();
    throw err;
  }

  // Validate if GGUF verification requested
  if (finalPath.toLowerCase().endsWith('.gguf')) {
    setStage('verifying_model', {
      progressPercent: 100,
      downloadedBytes,
      totalBytes: totalBytes || downloadedBytes,
    });
    const validation = await validateGgufFile(partPath, {
      expectedBytes: options?.expectedBytes ?? (contentLengthHeader > 0 && !isResume ? contentLengthHeader : null),
      expectedSha256: options?.expectedSha256,
      minBytes: options?.minBytes ?? 10 * 1024 * 1024,
    });
    if (!validation.valid) {
      fs.rmSync(partPath, { force: true });
      throw new Error(validation.reason || 'Downloaded model validation failed.');
    }
  } else if (options?.minBytes && fs.statSync(partPath).size < options.minBytes) {
    fs.rmSync(partPath, { force: true });
    throw new Error('Downloaded archive is smaller than expected.');
  }

  fs.renameSync(partPath, finalPath);
  })();

  activeDownloadLocks.set(lockKey, runDownload);
  try {
    await runDownload;
  } finally {
    if (activeDownloadLocks.get(lockKey) === runDownload) {
      activeDownloadLocks.delete(lockKey);
    }
  }
}

async function startManagedLlamaServer(modelPath: string, hardware: HardwareProfile): Promise<string> {
  if (managedLlamaProcess && managedLlamaProcess.exitCode === null && managedEndpointUrl) {
    const health = await probeLlamaHealth(managedEndpointUrl, 1200);
    if (health === 'ok') return managedEndpointUrl;
  }

  const binaryPath = await findOrInstallLlamaServerBinary();
  const fileCfg = readModelConfig();
  const preferredPort = fileCfg.endpoint?.port || 18080;
  const port = await findFreeLoopbackPort(preferredPort);
  const endpointUrl = `http://127.0.0.1:${port}`;

  const ctxSize = Math.min(
    hardware.totalRamMb < 4096 ? 2048 : fileCfg.context?.contextLength || 4096,
    8192
  );
  const threads = Math.max(1, Math.min(hardware.cpuCores || 2, fileCfg.context?.threads || 4));
  const args = [
    '-m',
    modelPath,
    '--host',
    '127.0.0.1',
    '--port',
    String(port),
    '--ctx-size',
    String(ctxSize),
    '--threads',
    String(threads),
    '--parallel',
    String(fileCfg.context?.parallel || 1),
    '--no-webui',
  ];

  if (hardware.gpu.available) {
    args.push('-ngl', '99');
  } else {
    args.push('-ngl', '0');
  }

  writeLog('INFO', 'Starting private local llama-server', { endpointUrl, threads, ctxSize });
  const child = spawn(binaryPath, args, {
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: false,
  });

  managedLlamaProcess = child;
  managedEndpointUrl = endpointUrl;

  let exitInfo: string | null = null;
  child.stderr?.on('data', (chunk: Buffer) => {
    const text = chunk.toString('utf8').trim();
    if (text && (text.includes('error') || text.includes('failed') || text.includes('listening'))) {
      writeLog('INFO', 'llama-server output', { line: text.slice(0, 300) });
    }
  });
  child.once('exit', (code, signal) => {
    exitInfo = `llama-server exited (code=${code}, signal=${signal})`;
    writeLog('WARN', exitInfo);
    if (managedLlamaProcess === child) {
      managedLlamaProcess = null;
      managedEndpointUrl = null;
    }
  });

  const deadline = Date.now() + (fileCfg.startup?.healthTimeoutMs || 90_000);
  while (Date.now() < deadline) {
    if (exitInfo) {
      throw new Error(exitInfo);
    }
    const status = await probeLlamaHealth(endpointUrl, 1200);
    if (status === 'ok') {
      return endpointUrl;
    }
    await new Promise((r) => setTimeout(r, 800));
  }

  throw new Error('Timed out waiting for local llama-server to finish loading the model.');
}

async function runRealInferenceTest(endpointUrl: string, modelName: string, provider: 'llamacpp' | 'ollama'): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 45_000);
  try {
    if (provider === 'ollama') {
      const res = await fetch(`${endpointUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          model: modelName,
          messages: [{ role: 'user', content: 'Reply with OK.' }],
          stream: false,
          options: { num_predict: 20, temperature: 0.1 },
        }),
      });
      if (!res.ok) throw new Error(`Ollama health inference test returned HTTP ${res.status}`);
      const data = (await res.json()) as { message?: { content?: string } };
      const reply = String(data.message?.content || '').trim();
      if (!reply) throw new Error('Ollama returned an empty response during model verification.');
      return reply;
    }

    const res = await fetch(`${endpointUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        model: modelName,
        messages: [
          { role: 'system', content: 'You are MoonPro by Moon Studio. Answer briefly.' },
          { role: 'user', content: 'Reply with: MoonPro local inference ready.' },
        ],
        stream: false,
        max_tokens: 48,
        temperature: 0.1,
      }),
    });
    if (!res.ok) {
      throw new Error(`llama-server inference test returned HTTP ${res.status}`);
    }
    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string; reasoning_content?: string } }>;
    };
    const msg = data.choices?.[0]?.message;
    const reply = String(msg?.content || msg?.reasoning_content || '').trim();
    if (!reply) {
      throw new Error('Local llama-server returned an empty response during inference test.');
    }
    return reply.slice(0, 120);
  } finally {
    clearTimeout(timer);
  }
}

function registerInstalledGgufInDb(filePath: string, fileName: string, sizeBytes: number, endpointUrl: string | null, loaded: boolean): string {
  const db = getDb();
  const id = `gguf:${fileName}`;
  const estRam = Math.max(1024, Math.round((sizeBytes / (1024 * 1024)) * 1.35));
  db.prepare(`
    INSERT INTO models (id, name, provider, modality, file_path, endpoint_url, context_length, ram_required_mb, is_installed, is_loaded, capabilities_json, updated_at)
    VALUES (?, ?, 'llamacpp', 'text', ?, ?, 4096, ?, 1, ?, ?, datetime('now'))
    ON CONFLICT(id) DO UPDATE SET
      file_path = excluded.file_path,
      endpoint_url = COALESCE(excluded.endpoint_url, models.endpoint_url),
      ram_required_mb = excluded.ram_required_mb,
      is_installed = 1,
      is_loaded = excluded.is_loaded,
      updated_at = datetime('now')
  `).run(
    id,
    fileName.replace(/\.gguf$/i, ''),
    filePath,
    endpointUrl,
    estRam,
    loaded ? 1 : 0,
    JSON.stringify(['chat', 'reasoning', 'code'])
  );
  return id;
}

async function runBootstrapFlow(): Promise<void> {
  const cfg = getConfig();
  const fileCfg = readModelConfig();
  const source = resolveEffectiveModelSource();

  setStage('checking_local_models', {
    customModelUrl: String(fileCfg.customModelUrl || ''),
    usingDefaultUrl: source.usingDefault,
    defaultModelRepository: DEFAULT_MODEL_REPOSITORY,
    defaultModelUrl: fileCfg.defaultModel?.downloadUrl || DEFAULT_MODEL_URL,
    errorMessage: null,
    remediation: null,
  });

  const hardware = await detectHardware(true);

  // 1. Check existing running Ollama or external llama.cpp first
  const [extLlama, ollamaModels] = await Promise.all([
    probeLlamaHealth(cfg.llamacppUrl, 900),
    probeOllamaOnline(cfg.ollamaUrl),
  ]);

  if (ollamaModels.length > 0) {
    const firstOllama = ollamaModels[0];
    setStage('testing_model', {
      activeModelId: `ollama:${firstOllama.name}`,
      activeModelName: firstOllama.name,
      engineEndpointConfigured: true,
    });
    try {
      await runRealInferenceTest(cfg.ollamaUrl, firstOllama.name, 'ollama');
      setStage('ready', {
        progressPercent: 100,
        engineOnline: true,
        lastTestedAt: new Date().toISOString(),
      });
      return;
    } catch (err) {
      writeLog('WARN', 'Ollama health inference test failed; falling back to local GGUF check', {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  if (extLlama === 'ok') {
    setStage('testing_model', {
      activeModelId: 'llamacpp:active-server',
      activeModelName: 'Local llama.cpp Server',
      engineEndpointConfigured: true,
    });
    try {
      await runRealInferenceTest(cfg.llamacppUrl, 'local-model', 'llamacpp');
      setStage('ready', {
        progressPercent: 100,
        engineOnline: true,
        lastTestedAt: new Date().toISOString(),
      });
      return;
    } catch {
      // fall through to managed local GGUF check
    }
  }

  // Remove expired .part downloads before scanning
  cleanupStalePartFiles();

  // 2. Scan ai/models for an already-installed GGUF model
  let ggufList = findInstalledGgufModels();
  let chosenModel = ggufList.find((g) => g.name === source.fileName) || ggufList[0] || null;

  // 3. If no valid GGUF exists yet, respect startup.autoInstallDefault and run pre-flight hardware checks
  if (!chosenModel) {
    if (fileCfg.startup?.autoInstallDefault === false) {
      setStage('idle', {
        progressPercent: 0,
        errorMessage: null,
        remediation: 'No local chat model installed. Start lazy download from Admin Console or scripts/setup-model.sh.',
      });
      return;
    }
    setStage('preparing_installation', { progressPercent: 0 });

    const minDiskMb = fileCfg.defaultModel?.minDiskMb || 1536;
    const minRamMb = fileCfg.defaultModel?.minRamMb || 1536;

    if (hardware.diskAvailableMb !== null && hardware.diskAvailableMb < minDiskMb) {
      setStage('hardware_insufficient', {
        errorMessage: `Insufficient disk space (${hardware.diskAvailableMb} MB free, requires at least ${minDiskMb} MB for ${source.fileName}).`,
        remediation: 'Free disk space or attach larger storage, then click Retry Installation.',
      });
      return;
    }

    if (hardware.totalRamMb < minRamMb || hardware.freeRamMb < 768) {
      setStage('hardware_insufficient', {
        errorMessage: `Insufficient system memory (${hardware.freeRamMb} MB free / ${hardware.totalRamMb} MB total; requires at least ${minRamMb} MB RAM).`,
        remediation: 'Close memory-intensive processes or upgrade host RAM.',
      });
      return;
    }

    const destPath = path.join(PATHS.modelsDir, source.fileName);
    const partPath = `${destPath}.part`;

    setStage('downloading_model', {
      progressPercent: 0,
      downloadedBytes: fs.existsSync(partPath) ? fs.statSync(partPath).size : 0,
      totalBytes: source.expectedBytes || 0,
      modelPath: path.relative(PATHS.root, destPath),
    });

    try {
      await downloadFileResumable(source.url, partPath, destPath, {
        expectedBytes: source.expectedBytes,
        expectedSha256: source.expectedSha256,
        onProgress: (downloadedBytes, totalBytes, progressPercent) => {
          setStage('downloading_model', {
            downloadedBytes,
            totalBytes,
            progressPercent,
          });
        },
      });
      const stat = fs.statSync(destPath);
      chosenModel = { name: source.fileName, filePath: destPath, sizeBytes: stat.size };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Model download failed.';
      writeLog('ERROR', 'Default/custom GGUF download failed', { url: source.url, error: msg });
      setStage('download_failed', {
        errorMessage: msg,
        remediation: 'Verify outbound network access or configure a reachable custom GGUF URL and click Retry Installation.',
      });
      return;
    }
  }

  // 4. Register GGUF model and start managed llama-server
  const relPath = path.relative(PATHS.root, chosenModel.filePath);
  const dbModelId = registerInstalledGgufInDb(chosenModel.filePath, chosenModel.name, chosenModel.sizeBytes, null, false);

  setStage('initializing_engine', {
    progressPercent: 100,
    activeModelId: dbModelId,
    activeModelName: chosenModel.name.replace(/\.gguf$/i, ''),
    modelPath: relPath,
    downloadedBytes: chosenModel.sizeBytes,
    totalBytes: chosenModel.sizeBytes,
  });

  let activeEndpoint: string;
  try {
    activeEndpoint = await startManagedLlamaServer(chosenModel.filePath, hardware);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to start local llama-server.';
    const missingLibs = isMissingSharedLibraryError(msg);
    const isSharedLibIssue =
      msg.includes('MISSING_SHARED_LIBRARY:') || missingLibs.length > 0;
    const remediation = isSharedLibIssue
      ? `Install required system library (${mapMissingLibsToAptPackages(missingLibs).join(', ') || 'libgomp1'}) in the host OS or Dockerfile before starting llama-server, then click Retry Engine.`
      : 'Verify llama-server binary compatibility and sufficient free RAM, then click Retry Engine.';
    writeLog('ERROR', 'Local llama-server initialization failed', {
      error: msg,
      missingSharedLibraries: missingLibs,
    });
    setStage('engine_offline', {
      engineOnline: false,
      errorMessage: msg,
      remediation,
    });
    return;
  }

  // 5. Real inference test before marking Ready
  setStage('testing_model', {
    engineEndpointConfigured: true,
  });

  try {
    await runRealInferenceTest(activeEndpoint, chosenModel.name, 'llamacpp');
    registerInstalledGgufInDb(chosenModel.filePath, chosenModel.name, chosenModel.sizeBytes, activeEndpoint, true);
    setStage('ready', {
      progressPercent: 100,
      engineOnline: true,
      engineEndpointConfigured: true,
      errorMessage: null,
      remediation: null,
      lastTestedAt: new Date().toISOString(),
    });
    writeLog('INFO', 'MoonPro local AI model verified and ready', {
      modelId: dbModelId,
      modelPath: relPath,
      endpoint: activeEndpoint,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Inference health test failed.';
    setStage('inference_test_failed', {
      engineOnline: false,
      errorMessage: msg,
      remediation: 'Inspect llama-server logs and retry model verification.',
    });
  }
}

export function initializeModelBootstrap(): Promise<void> {
  if (activeBootstrapPromise) {
    return activeBootstrapPromise;
  }
  activeBootstrapPromise = runBootstrapFlow().finally(() => {
    activeBootstrapPromise = null;
  });
  return activeBootstrapPromise;
}

export function getBootstrapStatus(): BootstrapStatusSnapshot {
  return { ...statusState };
}

export function getManagedLlamacppUrl(): string | null {
  return managedEndpointUrl;
}

export function updateCustomModelUrl(customUrl: string): BootstrapStatusSnapshot {
  const trimmed = customUrl.trim();
  if (trimmed) {
    // Validates URL format
    resolveEffectiveModelSource(trimmed);
  }
  const fileCfg = readModelConfig();
  fileCfg.customModelUrl = trimmed;
  writeModelConfig(fileCfg);

  const source = resolveEffectiveModelSource(trimmed);
  statusState = {
    ...statusState,
    customModelUrl: trimmed,
    usingDefaultUrl: source.usingDefault,
    updatedAt: new Date().toISOString(),
  };
  return getBootstrapStatus();
}

export function triggerModelBootstrapRetry(): BootstrapStatusSnapshot {
  void initializeModelBootstrap();
  return getBootstrapStatus();
}

export function stopManagedEngine(): void {
  if (managedLlamaProcess && managedLlamaProcess.exitCode === null) {
    managedLlamaProcess.kill('SIGTERM');
    managedLlamaProcess = null;
    managedEndpointUrl = null;
  }
}

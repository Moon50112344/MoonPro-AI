import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { PATHS } from '../config/env.ts';
import { detectHardware } from './hardwareService.ts';
import { writeLog } from './logger.ts';
import {
  detectPackageRuntimeEnvironment,
  installAptPackagesSerialized,
  type RuntimeEnvironmentInfo,
} from './packageManager.ts';

const execFileAsync = promisify(execFile);

export type MediaDependencyStage =
  | 'not_installed'
  | 'checking'
  | 'waiting_for_package_manager'
  | 'installing_runtime'
  | 'downloading_model'
  | 'verifying'
  | 'ready'
  | 'hardware_insufficient'
  | 'failed';

export interface MediaEnvironmentDiagnostics {
  osPlatform: string;
  osArch: string;
  osDistro: string;
  currentUser: string;
  effectiveUid: number | null;
  isRoot: boolean;
  aptAvailable: boolean;
  hasInstallPrivileges: boolean;
  writablePaths: string[];
  diskAvailableMb: number | null;
  freeRamMb: number;
  pythonAvailable: boolean;
  pythonVersion: string | null;
  pythonVenvSupported: boolean;
  pythonEnsurepipAvailable: boolean;
  ffmpegAvailable: boolean;
  ffprobeAvailable: boolean;
  venvReady: boolean;
  modelReady: boolean;
  missingDependency: string[];
  attemptedMethod: string | null;
  rawError: string | null;
}

export interface MediaDependencyStatus {
  id: 'moonpro_media_engine';
  stage: MediaDependencyStage;
  ready: boolean;
  progressPercent: number;
  message: string;
  errorMessage: string | null;
  modelRepo: string;
  modelDir: string;
  venvPython: string;
  diagnostics: MediaEnvironmentDiagnostics | null;
  updatedAt: string;
}

export const MEDIA_MODEL_REPO = 'segmind/tiny-sd';
export const MEDIA_VENV_DIR = path.join(PATHS.aiDir, 'venv-media');
export const MEDIA_VENV_PYTHON = path.join(MEDIA_VENV_DIR, 'bin', 'python');
export const MEDIA_MODEL_DIR = path.join(PATHS.modelsDir, 'tiny-sd');
const MEDIA_MARKER_PATH = path.join(MEDIA_VENV_DIR, '.moonpro_media_ready.json');
const INSTALL_LOCK_PATH = path.join(os.tmpdir(), 'moonpro-media-install.lock');

let activeInstallPromise: Promise<MediaDependencyStatus> | null = null;
let currentStatus: MediaDependencyStatus = {
  id: 'moonpro_media_engine',
  stage: 'not_installed',
  ready: false,
  progressPercent: 0,
  message: 'Local image & video generation engine will automatically install on first use in MoonPro 1.0.1.',
  errorMessage: null,
  modelRepo: MEDIA_MODEL_REPO,
  modelDir: MEDIA_MODEL_DIR,
  venvPython: MEDIA_VENV_PYTHON,
  diagnostics: null,
  updatedAt: new Date().toISOString(),
};

function setStatus(patch: Partial<MediaDependencyStatus>): MediaDependencyStatus {
  currentStatus = {
    ...currentStatus,
    ...patch,
    updatedAt: new Date().toISOString(),
  };
  return currentStatus;
}

export function isMediaModelInstalledOnDisk(): boolean {
  const indexOk = fs.existsSync(path.join(MEDIA_MODEL_DIR, 'model_index.json'));
  const unetOk =
    fs.existsSync(path.join(MEDIA_MODEL_DIR, 'unet', 'diffusion_pytorch_model.bin')) ||
    fs.existsSync(path.join(MEDIA_MODEL_DIR, 'unet', 'diffusion_pytorch_model.safetensors'));
  const vaeOk =
    fs.existsSync(path.join(MEDIA_MODEL_DIR, 'vae', 'diffusion_pytorch_model.bin')) ||
    fs.existsSync(path.join(MEDIA_MODEL_DIR, 'vae', 'diffusion_pytorch_model.safetensors'));
  const teOk =
    fs.existsSync(path.join(MEDIA_MODEL_DIR, 'text_encoder', 'pytorch_model.bin')) ||
    fs.existsSync(path.join(MEDIA_MODEL_DIR, 'text_encoder', 'model.safetensors'));
  return indexOk && unetOk && vaeOk && teOk;
}

export async function isMediaVenvReady(): Promise<boolean> {
  if (!fs.existsSync(MEDIA_VENV_PYTHON)) return false;
  if (fs.existsSync(MEDIA_MARKER_PATH)) {
    try {
      const marker = JSON.parse(fs.readFileSync(MEDIA_MARKER_PATH, 'utf8')) as { verified?: boolean };
      if (marker.verified) return true;
    } catch {
      // fall through to live python import check
    }
  }
  try {
    await execFileAsync(
      MEDIA_VENV_PYTHON,
      ['-c', 'import torch, diffusers, transformers, safetensors, PIL, huggingface_hub'],
      { timeout: 15_000 }
    );
    fs.writeFileSync(
      MEDIA_MARKER_PATH,
      JSON.stringify({ verified: true, modelRepo: MEDIA_MODEL_REPO, verifiedAt: new Date().toISOString() }, null, 2),
      'utf8'
    );
    return true;
  } catch {
    return false;
  }
}

async function checkBinaryExecutable(bin: string, versionArg = '--version'): Promise<boolean> {
  try {
    await execFileAsync(bin, [versionArg], { timeout: 4000 });
    return true;
  } catch {
    return false;
  }
}

export async function inspectMediaEnvironment(options: {
  attemptedMethod?: string | null;
  rawError?: string | null;
  runtimeEnvOverride?: RuntimeEnvironmentInfo;
} = {}): Promise<MediaEnvironmentDiagnostics> {
  const runtime = options.runtimeEnvOverride || detectPackageRuntimeEnvironment();

  let pythonAvailable = false;
  let pythonVersion: string | null = null;
  let pythonVenvSupported = false;
  let pythonEnsurepipAvailable = false;

  try {
    const pyRes = await execFileAsync('python3', ['--version'], { timeout: 4000 });
    pythonAvailable = true;
    pythonVersion = `${pyRes.stdout || ''}${pyRes.stderr || ''}`.trim() || 'python3';
  } catch {
    pythonAvailable = false;
  }

  if (pythonAvailable) {
    try {
      await execFileAsync('python3', ['-c', 'import venv'], { timeout: 4000 });
      pythonVenvSupported = true;
    } catch {
      pythonVenvSupported = false;
    }

    try {
      await execFileAsync('python3', ['-c', 'import ensurepip'], { timeout: 4000 });
      pythonEnsurepipAvailable = true;
    } catch {
      pythonEnsurepipAvailable = false;
    }
  }

  const [ffmpegAvailable, ffprobeAvailable, venvReady] = await Promise.all([
    checkBinaryExecutable('ffmpeg', '-version'),
    checkBinaryExecutable('ffprobe', '-version'),
    isMediaVenvReady(),
  ]);
  const modelReady = isMediaModelInstalledOnDisk();

  const missingDependency: string[] = [];
  if (!pythonAvailable) missingDependency.push('python3');
  if (pythonAvailable && !pythonVenvSupported) missingDependency.push('python3-venv');
  if (!ffmpegAvailable) missingDependency.push('ffmpeg');
  if (!ffprobeAvailable) missingDependency.push('ffprobe');
  if (!venvReady) missingDependency.push('ai/venv-media (torch, diffusers, transformers, safetensors, pillow)');
  if (!modelReady) missingDependency.push(`model:${MEDIA_MODEL_REPO}`);

  return {
    osPlatform: runtime.osPlatform,
    osArch: runtime.osArch,
    osDistro: runtime.osDistro,
    currentUser: runtime.currentUser,
    effectiveUid: runtime.effectiveUid,
    isRoot: runtime.isRoot,
    aptAvailable: runtime.aptAvailable,
    hasInstallPrivileges: runtime.hasInstallPrivileges,
    writablePaths: runtime.writablePaths,
    diskAvailableMb: runtime.diskAvailableMb,
    freeRamMb: runtime.freeRamMb,
    pythonAvailable,
    pythonVersion,
    pythonVenvSupported,
    pythonEnsurepipAvailable,
    ffmpegAvailable,
    ffprobeAvailable,
    venvReady,
    modelReady,
    missingDependency,
    attemptedMethod: options.attemptedMethod ?? null,
    rawError: options.rawError ?? null,
  };
}

export function formatMediaDiagnosticsSummary(diag: MediaEnvironmentDiagnostics): string {
  const parts = [
    `OS=${diag.osDistro} (${diag.osArch})`,
    `User=${diag.currentUser} (UID ${diag.effectiveUid ?? '?'})`,
    `Root=${diag.isRoot ? 'yes' : 'no'}`,
    `APT=${diag.aptAvailable ? (diag.hasInstallPrivileges ? 'privileged' : 'no-privilege') : 'unavailable'}`,
    `Disk=${diag.diskAvailableMb ?? '?'}MB`,
    `FreeRAM=${diag.freeRamMb}MB`,
    `Python=${diag.pythonAvailable ? diag.pythonVersion || 'yes' : 'missing'}`,
    `FFmpeg=${diag.ffmpegAvailable ? 'yes' : 'missing'}`,
  ];
  if (diag.missingDependency.length > 0) {
    parts.push(`Missing=[${diag.missingDependency.join(', ')}]`);
  }
  if (diag.attemptedMethod) {
    parts.push(`Method=${diag.attemptedMethod}`);
  }
  return parts.join(' · ');
}

export async function getMediaDependencyStatus(): Promise<MediaDependencyStatus> {
  if (activeInstallPromise) {
    return { ...currentStatus };
  }

  const venvReady = await isMediaVenvReady();
  const modelReady = isMediaModelInstalledOnDisk();
  if (venvReady && modelReady) {
    const diag = await inspectMediaEnvironment({ attemptedMethod: 'cached_verification' });
    return setStatus({
      stage: 'ready',
      ready: true,
      progressPercent: 100,
      message: 'Local MoonPro 1.0.1 diffusion image & video runtime is installed and ready.',
      errorMessage: null,
      diagnostics: diag,
    });
  }

  const hw = await detectHardware();
  if (hw.totalRamMb < 2048 || (hw.diskAvailableMb !== null && hw.diskAvailableMb < 2500)) {
    const diag = await inspectMediaEnvironment({
      attemptedMethod: 'hardware_check',
      rawError: `Insufficient RAM (${hw.totalRamMb} MB) or free disk (${hw.diskAvailableMb ?? '?'} MB).`,
    });
    return setStatus({
      stage: 'hardware_insufficient',
      ready: false,
      progressPercent: 0,
      message: 'Host hardware has insufficient RAM or free disk space for local media generation.',
      errorMessage: `Requires >= 2048 MB RAM and >= 2500 MB free disk (detected ${hw.totalRamMb} MB RAM, ${hw.diskAvailableMb ?? '?'} MB disk).`,
      diagnostics: diag,
    });
  }

  if (currentStatus.stage === 'failed') {
    return { ...currentStatus };
  }

  const diag = await inspectMediaEnvironment({ attemptedMethod: 'status_probe' });
  return setStatus({
    stage: 'not_installed',
    ready: false,
    progressPercent: 0,
    message: 'Local diffusion engine ready to auto-install on first MoonPro 1.0.1 image/video request.',
    errorMessage: null,
    diagnostics: diag,
  });
}

function runSpawnedCommand(
  cmd: string,
  args: string[],
  options: {
    signal?: AbortSignal;
    env?: Record<string, string | undefined>;
    timeoutMs?: number;
    onOutput?: (line: string) => void;
  } = {}
): Promise<void> {
  return new Promise((resolve, reject) => {
    if (options.signal?.aborted) {
      reject(new Error('INSTALLATION_CANCELLED'));
      return;
    }

    const child = spawn(cmd, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, ...options.env },
    });

    let stderrTail = '';
    const timer = options.timeoutMs
      ? setTimeout(() => {
          child.kill('SIGTERM');
          reject(new Error(`Command timed out after ${Math.round(options.timeoutMs! / 1000)}s: ${cmd}`));
        }, options.timeoutMs)
      : null;

    const onAbort = () => {
      child.kill('SIGTERM');
      setTimeout(() => {
        if (!child.killed) child.kill('SIGKILL');
      }, 1500);
      reject(new Error('INSTALLATION_CANCELLED'));
    };

    options.signal?.addEventListener('abort', onAbort, { once: true });

    child.stdout?.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      for (const line of text.split(/\r?\n/)) {
        if (line.trim()) options.onOutput?.(line.trim());
      }
    });

    child.stderr?.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      stderrTail = `${stderrTail}\n${text}`.slice(-2500);
      for (const line of text.split(/\r?\n/)) {
        if (line.trim()) options.onOutput?.(line.trim());
      }
    });

    child.on('error', (err) => {
      if (timer) clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
      reject(err);
    });

    child.on('close', (code) => {
      if (timer) clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`Command failed (exit ${code}): ${stderrTail.trim() || `${cmd} ${args.join(' ')}`}`));
      }
    });
  });
}

function getDirectorySizeBytes(dir: string): number {
  if (!fs.existsSync(dir)) return 0;
  let total = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      total += getDirectorySizeBytes(full);
    } else if (entry.isFile()) {
      try {
        total += fs.statSync(full).size;
      } catch {
        // ignore transient file renames during download
      }
    }
  }
  return total;
}

async function hasWorkingPipInVenv(): Promise<boolean> {
  if (!fs.existsSync(MEDIA_VENV_PYTHON)) return false;
  try {
    await execFileAsync(MEDIA_VENV_PYTHON, ['-m', 'pip', '--version'], { timeout: 8000 });
    return true;
  } catch {
    return false;
  }
}

async function bootstrapPipInVenvUserSpace(signal?: AbortSignal): Promise<void> {
  const res = await fetch('https://bootstrap.pypa.io/get-pip.py', { signal });
  if (!res.ok) {
    throw new Error(`Failed to fetch get-pip.py (HTTP ${res.status}).`);
  }
  const scriptText = await res.text();
  if (!scriptText.includes('pip')) {
    throw new Error('Downloaded get-pip.py payload did not match expected installer.');
  }
  const tmpScript = path.join(os.tmpdir(), `moonpro-get-pip-${process.pid}.py`);
  fs.writeFileSync(tmpScript, scriptText, 'utf8');
  try {
    await runSpawnedCommand(MEDIA_VENV_PYTHON, [tmpScript, '--no-cache-dir'], {
      signal,
      timeoutMs: 180_000,
    });
  } finally {
    fs.rmSync(tmpScript, { force: true });
  }
}

export async function ensureMediaEngineReady(options: {
  requiresFfmpeg?: boolean;
  signal?: AbortSignal;
  onProgress?: (status: MediaDependencyStatus) => void;
} = {}): Promise<MediaDependencyStatus> {
  const requiresFfmpeg = options.requiresFfmpeg ?? false;
  const existing = await getMediaDependencyStatus();
  if (
    existing.ready &&
    (!requiresFfmpeg || (existing.diagnostics?.ffmpegAvailable && existing.diagnostics?.ffprobeAvailable))
  ) {
    options.onProgress?.(existing);
    return existing;
  }
  if (existing.stage === 'hardware_insufficient') {
    throw new Error(existing.errorMessage || existing.message);
  }

  if (activeInstallPromise) {
    return activeInstallPromise;
  }

  const runInstall = async (): Promise<MediaDependencyStatus> => {
    let attemptedMethod = 'runtime_check';
    const emit = (patch: Partial<MediaDependencyStatus>) => {
      const updated = setStatus(patch);
      options.onProgress?.(updated);
      return updated;
    };

    try {
      fs.writeFileSync(INSTALL_LOCK_PATH, String(process.pid), 'utf8');
      emit({
        stage: 'checking',
        progressPercent: 5,
        message: 'Detecting host OS, privileges, Python runtime, and media dependencies...',
        errorMessage: null,
      });

      const envDiag = await inspectMediaEnvironment({ attemptedMethod });
      if (envDiag.freeRamMb < 256 || (await detectHardware()).totalRamMb < 2048 || (envDiag.diskAvailableMb !== null && envDiag.diskAvailableMb < 2500)) {
        const hwErr = `Requires >= 2048 MB total RAM and >= 2500 MB free disk (detected ${envDiag.freeRamMb} MB free RAM, ${envDiag.diskAvailableMb ?? '?'} MB free disk).`;
        emit({
          stage: 'hardware_insufficient',
          ready: false,
          progressPercent: 0,
          message: 'Host resources insufficient for local media generation.',
          errorMessage: hwErr,
          diagnostics: { ...envDiag, rawError: hwErr },
        });
        throw new Error(hwErr);
      }

      // 1. Determine genuinely missing system packages AFTER checking existing tools cleanly
      const missingSystemAptPkgs: string[] = [];
      if (!envDiag.pythonAvailable) {
        missingSystemAptPkgs.push('python3', 'python3-venv', 'python3-pip');
      } else if (!envDiag.pythonVenvSupported && !fs.existsSync(MEDIA_VENV_PYTHON)) {
        missingSystemAptPkgs.push('python3-venv');
      }
      if (requiresFfmpeg && (!envDiag.ffmpegAvailable || !envDiag.ffprobeAvailable)) {
        missingSystemAptPkgs.push('ffmpeg');
      }

      if (missingSystemAptPkgs.length > 0) {
        const uniquePkgs = Array.from(new Set(missingSystemAptPkgs));
        attemptedMethod = envDiag.hasInstallPrivileges ? 'apt_serialized' : 'apt_blocked_non_root';

        if (!envDiag.aptAvailable || !envDiag.hasInstallPrivileges) {
          const reason = !envDiag.aptAvailable
            ? `Missing system dependencies [${uniquePkgs.join(', ')}] and APT package manager is unavailable on ${envDiag.osDistro}.`
            : `Missing system dependencies [${uniquePkgs.join(', ')}] and current user "${envDiag.currentUser}" (UID ${envDiag.effectiveUid ?? '?'}) lacks root/APT privileges. Bake [${uniquePkgs.join(', ')}] into Dockerfile or install as root.`;
          throw new Error(`DEPENDENCY_PRIVILEGE_ERROR: ${reason}`);
        }

        emit({
          stage: 'waiting_for_package_manager',
          progressPercent: 10,
          message: `Installing missing system dependencies (${uniquePkgs.join(', ')})...`,
          diagnostics: envDiag,
        });

        await installAptPackagesSerialized({
          dependencyId: 'moonpro-media-apt',
          packages: uniquePkgs,
          minDiskMb: 2500,
          minFreeRamMb: 256,
          onStateChange: (rec) => {
            if (rec.state === 'waiting_for_package_manager') {
              emit({
                stage: 'waiting_for_package_manager',
                progressPercent: 12,
                message: rec.message,
              });
            } else if (rec.state === 'installing') {
              emit({
                stage: 'installing_runtime',
                progressPercent: 16,
                message: rec.message,
              });
            }
          },
        });
      }

      // 2. Create or repair user-space virtual environment ai/venv-media cleanly
      // Works even as non-root user (bun) inside writable ai/ directory!
      if (!fs.existsSync(MEDIA_VENV_PYTHON)) {
        attemptedMethod = 'user_space_venv';
        emit({
          stage: 'installing_runtime',
          progressPercent: 20,
          message: 'Initializing isolated Python media virtual environment (ai/venv-media)...',
          diagnostics: envDiag,
        });

        fs.mkdirSync(path.dirname(MEDIA_VENV_DIR), { recursive: true });
        // Remove partial stale bin/pyvenv.cfg if python binary itself is missing
        if (fs.existsSync(MEDIA_VENV_DIR)) {
          fs.rmSync(path.join(MEDIA_VENV_DIR, 'pyvenv.cfg'), { force: true });
          fs.rmSync(path.join(MEDIA_VENV_DIR, 'bin'), { recursive: true, force: true });
        }

        if (envDiag.pythonEnsurepipAvailable) {
          await runSpawnedCommand('python3', ['-m', 'venv', MEDIA_VENV_DIR], {
            signal: options.signal,
            timeoutMs: 120_000,
          });
        } else {
          // Debian slim without python3-venv ensurepip still supports `python3 -m venv --without-pip` cleanly in user space!
          await runSpawnedCommand('python3', ['-m', 'venv', '--without-pip', MEDIA_VENV_DIR], {
            signal: options.signal,
            timeoutMs: 120_000,
          });
        }
      }

      if (!(await hasWorkingPipInVenv())) {
        attemptedMethod = 'user_space_get_pip';
        emit({
          stage: 'installing_runtime',
          progressPercent: 23,
          message: 'Bootstrapping pip inside user-space ai/venv-media...',
        });
        await bootstrapPipInVenvUserSpace(options.signal);
      }

      // 3. Install CPU PyTorch + Diffusers + HuggingFace Hub (idempotent, verified import check)
      const importsOk = await isMediaVenvReady();
      if (!importsOk) {
        attemptedMethod = 'pip_install_cpu_diffusion';
        emit({
          stage: 'installing_runtime',
          progressPercent: 28,
          message: 'Updating pip inside isolated ai/venv-media...',
        });
        await runSpawnedCommand(
          MEDIA_VENV_PYTHON,
          ['-m', 'pip', 'install', '--no-cache-dir', '--retries', '5', '--timeout', '60', '--upgrade', 'pip'],
          { signal: options.signal, timeoutMs: 180_000 }
        );

        emit({
          stage: 'installing_runtime',
          progressPercent: 38,
          message: 'Installing PyTorch (CPU) inference runtime...',
        });
        await runSpawnedCommand(
          MEDIA_VENV_PYTHON,
          [
            '-m',
            'pip',
            'install',
            '--no-cache-dir',
            '--retries',
            '5',
            '--timeout',
            '90',
            'torch',
            '--index-url',
            'https://download.pytorch.org/whl/cpu',
          ],
          { signal: options.signal, timeoutMs: 600_000 }
        );

        emit({
          stage: 'installing_runtime',
          progressPercent: 52,
          message: 'Installing Diffusers, Transformers, Safetensors & Pillow...',
        });
        await runSpawnedCommand(
          MEDIA_VENV_PYTHON,
          [
            '-m',
            'pip',
            'install',
            '--no-cache-dir',
            '--retries',
            '5',
            '--timeout',
            '90',
            'diffusers>=0.30.0',
            'transformers>=4.44.0',
            'accelerate',
            'safetensors',
            'pillow',
            'huggingface_hub>=0.24.0',
          ],
          { signal: options.signal, timeoutMs: 600_000 }
        );
      }

      // 4. Resumable download of compact CPU diffusion model (segmind/tiny-sd ~1.01 GB)
      if (!isMediaModelInstalledOnDisk()) {
        attemptedMethod = 'huggingface_snapshot_download';
        fs.mkdirSync(MEDIA_MODEL_DIR, { recursive: true });
        emit({
          stage: 'downloading_model',
          progressPercent: 62,
          message: `Downloading local diffusion model (${MEDIA_MODEL_REPO}) with resume support...`,
        });

        const expectedApproxBytes = 1020 * 1024 * 1024;
        const progressPoller = setInterval(() => {
          const downloaded = getDirectorySizeBytes(MEDIA_MODEL_DIR);
          const pct = Math.min(94, 62 + Math.round((downloaded / expectedApproxBytes) * 32));
          emit({
            stage: 'downloading_model',
            progressPercent: pct,
            message: `Downloading local diffusion weights (${Math.round(downloaded / (1024 * 1024))} MB)...`,
          });
        }, 2500);

        try {
          const dlCode = [
            'from huggingface_hub import snapshot_download',
            `snapshot_download(repo_id="${MEDIA_MODEL_REPO}", local_dir="${MEDIA_MODEL_DIR}", resume_download=True, ignore_patterns=["*safety_checker*", "*.onnx*", "*.msgpack", "*flax*", "*openvino*"])`,
          ].join('; ');
          await runSpawnedCommand(MEDIA_VENV_PYTHON, ['-c', dlCode], {
            signal: options.signal,
            env: { HF_HUB_DISABLE_TELEMETRY: '1' },
            timeoutMs: 900_000,
          });
        } finally {
          clearInterval(progressPoller);
        }
      }

      // 5. Verify runtime imports + model integrity
      attemptedMethod = 'runtime_verification';
      emit({
        stage: 'verifying',
        progressPercent: 96,
        message: 'Verifying local image & video diffusion runtime...',
      });
      await execFileAsync(
        MEDIA_VENV_PYTHON,
        ['-c', 'import torch, diffusers, transformers, safetensors, PIL, huggingface_hub; print("ok")'],
        { timeout: 25_000 }
      );
      if (!isMediaModelInstalledOnDisk()) {
        throw new Error('Model weight verification failed: required weights missing after download.');
      }

      fs.writeFileSync(
        MEDIA_MARKER_PATH,
        JSON.stringify({ verified: true, modelRepo: MEDIA_MODEL_REPO, verifiedAt: new Date().toISOString() }, null, 2),
        'utf8'
      );

      const finalDiag = await inspectMediaEnvironment({ attemptedMethod: 'verified_complete' });
      writeLog('INFO', 'MoonPro 1.0.1 local media engine installed & verified', {
        modelDir: MEDIA_MODEL_DIR,
        venvPython: MEDIA_VENV_PYTHON,
        os: finalDiag.osDistro,
        user: finalDiag.currentUser,
      });

      return emit({
        stage: 'ready',
        ready: true,
        progressPercent: 100,
        message: 'Local MoonPro 1.0.1 diffusion image & video runtime is ready.',
        errorMessage: null,
        diagnostics: finalDiag,
      });
    } catch (err) {
      const rawErr = err instanceof Error ? err.message : 'Media dependency installation failed.';
      const failDiag = await inspectMediaEnvironment({ attemptedMethod, rawError: rawErr }).catch(() => null);
      const summaryLine = failDiag ? ` [${formatMediaDiagnosticsSummary(failDiag)}]` : '';
      const fullMessage = `${rawErr}${summaryLine}`;
      emit({
        stage: 'failed',
        ready: false,
        progressPercent: 0,
        message: `Local media setup failed: ${rawErr}`,
        errorMessage: fullMessage,
        diagnostics: failDiag,
      });
      writeLog('WARN', 'MoonPro media dependency installation failed', {
        error: rawErr,
        diagnostics: failDiag,
      });
      throw new Error(fullMessage);
    } finally {
      fs.rmSync(INSTALL_LOCK_PATH, { force: true });
      activeInstallPromise = null;
    }
  };

  activeInstallPromise = runInstall();
  return activeInstallPromise;
}

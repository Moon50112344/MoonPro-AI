import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { PATHS } from '../config/env.ts';
import { writeLog } from './logger.ts';

const execFileAsync = promisify(execFile);

export type DependencyLifecycleState =
  | 'not_installed'
  | 'checking'
  | 'waiting_for_package_manager'
  | 'installing'
  | 'downloading'
  | 'initializing'
  | 'ready'
  | 'failed'
  | 'unsupported';

export interface DependencyStateRecord {
  id: string;
  state: DependencyLifecycleState;
  progressPercent: number;
  message: string;
  errorMessage: string | null;
  lockHolder: LockHolderInfo | null;
  updatedAt: string;
}

export interface LockHolderInfo {
  lockFilesHeld: string[];
  processes: Array<{ pid: number; comm: string; args: string }>;
  summary: string;
}

export interface ResourceCheckResult {
  ok: boolean;
  diskAvailableMb: number | null;
  freeRamMb: number;
  reason?: string;
}

export interface ExecResult {
  stdout: string;
  stderr: string;
}

export interface RuntimeEnvironmentInfo {
  osPlatform: string;
  osArch: string;
  osDistro: string;
  currentUser: string;
  effectiveUid: number | null;
  isRoot: boolean;
  aptAvailable: boolean;
  aptWritable: boolean;
  hasInstallPrivileges: boolean;
  writablePaths: string[];
  diskAvailableMb: number | null;
  freeRamMb: number;
  totalRamMb: number;
}

export interface PackageManagerDeps {
  execFn?: (
    file: string,
    args: string[],
    options?: { timeout?: number; env?: NodeJS.ProcessEnv }
  ) => Promise<ExecResult>;
  detectLockHolderFn?: () => Promise<LockHolderInfo | null>;
  checkResourcesFn?: (minDiskMb: number, minFreeRamMb: number) => ResourceCheckResult;
  sleepFn?: (ms: number) => Promise<void>;
  hasFreshAptListsFn?: (maxAgeMs: number) => boolean;
  runtimeEnvFn?: () => RuntimeEnvironmentInfo;
  ensureAptDirectoriesFn?: () => void;
}

export interface SerializedAptInstallOptions {
  dependencyId: string;
  packages: string[];
  minDiskMb?: number;
  minFreeRamMb?: number;
  lockWaitTimeoutMs?: number;
  lockPollIntervalMs?: number;
  verifyInstalledFn?: () => Promise<{ ok: boolean; detail?: string }>;
  onStateChange?: (record: DependencyStateRecord) => void;
  deps?: PackageManagerDeps;
}

const APT_LOCK_FILES = [
  '/var/lib/apt/lists/lock',
  '/var/lib/dpkg/lock',
  '/var/lib/dpkg/lock-frontend',
  '/var/cache/apt/archives/lock',
];

const APT_PROCESS_NAMES = new Set([
  'apt-get',
  'apt',
  'dpkg',
  'dpkg-deb',
  'aptitude',
  'unattended-upgr',
  'unattended-upgrade',
]);

const dependencyStates = new Map<string, DependencyStateRecord>();
let aptQueueTail: Promise<unknown> = Promise.resolve();

function setDependencyState(
  id: string,
  state: DependencyLifecycleState,
  patch: Partial<Omit<DependencyStateRecord, 'id' | 'state' | 'updatedAt'>> = {},
  onStateChange?: (record: DependencyStateRecord) => void
): DependencyStateRecord {
  const prev = dependencyStates.get(id);
  const next: DependencyStateRecord = {
    id,
    state,
    progressPercent: patch.progressPercent ?? prev?.progressPercent ?? 0,
    message: patch.message ?? prev?.message ?? state,
    errorMessage: patch.errorMessage !== undefined ? patch.errorMessage : null,
    lockHolder: patch.lockHolder !== undefined ? patch.lockHolder : null,
    updatedAt: new Date().toISOString(),
  };
  dependencyStates.set(id, next);
  onStateChange?.(next);
  return next;
}

export function getDependencyState(id: string): DependencyStateRecord | null {
  return dependencyStates.get(id) || null;
}

export function listDependencyStates(): DependencyStateRecord[] {
  return Array.from(dependencyStates.values());
}

export function clearDependencyStateForTest(id?: string): void {
  if (id) {
    dependencyStates.delete(id);
  } else {
    dependencyStates.clear();
  }
}

export function checkHostResources(minDiskMb = 256, minFreeRamMb = 256): ResourceCheckResult {
  const freeRamMb = Math.round(os.freemem() / (1024 * 1024));
  let diskAvailableMb: number | null = null;
  try {
    const stat = fs.statfsSync(PATHS.root);
    diskAvailableMb = Math.round((Number(stat.bavail) * Number(stat.bsize)) / (1024 * 1024));
  } catch {
    diskAvailableMb = null;
  }

  if (diskAvailableMb !== null && diskAvailableMb < minDiskMb) {
    return {
      ok: false,
      diskAvailableMb,
      freeRamMb,
      reason: `Insufficient disk space (${diskAvailableMb} MB free, requires at least ${minDiskMb} MB).`,
    };
  }
  if (freeRamMb < minFreeRamMb) {
    return {
      ok: false,
      diskAvailableMb,
      freeRamMb,
      reason: `Insufficient free RAM (${freeRamMb} MB free, requires at least ${minFreeRamMb} MB).`,
    };
  }
  return { ok: true, diskAvailableMb, freeRamMb };
}

function readOsDistroLabel(): string {
  try {
    const raw = fs.readFileSync('/etc/os-release', 'utf8');
    const pretty = raw.match(/^PRETTY_NAME="?(.*?)"?$/m)?.[1];
    if (pretty) return pretty;
    const id = raw.match(/^ID="?(.*?)"?$/m)?.[1];
    const ver = raw.match(/^VERSION_ID="?(.*?)"?$/m)?.[1];
    return [id, ver].filter(Boolean).join(' ') || os.platform();
  } catch {
    return `${os.type()} ${os.release()}`;
  }
}

function isPathWritable(targetPath: string): boolean {
  try {
    const checkTarget = fs.existsSync(targetPath) ? targetPath : path.dirname(targetPath);
    fs.accessSync(checkTarget, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

export function detectPackageRuntimeEnvironment(): RuntimeEnvironmentInfo {
  const osPlatform = os.platform();
  const osArch = os.arch();
  const osDistro = osPlatform === 'linux' ? readOsDistroLabel() : `${osPlatform} (${os.release()})`;
  let currentUser = 'unknown';
  try {
    currentUser = os.userInfo().username || 'unknown';
  } catch {
    currentUser = process.env.USER || 'unknown';
  }

  const effectiveUid =
    typeof process.geteuid === 'function'
      ? process.geteuid()
      : typeof process.getuid === 'function'
        ? process.getuid()
        : null;
  const isRoot = effectiveUid === 0;

  const aptBinaryExists =
    osPlatform === 'linux' &&
    (fs.existsSync('/usr/bin/apt-get') || fs.existsSync('/bin/apt-get')) &&
    (fs.existsSync('/usr/bin/dpkg') || fs.existsSync('/bin/dpkg'));

  const aptListsTarget = fs.existsSync('/var/lib/apt/lists') ? '/var/lib/apt/lists' : '/var/lib/apt';
  const aptWritable =
    aptBinaryExists && isPathWritable(aptListsTarget) && isPathWritable('/var/lib/dpkg');
  const hasInstallPrivileges = aptBinaryExists && (isRoot || aptWritable);

  const candidatePaths = Array.from(
    new Set([PATHS.root, PATHS.aiDir, PATHS.modelsDir, os.tmpdir(), os.homedir()])
  );
  const writablePaths = candidatePaths.filter((p) => isPathWritable(p));

  const res = checkHostResources(0, 0);
  const totalRamMb = Math.round(os.totalmem() / (1024 * 1024));

  return {
    osPlatform,
    osArch,
    osDistro,
    currentUser,
    effectiveUid,
    isRoot,
    aptAvailable: aptBinaryExists,
    aptWritable,
    hasInstallPrivileges,
    writablePaths,
    diskAvailableMb: res.diskAvailableMb,
    freeRamMb: res.freeRamMb,
    totalRamMb,
  };
}

export function defaultEnsureAptDirectories(): void {
  const dirs = ['/var/lib/apt/lists/partial', '/var/cache/apt/archives/partial'];
  for (const dir of dirs) {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true, mode: 0o755 });
    }
  }
}

export function hasFreshAptLists(maxAgeMs = 6 * 60 * 60 * 1000): boolean {
  const listsDir = '/var/lib/apt/lists';
  try {
    if (!fs.existsSync(listsDir)) return false;
    const entries = fs.readdirSync(listsDir, { withFileTypes: true });
    let newestMtime = 0;
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      if (entry.name === 'lock' || entry.name === 'partial') continue;
      if (entry.name.includes('Packages') || entry.name.includes('InRelease') || entry.name.includes('Release')) {
        const st = fs.statSync(path.join(listsDir, entry.name));
        if (st.mtimeMs > newestMtime) newestMtime = st.mtimeMs;
      }
    }
    if (newestMtime === 0) return false;
    return Date.now() - newestMtime < maxAgeMs;
  } catch {
    return false;
  }
}

async function execUtf8(
  file: string,
  args: string[],
  options?: { timeout?: number; env?: NodeJS.ProcessEnv }
): Promise<ExecResult> {
  const res = await execFileAsync(file, args, { ...options, encoding: 'utf8' });
  return {
    stdout: String(res.stdout || ''),
    stderr: String(res.stderr || ''),
  };
}

export async function inspectActivePackageLocks(
  execOverride?: PackageManagerDeps['execFn']
): Promise<LockHolderInfo | null> {
  const run = execOverride || execUtf8;

  const processes: Array<{ pid: number; comm: string; args: string }> = [];
  const lockFilesHeld: string[] = [];

  try {
    const { stdout } = await run('ps', ['-eo', 'pid,comm,args'], { timeout: 3000 });
    for (const line of String(stdout || '').split('\n').slice(1)) {
      const match = line.trim().match(/^(\d+)\s+(\S+)\s+(.+)$/);
      if (!match) continue;
      const pid = Number(match[1]);
      const comm = match[2];
      const args = match[3];
      if (pid === process.pid) continue;
      if (APT_PROCESS_NAMES.has(comm)) {
        processes.push({ pid, comm, args: args.slice(0, 180) });
      }
    }
  } catch {
    // ps unavailable or failed
  }

  for (const lockFile of APT_LOCK_FILES) {
    if (!fs.existsSync(lockFile)) continue;
    try {
      const { stdout } = await run('fuser', [lockFile], { timeout: 2000 });
      const pids = String(stdout || '')
        .trim()
        .split(/\s+/)
        .map((s) => Number(s.replace(/[^\d]/g, '')))
        .filter((n) => Number.isFinite(n) && n > 0 && n !== process.pid);
      if (pids.length > 0) {
        lockFilesHeld.push(`${lockFile} (PIDs: ${pids.join(', ')})`);
      }
    } catch {
      // fuser exits 1 when no process holds the lock (normal), or may not exist
    }
  }

  if (processes.length === 0 && lockFilesHeld.length === 0) {
    return null;
  }

  const procText = processes.map((p) => `PID ${p.pid} (${p.comm}: ${p.args})`).join('; ');
  const lockText = lockFilesHeld.join('; ');
  const summary = [procText, lockText].filter(Boolean).join(' | ') || 'Active APT/dpkg operation in progress';
  return {
    lockFilesHeld,
    processes,
    summary,
  };
}

export function runSerializedPackageTask<T>(task: () => Promise<T>): Promise<T> {
  const next = aptQueueTail.then(task, task);
  aptQueueTail = next.then(
    () => undefined,
    () => undefined
  );
  return next;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function waitForPackageLocksToClear(options: {
  dependencyId: string;
  maxWaitMs?: number;
  pollIntervalMs?: number;
  onStateChange?: (record: DependencyStateRecord) => void;
  deps?: PackageManagerDeps;
}): Promise<void> {
  const maxWaitMs = options.maxWaitMs ?? 25_000;
  const pollIntervalMs = options.pollIntervalMs ?? 1500;
  const detect = options.deps?.detectLockHolderFn || (() => inspectActivePackageLocks(options.deps?.execFn));
  const sleep = options.deps?.sleepFn || defaultSleep;

  const deadline = Date.now() + maxWaitMs;
  let lastHolder: LockHolderInfo | null = null;

  while (true) {
    lastHolder = await detect();
    if (!lastHolder) return;

    if (Date.now() >= deadline) {
      const msg = `Package manager is locked by another active process: ${lastHolder.summary}. Refusing concurrent apt-get execution and leaving existing lock files intact.`;
      setDependencyState(
        options.dependencyId,
        'failed',
        {
          progressPercent: 0,
          message: 'Package manager lock timeout',
          errorMessage: msg,
          lockHolder: lastHolder,
        },
        options.onStateChange
      );
      throw new Error(msg);
    }

    setDependencyState(
      options.dependencyId,
      'waiting_for_package_manager',
      {
        progressPercent: 10,
        message: `Waiting for package manager lock to clear (${lastHolder.summary})...`,
        lockHolder: lastHolder,
      },
      options.onStateChange
    );

    await sleep(pollIntervalMs);
  }
}

export async function installAptPackagesSerialized(
  options: SerializedAptInstallOptions
): Promise<DependencyStateRecord> {
  if (os.platform() !== 'linux' && !options.deps?.execFn) {
    return setDependencyState(
      options.dependencyId,
      'unsupported',
      {
        progressPercent: 0,
        message: `APT package installation is not supported on ${os.platform()}.`,
        errorMessage: `Unsupported OS platform: ${os.platform()}.`,
      },
      options.onStateChange
    );
  }

  return runSerializedPackageTask(async () => {
    const execFn = options.deps?.execFn || execUtf8;
    const checkRes = options.deps?.checkResourcesFn || checkHostResources;
    const isFresh = options.deps?.hasFreshAptListsFn || hasFreshAptLists;

    setDependencyState(
      options.dependencyId,
      'checking',
      {
        progressPercent: 5,
        message: 'Checking disk, RAM, and package manager state...',
      },
      options.onStateChange
    );

    // If caller verifies target dependency is already installed & working, skip APT completely
    if (options.verifyInstalledFn) {
      try {
        const preCheck = await options.verifyInstalledFn();
        if (preCheck.ok) {
          return setDependencyState(
            options.dependencyId,
            'ready',
            {
              progressPercent: 100,
              message: preCheck.detail || 'Already installed and verified.',
              errorMessage: null,
            },
            options.onStateChange
          );
        }
      } catch {
        // Proceed with installation check
      }
    }

    const resources = checkRes(options.minDiskMb ?? 256, options.minFreeRamMb ?? 256);
    if (!resources.ok) {
      const msg = resources.reason || 'Insufficient disk space or free memory for package installation.';
      setDependencyState(
        options.dependencyId,
        'failed',
        {
          progressPercent: 0,
          message: 'Insufficient system resources',
          errorMessage: msg,
        },
        options.onStateChange
      );
      throw new Error(msg);
    }

    const runtimeEnv = options.deps?.runtimeEnvFn
      ? options.deps.runtimeEnvFn()
      : options.deps?.execFn
        ? null
        : detectPackageRuntimeEnvironment();

    if (runtimeEnv && (!runtimeEnv.aptAvailable || !runtimeEnv.hasInstallPrivileges)) {
      const uidPart = runtimeEnv.effectiveUid !== null ? `UID ${runtimeEnv.effectiveUid}` : 'unknown UID';
      const detail = !runtimeEnv.aptAvailable
        ? `APT package manager is unavailable on ${runtimeEnv.osDistro} (${runtimeEnv.osArch}).`
        : `Insufficient APT privileges: process is running as non-root user "${runtimeEnv.currentUser}" (${uidPart}) without write access to /var/lib/apt/lists.`;
      const msg = `PRIVILEGE_REQUIRED: ${detail} Cannot install [${options.packages.join(', ')}] via apt-get at runtime. Pre-install required packages in Dockerfile or container image as root.`;
      setDependencyState(
        options.dependencyId,
        'failed',
        {
          progressPercent: 0,
          message: 'System package installation requires root/image privileges',
          errorMessage: msg,
        },
        options.onStateChange
      );
      throw new Error(msg);
    }

    await waitForPackageLocksToClear({
      dependencyId: options.dependencyId,
      maxWaitMs: options.lockWaitTimeoutMs ?? 25_000,
      pollIntervalMs: options.lockPollIntervalMs ?? 1500,
      onStateChange: options.onStateChange,
      deps: options.deps,
    });

    const aptEnv: NodeJS.ProcessEnv = {
      ...process.env,
      DEBIAN_FRONTEND: 'noninteractive',
    };

    try {
      const ensureAptDirs =
        options.deps?.ensureAptDirectoriesFn || (options.deps?.execFn ? () => {} : defaultEnsureAptDirectories);
      ensureAptDirs();

      // Check dpkg audit inside serialized lock ONLY when no other process holds lock
      let auditOutput = '';
      try {
        const auditRes = await execFn('dpkg', ['--audit'], { timeout: 10_000, env: aptEnv });
        auditOutput = `${auditRes.stdout || ''}${auditRes.stderr || ''}`.trim();
      } catch (auditErr) {
        auditOutput = auditErr instanceof Error ? auditErr.message : 'dpkg audit flagged pending state';
      }

      if (auditOutput.length > 0) {
        setDependencyState(
          options.dependencyId,
          'installing',
          {
            progressPercent: 20,
            message: 'Completing interrupted dpkg package configuration...',
          },
          options.onStateChange
        );
        await execFn('dpkg', ['--configure', '-a'], { timeout: 120_000, env: aptEnv });
      }

      if (!isFresh(6 * 60 * 60 * 1000)) {
        setDependencyState(
          options.dependencyId,
          'installing',
          {
            progressPercent: 35,
            message: 'Updating APT package index...',
          },
          options.onStateChange
        );
        await execFn('apt-get', ['update', '-qq'], { timeout: 90_000, env: aptEnv });
      }

      setDependencyState(
        options.dependencyId,
        'installing',
        {
          progressPercent: 60,
          message: `Installing packages (${options.packages.join(', ')})...`,
        },
        options.onStateChange
      );

      await execFn(
        'apt-get',
        ['install', '-y', '--no-install-recommends', ...options.packages],
        { timeout: 180_000, env: aptEnv }
      );

      if (options.verifyInstalledFn) {
        setDependencyState(
          options.dependencyId,
          'initializing',
          {
            progressPercent: 90,
            message: 'Verifying installed dependency...',
          },
          options.onStateChange
        );
        const postCheck = await options.verifyInstalledFn();
        if (!postCheck.ok) {
          throw new Error(postCheck.detail || `Post-install verification failed for ${options.dependencyId}.`);
        }
      }

      writeLog('AUDIT', 'Serialized APT installation succeeded', {
        dependencyId: options.dependencyId,
        packages: options.packages,
      });

      return setDependencyState(
        options.dependencyId,
        'ready',
        {
          progressPercent: 100,
          message: `Installed and verified (${options.packages.join(', ')}).`,
          errorMessage: null,
          lockHolder: null,
        },
        options.onStateChange
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Package installation failed.';
      writeLog('ERROR', 'Serialized APT installation failed', {
        dependencyId: options.dependencyId,
        packages: options.packages,
        error: msg,
      });
      setDependencyState(
        options.dependencyId,
        'failed',
        {
          progressPercent: 0,
          message: 'Installation failed',
          errorMessage: msg,
        },
        options.onStateChange
      );
      throw err;
    }
  });
}

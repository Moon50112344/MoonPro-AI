import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { PATHS } from '../config/env.ts';
import { detectHardware } from './hardwareService.ts';
import { writeLog } from './logger.ts';
import { installAptPackagesSerialized } from './packageManager.ts';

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
  updatedAt: string;
}

export const MEDIA_MODEL_REPO = 'segmind/tiny-sd';
export const MEDIA_VENV_DIR = path.join(PATHS.aiDir, 'venv-media');
export const MEDIA_VENV_PYTHON = path.join(MEDIA_VENV_DIR, 'bin', 'python');
export const MEDIA_MODEL_DIR = path.join(PATHS.modelsDir, 'tiny-sd');
const MEDIA_MARKER_PATH = path.join(MEDIA_VENV_DIR, '.moonpro_media_ready.json');
const INSTALL_LOCK_PATH = '/tmp/moonpro-media-install.lock';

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
    return true;
  } catch {
    return false;
  }
}

export async function getMediaDependencyStatus(): Promise<MediaDependencyStatus> {
  if (activeInstallPromise) {
    return { ...currentStatus };
  }

  const venvReady = await isMediaVenvReady();
  const modelReady = isMediaModelInstalledOnDisk();
  if (venvReady && modelReady) {
    return setStatus({
      stage: 'ready',
      ready: true,
      progressPercent: 100,
      message: 'Local MoonPro 1.0.1 diffusion image & video runtime is installed and ready.',
      errorMessage: null,
    });
  }

  const hw = await detectHardware();
  if (hw.totalRamMb < 2048 || (hw.diskAvailableMb !== null && hw.diskAvailableMb < 2500)) {
    return setStatus({
      stage: 'hardware_insufficient',
      ready: false,
      progressPercent: 0,
      message: 'Host hardware has insufficient RAM or free disk space for local media generation.',
      errorMessage: `Requires >= 2048 MB RAM and >= 2500 MB free disk (detected ${hw.totalRamMb} MB RAM, ${hw.diskAvailableMb ?? '?'} MB disk).`,
    });
  }

  if (currentStatus.stage === 'failed') {
    return { ...currentStatus };
  }

  return setStatus({
    stage: 'not_installed',
    ready: false,
    progressPercent: 0,
    message: 'Local diffusion engine ready to auto-install on first MoonPro 1.0.1 image/video request.',
    errorMessage: null,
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

export async function ensureMediaEngineReady(options: {
  signal?: AbortSignal;
  onProgress?: (status: MediaDependencyStatus) => void;
} = {}): Promise<MediaDependencyStatus> {
  const existing = await getMediaDependencyStatus();
  if (existing.ready) {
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
        message: 'Checking host compatibility and Python media dependencies...',
        errorMessage: null,
      });

      const hw = await detectHardware();
      if (hw.totalRamMb < 2048 || (hw.diskAvailableMb !== null && hw.diskAvailableMb < 2500)) {
        emit({
          stage: 'hardware_insufficient',
          ready: false,
          progressPercent: 0,
          message: 'Host resources insufficient for local media generation.',
          errorMessage: `Requires >= 2048 MB RAM and >= 2500 MB free disk.`,
        });
        throw new Error('Insufficient RAM or disk space for local media generation.');
      }

      // 1. Check python3-venv + pip + ffmpeg via serialized packageManager (never concurrent APT!)
      let needAptPkgs: string[] = [];
      try {
        await execFileAsync('python3', ['-m', 'venv', '--help'], { timeout: 5000 });
        // Check if python3-venv ensurepip works or dpkg has python3-venv & python3-pip
        const { stdout } = await execFileAsync('dpkg-query', ['-W', '-f=${Status}\n', 'python3-venv', 'python3-pip'], {
          timeout: 5000,
        }).catch(() => ({ stdout: '' }));
        if (!stdout.includes('install ok installed') || stdout.split('\n').filter((l) => l.includes('install ok installed')).length < 2) {
          needAptPkgs.push('python3-venv', 'python3-pip');
        }
      } catch {
        needAptPkgs.push('python3-venv', 'python3-pip');
      }

      if (!hw.binaries.ffmpeg) {
        needAptPkgs.push('ffmpeg');
      }

      needAptPkgs = Array.from(new Set(needAptPkgs));
      if (needAptPkgs.length > 0) {
        emit({
          stage: 'waiting_for_package_manager',
          progressPercent: 10,
          message: `Installing system Python environment packages (${needAptPkgs.join(', ')})...`,
        });
        await installAptPackagesSerialized({
          dependencyId: 'moonpro-media-apt',
          packages: needAptPkgs,
          minDiskMb: 2500,
          minFreeRamMb: 512,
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

      // 2. Create isolated virtual environment ai/venv-media
      if (!fs.existsSync(MEDIA_VENV_PYTHON)) {
        emit({
          stage: 'installing_runtime',
          progressPercent: 20,
          message: 'Creating isolated Python media runtime...',
        });
        fs.mkdirSync(path.dirname(MEDIA_VENV_DIR), { recursive: true });
        await runSpawnedCommand('python3', ['-m', 'venv', MEDIA_VENV_DIR], {
          signal: options.signal,
          timeoutMs: 120_000,
        });
      }

      // 3. Install CPU PyTorch + Diffusers + HuggingFace Hub (idempotent, verified import check)
      const importsOk = await isMediaVenvReady();
      if (!importsOk) {
        emit({
          stage: 'installing_runtime',
          progressPercent: 25,
          message: 'Installing CPU PyTorch runtime for local image & video generation...',
        });
        await runSpawnedCommand(
          MEDIA_VENV_PYTHON,
          ['-m', 'pip', 'install', '--no-cache-dir', '--retries', '5', '--timeout', '60', '--upgrade', 'pip'],
          { signal: options.signal, timeoutMs: 180_000 }
        );

        emit({
          stage: 'installing_runtime',
          progressPercent: 35,
          message: 'Installing PyTorch (CPU) inference libraries...',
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
          progressPercent: 50,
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
        fs.mkdirSync(MEDIA_MODEL_DIR, { recursive: true });
        emit({
          stage: 'downloading_model',
          progressPercent: 60,
          message: `Downloading local diffusion model (${MEDIA_MODEL_REPO}) with resume support...`,
        });

        const expectedApproxBytes = 1020 * 1024 * 1024;
        const progressPoller = setInterval(() => {
          const downloaded = getDirectorySizeBytes(MEDIA_MODEL_DIR);
          const pct = Math.min(94, 60 + Math.round((downloaded / expectedApproxBytes) * 34));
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
      emit({
        stage: 'verifying',
        progressPercent: 96,
        message: 'Verifying local image & video diffusion runtime...',
      });
      await execFileAsync(
        MEDIA_VENV_PYTHON,
        ['-c', 'import torch, diffusers, transformers, safetensors, PIL; print("ok")'],
        { timeout: 20_000 }
      );
      if (!isMediaModelInstalledOnDisk()) {
        throw new Error('Model weight verification failed: required weights missing after download.');
      }

      fs.writeFileSync(
        MEDIA_MARKER_PATH,
        JSON.stringify({ verified: true, modelRepo: MEDIA_MODEL_REPO, verifiedAt: new Date().toISOString() }, null, 2),
        'utf8'
      );

      writeLog('INFO', 'MoonPro 1.0.1 lazy media engine installed & verified', {
        modelDir: MEDIA_MODEL_DIR,
        venvPython: MEDIA_VENV_PYTHON,
      });

      return emit({
        stage: 'ready',
        ready: true,
        progressPercent: 100,
        message: 'Local MoonPro 1.0.1 diffusion image & video runtime is ready.',
        errorMessage: null,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Media dependency installation failed.';
      emit({
        stage: 'failed',
        ready: false,
        progressPercent: 0,
        message: `Local media setup interrupted: ${msg}`,
        errorMessage: msg,
      });
      writeLog('WARN', 'MoonPro media dependency installation failed', { error: msg });
      throw err;
    } finally {
      fs.rmSync(INSTALL_LOCK_PATH, { force: true });
      activeInstallPromise = null;
    }
  };

  activeInstallPromise = runInstall();
  return activeInstallPromise;
}

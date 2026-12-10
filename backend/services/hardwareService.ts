import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { PATHS } from '../config/env.ts';

const execFileAsync = promisify(execFile);

export interface HardwareProfile {
  platform: string;
  arch: string;
  hostname: string;
  cpuModel: string;
  cpuCores: number;
  totalRamMb: number;
  freeRamMb: number;
  usedRamPercent: number;
  diskAvailableMb: number | null;
  gpu: {
    available: boolean;
    vendor: string | null;
    name: string | null;
    vramMb: number | null;
    details: string;
  };
  binaries: {
    ffmpeg: boolean;
    python3: boolean;
    tesseract: boolean;
    llamaServer: boolean;
    llamaCli: boolean;
    ollama: boolean;
    whisper: boolean;
    piper: boolean;
  };
  pythonPackages: {
    pandas: boolean;
    numpy: boolean;
    matplotlib: boolean;
    openpyxl: boolean;
  };
  detectedAt: string;
}

async function checkBinary(cmd: string): Promise<boolean> {
  try {
    await execFileAsync('which', [cmd], { timeout: 2000 });
    return true;
  } catch {
    return false;
  }
}

async function checkPythonPackages(): Promise<{
  pandas: boolean;
  numpy: boolean;
  matplotlib: boolean;
  openpyxl: boolean;
}> {
  try {
    const { stdout } = await execFileAsync(
      'python3',
      [
        '-I',
        '-c',
        "import importlib.util, json; print(json.dumps({m: bool(importlib.util.find_spec(m)) for m in ['pandas','numpy','matplotlib','openpyxl']}))",
      ],
      { timeout: 3000 }
    );
    return JSON.parse(stdout.trim()) as {
      pandas: boolean;
      numpy: boolean;
      matplotlib: boolean;
      openpyxl: boolean;
    };
  } catch {
    return { pandas: false, numpy: false, matplotlib: false, openpyxl: false };
  }
}

async function checkLlamaServerBinary(): Promise<boolean> {
  if (await checkBinary('llama-server')) return true;
  const binDir = path.join(PATHS.root, 'ai', 'bin');
  if (!fs.existsSync(binDir)) return false;
  if (fs.existsSync(path.join(binDir, 'llama-server'))) return true;
  try {
    for (const entry of fs.readdirSync(binDir, { withFileTypes: true })) {
      if (entry.isDirectory() && fs.existsSync(path.join(binDir, entry.name, 'llama-server'))) {
        return true;
      }
    }
  } catch {
    // ignore unreadable dir
  }
  return false;
}

async function detectGpu(): Promise<HardwareProfile['gpu']> {
  try {
    const { stdout } = await execFileAsync(
      'nvidia-smi',
      ['--query-gpu=name,memory.total', '--format=csv,noheader,nounits'],
      { timeout: 2500 }
    );
    const line = stdout.trim().split('\n')[0];
    if (line) {
      const [name, mem] = line.split(',').map((s) => s.trim());
      return {
        available: true,
        vendor: 'NVIDIA',
        name: name || 'NVIDIA GPU',
        vramMb: Number(mem) || null,
        details: `CUDA GPU detected: ${name}`,
      };
    }
  } catch {
    // No nvidia-smi
  }

  try {
    if (fs.existsSync('/dev/kfd')) {
      return {
        available: true,
        vendor: 'AMD',
        name: 'ROCm device (/dev/kfd)',
        vramMb: null,
        details: 'AMD ROCm compute device detected',
      };
    }
  } catch {
    // ignore
  }

  return {
    available: false,
    vendor: null,
    name: null,
    vramMb: null,
    details: 'No dedicated GPU accelerator detected; CPU-only mode active',
  };
}

let cachedHardware: { profile: HardwareProfile; expiresAt: number } | null = null;

export async function detectHardware(forceRefresh = false): Promise<HardwareProfile> {
  const now = Date.now();
  if (!forceRefresh && cachedHardware && cachedHardware.expiresAt > now) {
    // Refresh live RAM numbers quickly
    const totalRamMb = Math.round(os.totalmem() / (1024 * 1024));
    const freeRamMb = Math.round(os.freemem() / (1024 * 1024));
    return {
      ...cachedHardware.profile,
      totalRamMb,
      freeRamMb,
      usedRamPercent: Math.round(((totalRamMb - freeRamMb) / Math.max(1, totalRamMb)) * 100),
      detectedAt: new Date().toISOString(),
    };
  }

  const cpus = os.cpus();
  const totalRamMb = Math.round(os.totalmem() / (1024 * 1024));
  const freeRamMb = Math.round(os.freemem() / (1024 * 1024));

  let diskAvailableMb: number | null = null;
  try {
    const stat = fs.statfsSync(PATHS.root);
    diskAvailableMb = Math.round((Number(stat.bavail) * Number(stat.bsize)) / (1024 * 1024));
  } catch {
    diskAvailableMb = null;
  }

  const [gpu, ffmpeg, python3, tesseract, llamaServer, llamaCli, ollama, whisper, piper, pythonPackages] =
    await Promise.all([
      detectGpu(),
      checkBinary('ffmpeg'),
      checkBinary('python3'),
      checkBinary('tesseract'),
      checkLlamaServerBinary(),
      checkBinary('llama-cli'),
      checkBinary('ollama'),
      checkBinary('whisper-cli').then((ok) => ok || checkBinary('whisper')),
      checkBinary('piper'),
      checkPythonPackages(),
    ]);

  let detectedCpuModel = cpus[0]?.model?.trim() || '';
  if (!detectedCpuModel || detectedCpuModel.toLowerCase() === 'unknown') {
    try {
      const cpuInfo = fs.readFileSync('/proc/cpuinfo', 'utf8');
      const match = cpuInfo.match(/model name\s*:\s*(.+)/i) || cpuInfo.match(/Hardware\s*:\s*(.+)/i);
      if (match?.[1]) {
        detectedCpuModel = match[1].trim();
      }
    } catch {
      // /proc/cpuinfo unavailable on non-Linux hosts
    }
  }
  if (!detectedCpuModel || detectedCpuModel.toLowerCase() === 'unknown') {
    detectedCpuModel = `${os.arch()} ${os.platform()} CPU`;
  }

  const profile: HardwareProfile = {
    platform: os.platform(),
    arch: os.arch(),
    hostname: os.hostname(),
    cpuModel: detectedCpuModel,
    cpuCores: cpus.length || 1,
    totalRamMb,
    freeRamMb,
    usedRamPercent: Math.round(((totalRamMb - freeRamMb) / Math.max(1, totalRamMb)) * 100),
    diskAvailableMb,
    gpu,
    binaries: {
      ffmpeg,
      python3,
      tesseract,
      llamaServer,
      llamaCli,
      ollama,
      whisper,
      piper,
    },
    pythonPackages,
    detectedAt: new Date().toISOString(),
  };

  cachedHardware = { profile, expiresAt: now + 15_000 };
  return profile;
}

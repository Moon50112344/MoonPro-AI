import fs from 'node:fs';
import { PATHS } from '../../backend/config/env.ts';
import { getCapabilitySnapshot } from '../../backend/services/capabilityService.ts';
import { detectHardware } from '../../backend/services/hardwareService.ts';
import { enqueueBackgroundJob, type JobRecord } from '../../backend/services/jobService.ts';
import { loadModelConfigFile } from '../../backend/services/modelManager.ts';

export interface VideoGenRequest {
  prompt: string;
  durationSeconds?: number;
  sourceImageFileId?: string;
}

export interface VideoCapabilityReport {
  available: boolean;
  status: string;
  reason: string;
  endpointUrl: string | null;
  installedModelFiles: string[];
  gpuDetected: boolean;
  vramMb: number | null;
}

async function probeJsonOk(url: string): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 900);
  try {
    const res = await fetch(url, { signal: controller.signal });
    return res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

function scanLocalVideoWeights(): string[] {
  if (!fs.existsSync(PATHS.modelsDir)) return [];
  try {
    return fs
      .readdirSync(PATHS.modelsDir)
      .filter((name) => /\.(safetensors|bin|pt)$/i.test(name) && /wan|svd|animate|cogvideo|ltx/i.test(name));
  } catch {
    return [];
  }
}

export async function getVideoGenerationCapabilities(): Promise<VideoCapabilityReport> {
  const [snapshot, hw] = await Promise.all([getCapabilitySnapshot(), detectHardware()]);
  const cap = snapshot.capabilities.find((c) => c.id === 'video_generation');
  const installedModelFiles = scanLocalVideoWeights();
  const cfg = loadModelConfigFile() as { videoEndpoint?: string };
  const wanUrl = cfg.videoEndpoint || process.env.MOONPRO_VIDEO_URL || 'http://127.0.0.1:8190';
  const alive = await probeJsonOk(`${wanUrl.replace(/\/$/, '')}/health`);

  if (alive && cap?.status === 'available' && hw.gpu.available) {
    return {
      available: true,
      status: 'available',
      reason: `Local video worker active at ${wanUrl}.`,
      endpointUrl: wanUrl,
      installedModelFiles,
      gpuDetected: hw.gpu.available,
      vramMb: hw.gpu.vramMb,
    };
  }

  return {
    available: false,
    status: cap?.status || 'hardware_insufficient',
    reason:
      cap?.reason ||
      (!hw.gpu.available
        ? 'Hardware GPU with sufficient VRAM (>= 12 GB) is not detected in this runtime for local video generation.'
        : 'No compatible local video generation model (e.g., Wan 2.1) or worker on 127.0.0.1:8190 is installed.'),
    endpointUrl: null,
    installedModelFiles,
    gpuDetected: hw.gpu.available,
    vramMb: hw.gpu.vramMb,
  };
}

export async function generateVideoLocally(_req: VideoGenRequest): Promise<never> {
  const report = await getVideoGenerationCapabilities();
  throw new Error(`VIDEO_GENERATION_UNAVAILABLE (${report.status}): ${report.reason}`);
}

export function enqueueVideoGenerationJob(userId: string, req: VideoGenRequest): JobRecord {
  return enqueueBackgroundJob(
    userId,
    'video_generation',
    { prompt: req.prompt, durationSeconds: req.durationSeconds || 4 },
    async () => {
      return generateVideoLocally(req);
    }
  );
}

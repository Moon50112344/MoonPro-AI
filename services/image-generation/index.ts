import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ensureRuntimeDirectories, PATHS } from '../../backend/config/env.ts';
import { getDb } from '../../backend/database/db.ts';
import { getCapabilitySnapshot } from '../../backend/services/capabilityService.ts';
import { detectHardware } from '../../backend/services/hardwareService.ts';
import { enqueueBackgroundJob, type JobRecord } from '../../backend/services/jobService.ts';
import { loadModelConfigFile } from '../../backend/services/modelManager.ts';

export interface ImageGenRequest {
  prompt: string;
  negativePrompt?: string;
  width?: number;
  height?: number;
  steps?: number;
  cfgScale?: number;
  count?: number;
}

export interface ImageCapabilityReport {
  available: boolean;
  status: string;
  reason: string;
  engineType: 'automatic1111' | 'comfyui' | 'none';
  endpointUrl: string | null;
  installedModelFiles: string[];
  gpuDetected: boolean;
  vramMb: number | null;
}

export interface GeneratedImageAsset {
  id: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  downloadUrl: string;
  createdAt: string;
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

function scanLocalDiffusionWeights(): string[] {
  if (!fs.existsSync(PATHS.modelsDir)) return [];
  try {
    return fs
      .readdirSync(PATHS.modelsDir)
      .filter((name) => /\.(safetensors|ckpt)$/i.test(name) && /sd|flux|diffusion|xl|dreamshaper/i.test(name));
  } catch {
    return [];
  }
}

export async function getImageGenerationCapabilities(): Promise<ImageCapabilityReport> {
  const [snapshot, hw] = await Promise.all([getCapabilitySnapshot(), detectHardware()]);
  const cap = snapshot.capabilities.find((c) => c.id === 'image_generation');
  const installedModelFiles = scanLocalDiffusionWeights();

  const cfg = loadModelConfigFile() as {
    imageEndpoint?: string;
    comfyuiEndpoint?: string;
  };
  const sdUrl = cfg.imageEndpoint || process.env.MOONPRO_SD_URL || 'http://127.0.0.1:7860';
  const comfyUrl = cfg.comfyuiEndpoint || process.env.MOONPRO_COMFYUI_URL || 'http://127.0.0.1:8188';

  const sdAlive = await probeJsonOk(`${sdUrl.replace(/\/$/, '')}/sdapi/v1/sd-models`);
  if (sdAlive && cap?.status === 'available') {
    return {
      available: true,
      status: 'available',
      reason: `Local Automatic1111/Stable Diffusion WebUI connected at ${sdUrl}.`,
      engineType: 'automatic1111',
      endpointUrl: sdUrl,
      installedModelFiles,
      gpuDetected: hw.gpu.available,
      vramMb: hw.gpu.vramMb,
    };
  }

  const comfyAlive = await probeJsonOk(`${comfyUrl.replace(/\/$/, '')}/system_stats`);
  if (comfyAlive && cap?.status === 'available') {
    return {
      available: true,
      status: 'available',
      reason: `Local ComfyUI engine connected at ${comfyUrl}.`,
      engineType: 'comfyui',
      endpointUrl: comfyUrl,
      installedModelFiles,
      gpuDetected: hw.gpu.available,
      vramMb: hw.gpu.vramMb,
    };
  }

  return {
    available: false,
    status: cap?.status || 'model_not_installed',
    reason:
      cap?.reason ||
      (hw.gpu.available
        ? 'No active local Stable Diffusion WebUI (127.0.0.1:7860) or ComfyUI (127.0.0.1:8188) engine detected.'
        : 'No compatible GPU accelerator or local Stable Diffusion / FLUX model is available in this runtime.'),
    engineType: 'none',
    endpointUrl: null,
    installedModelFiles,
    gpuDetected: hw.gpu.available,
    vramMb: hw.gpu.vramMb,
  };
}

export async function generateImageLocally(
  req: ImageGenRequest,
  userId?: string
): Promise<GeneratedImageAsset[]> {
  const report = await getImageGenerationCapabilities();
  if (!report.available || report.engineType !== 'automatic1111' || !report.endpointUrl) {
    throw new Error(`IMAGE_GENERATION_UNAVAILABLE (${report.status}): ${report.reason}`);
  }

  const prompt = String(req.prompt || '').trim();
  if (!prompt) {
    throw new Error('Image prompt is required.');
  }

  ensureRuntimeDirectories();
  const res = await fetch(`${report.endpointUrl.replace(/\/$/, '')}/sdapi/v1/txt2img`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      prompt,
      negative_prompt: req.negativePrompt || '',
      width: Math.min(1024, Math.max(256, Number(req.width || 512))),
      height: Math.min(1024, Math.max(256, Number(req.height || 512))),
      steps: Math.min(50, Math.max(10, Number(req.steps || 20))),
      cfg_scale: Number(req.cfgScale || 7),
      batch_size: Math.min(4, Math.max(1, Number(req.count || 1))),
    }),
  });

  if (!res.ok) {
    throw new Error(`Local diffusion worker returned HTTP ${res.status}.`);
  }

  const data = (await res.json()) as { images?: string[] };
  if (!Array.isArray(data.images) || data.images.length === 0) {
    throw new Error('Local diffusion worker did not return any image bytes.');
  }

  const db = getDb();
  const created: GeneratedImageAsset[] = [];

  for (let i = 0; i < data.images.length; i++) {
    const rawB64 = data.images[i].replace(/^data:image\/\w+;base64,/, '');
    const buf = Buffer.from(rawB64, 'base64');
    const id = crypto.randomUUID();
    const fileName = `moonpro-image-${i + 1}-${id.slice(0, 8)}.png`;
    const storagePath = path.join(PATHS.generatedImagesDir, `${id}_${fileName}`);
    fs.writeFileSync(storagePath, buf);

    if (userId) {
      db.prepare(`
        INSERT INTO generated_assets (id, user_id, asset_type, file_name, format, storage_path, mime_type, size_bytes, metadata_json, created_at)
        VALUES (?, ?, 'image', ?, 'png', ?, 'image/png', ?, ?, datetime('now'))
      `).run(id, userId, fileName, storagePath, buf.length, JSON.stringify({ prompt }));
    }

    created.push({
      id,
      fileName,
      mimeType: 'image/png',
      sizeBytes: buf.length,
      downloadUrl: `/api/multimodal/assets/${id}/download`,
      createdAt: new Date().toISOString(),
    });
  }

  return created;
}

export function enqueueImageGenerationJob(userId: string, req: ImageGenRequest): JobRecord {
  return enqueueBackgroundJob(
    userId,
    'image_generation',
    { prompt: req.prompt, width: req.width || 512, height: req.height || 512 },
    async ({ setProgress }) => {
      setProgress(15);
      const assets = await generateImageLocally(req, userId);
      setProgress(100);
      return { assets };
    }
  );
}

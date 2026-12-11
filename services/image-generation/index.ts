import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ensureRuntimeDirectories, PATHS } from '../../backend/config/env.ts';
import { getDb } from '../../backend/database/db.ts';
import { detectHardware } from '../../backend/services/hardwareService.ts';
import { enqueueBackgroundJob, type JobRecord } from '../../backend/services/jobService.ts';
import { writeLog } from '../../backend/services/logger.ts';
import {
  ensureMediaEngineReady,
  getMediaDependencyStatus,
  MEDIA_MODEL_DIR,
  MEDIA_VENV_PYTHON,
  type MediaDependencyStatus,
} from '../../backend/services/mediaDependencyService.ts';
import { loadModelConfigFile } from '../../backend/services/modelManager.ts';

export interface ImageGenRequest {
  prompt: string;
  negativePrompt?: string;
  width?: number;
  height?: number;
  steps?: number;
  cfgScale?: number;
  count?: number;
  seed?: number;
  conversationId?: string | null;
}

export interface ImageCapabilityReport {
  available: boolean;
  status: string;
  reason: string;
  engineType: 'automatic1111' | 'comfyui' | 'local_diffusers_cpu' | 'none';
  endpointUrl: string | null;
  installedModelFiles: string[];
  gpuDetected: boolean;
  vramMb: number | null;
  autoInstallRequired: boolean;
  dependencyStatus?: MediaDependencyStatus;
}

export interface GeneratedImageAsset {
  id: string;
  assetType: 'image';
  fileName: string;
  format: 'png';
  mimeType: string;
  sizeBytes: number;
  downloadUrl: string;
  previewUrl: string;
  metadata?: Record<string, unknown>;
  createdAt: string;
}

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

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
    const entries = fs.readdirSync(PATHS.modelsDir);
    const matches = entries.filter((name) => /\.(safetensors|ckpt)$/i.test(name) && /sd|flux|diffusion|xl|dreamshaper/i.test(name));
    if (fs.existsSync(path.join(MEDIA_MODEL_DIR, 'model_index.json'))) {
      matches.push('tiny-sd');
    }
    return matches;
  } catch {
    return [];
  }
}

export function validateGeneratedPngBuffer(buf: Buffer): { valid: boolean; reason?: string } {
  if (!buf || buf.length < 1024) {
    return { valid: false, reason: 'Generated PNG buffer is empty or too small.' };
  }
  if (!buf.subarray(0, 8).equals(PNG_MAGIC)) {
    return { valid: false, reason: 'Generated image does not start with a valid PNG header.' };
  }
  return { valid: true };
}

export async function getImageGenerationCapabilities(): Promise<ImageCapabilityReport> {
  const [hw, depStatus] = await Promise.all([detectHardware(), getMediaDependencyStatus()]);
  const installedModelFiles = scanLocalDiffusionWeights();

  const cfg = loadModelConfigFile() as {
    imageEndpoint?: string;
    comfyuiEndpoint?: string;
  };
  const sdUrl = cfg.imageEndpoint || process.env.MOONPRO_SD_URL || 'http://127.0.0.1:7860';
  const comfyUrl = cfg.comfyuiEndpoint || process.env.MOONPRO_COMFYUI_URL || 'http://127.0.0.1:8188';

  const sdAlive = await probeJsonOk(`${sdUrl.replace(/\/$/, '')}/sdapi/v1/sd-models`);
  if (sdAlive) {
    return {
      available: true,
      status: 'available',
      reason: `Local Automatic1111/Stable Diffusion WebUI connected at ${sdUrl}.`,
      engineType: 'automatic1111',
      endpointUrl: sdUrl,
      installedModelFiles,
      gpuDetected: hw.gpu.available,
      vramMb: hw.gpu.vramMb,
      autoInstallRequired: false,
      dependencyStatus: depStatus,
    };
  }

  const comfyAlive = await probeJsonOk(`${comfyUrl.replace(/\/$/, '')}/system_stats`);
  if (comfyAlive) {
    return {
      available: true,
      status: 'available',
      reason: `Local ComfyUI engine connected at ${comfyUrl}.`,
      engineType: 'comfyui',
      endpointUrl: comfyUrl,
      installedModelFiles,
      gpuDetected: hw.gpu.available,
      vramMb: hw.gpu.vramMb,
      autoInstallRequired: false,
      dependencyStatus: depStatus,
    };
  }

  if (depStatus.stage === 'hardware_insufficient') {
    return {
      available: false,
      status: 'hardware_insufficient',
      reason: depStatus.errorMessage || depStatus.message,
      engineType: 'none',
      endpointUrl: null,
      installedModelFiles,
      gpuDetected: hw.gpu.available,
      vramMb: hw.gpu.vramMb,
      autoInstallRequired: false,
      dependencyStatus: depStatus,
    };
  }

  return {
    available: true,
    status: 'available',
    reason: depStatus.ready
      ? 'Local MoonPro 1.0.1 Stable Diffusion engine is installed and ready.'
      : 'Local MoonPro 1.0.1 diffusion engine ready (dependencies auto-install on first image generation).',
    engineType: 'local_diffusers_cpu',
    endpointUrl: null,
    installedModelFiles,
    gpuDetected: hw.gpu.available,
    vramMb: hw.gpu.vramMb,
    autoInstallRequired: !depStatus.ready,
    dependencyStatus: depStatus,
  };
}

function runLocalDiffusersWorker(options: {
  prompt: string;
  negativePrompt?: string;
  outputPath: string;
  width: number;
  height: number;
  steps: number;
  cfgScale: number;
  seed?: number;
  signal?: AbortSignal;
  onProgress?: (percent: number, message: string) => void;
}): Promise<{ width: number; height: number }> {
  return new Promise((resolve, reject) => {
    if (options.signal?.aborted) {
      reject(new Error('IMAGE_GENERATION_CANCELLED'));
      return;
    }

    const workerScript = path.resolve(process.cwd(), 'services', 'image-generation', 'generate_image_worker.py');
    const args = [
      workerScript,
      '--model-dir',
      MEDIA_MODEL_DIR,
      '--prompt',
      options.prompt,
      '--negative-prompt',
      options.negativePrompt || 'blurry, distorted, low quality, watermark, text',
      '--output',
      options.outputPath,
      '--width',
      String(options.width),
      '--height',
      String(options.height),
      '--steps',
      String(options.steps),
      '--cfg-scale',
      String(options.cfgScale),
      '--seed',
      String(options.seed ?? -1),
    ];

    const child = spawn(MEDIA_VENV_PYTHON, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, PYTHONUNBUFFERED: '1' },
    });

    let stderrBuf = '';
    let finalDims = { width: options.width, height: options.height };

    const timeout = setTimeout(() => {
      child.kill('SIGTERM');
      reject(new Error('Local image generation timed out.'));
    }, 300_000);

    const onAbort = () => {
      child.kill('SIGTERM');
      setTimeout(() => {
        if (!child.killed) child.kill('SIGKILL');
      }, 1000);
      fs.rmSync(options.outputPath, { force: true });
      reject(new Error('IMAGE_GENERATION_CANCELLED'));
    };
    options.signal?.addEventListener('abort', onAbort, { once: true });

    let stdoutRemainder = '';
    child.stdout?.on('data', (chunk: Buffer) => {
      stdoutRemainder += chunk.toString('utf8');
      const lines = stdoutRemainder.split('\n');
      stdoutRemainder = lines.pop() || '';
      for (const line of lines) {
        const clean = line.trim();
        if (!clean) continue;
        try {
          const parsed = JSON.parse(clean) as {
            event?: string;
            percent?: number;
            message?: string;
            width?: number;
            height?: number;
          };
          if (parsed.event === 'progress') {
            options.onProgress?.(Number(parsed.percent || 30), String(parsed.message || 'Generating image...'));
          } else if (parsed.event === 'done') {
            finalDims = {
              width: Number(parsed.width || options.width),
              height: Number(parsed.height || options.height),
            };
          }
        } catch {
          // ignore non-json stdout
        }
      }
    });

    child.stderr?.on('data', (chunk: Buffer) => {
      stderrBuf = `${stderrBuf}\n${chunk.toString('utf8')}`.slice(-2500);
    });

    child.on('error', (err) => {
      clearTimeout(timeout);
      options.signal?.removeEventListener('abort', onAbort);
      reject(err);
    });

    child.on('close', (code) => {
      clearTimeout(timeout);
      options.signal?.removeEventListener('abort', onAbort);
      if (code === 0) {
        resolve(finalDims);
      } else {
        fs.rmSync(options.outputPath, { force: true });
        reject(new Error(`Image worker failed (exit ${code}): ${stderrBuf.trim() || 'Unknown worker error'}`));
      }
    });
  });
}

export async function generateImageLocally(
  req: ImageGenRequest,
  userId?: string,
  hooks: {
    signal?: AbortSignal;
    onProgress?: (percent: number, message: string) => void;
  } = {}
): Promise<GeneratedImageAsset[]> {
  const prompt = String(req.prompt || '').trim();
  if (!prompt) {
    throw new Error('Image prompt is required.');
  }

  const report = await getImageGenerationCapabilities();
  if (!report.available || report.engineType === 'none') {
    throw new Error(`IMAGE_GENERATION_UNAVAILABLE (${report.status}): ${report.reason}`);
  }

  ensureRuntimeDirectories();
  const db = getDb();
  const created: GeneratedImageAsset[] = [];

  if (report.engineType === 'automatic1111' && report.endpointUrl) {
    hooks.onProgress?.(25, 'Generating image with local Stable Diffusion WebUI...');
    const res = await fetch(`${report.endpointUrl.replace(/\/$/, '')}/sdapi/v1/txt2img`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: hooks.signal,
      body: JSON.stringify({
        prompt,
        negative_prompt: req.negativePrompt || '',
        width: Math.min(1024, Math.max(256, Number(req.width || 512))),
        height: Math.min(1024, Math.max(256, Number(req.height || 512))),
        steps: Math.min(50, Math.max(8, Number(req.steps || 20))),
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

    for (let i = 0; i < data.images.length; i++) {
      const rawB64 = data.images[i].replace(/^data:image\/\w+;base64,/, '');
      const buf = Buffer.from(rawB64, 'base64');
      const check = validateGeneratedPngBuffer(buf);
      if (!check.valid) throw new Error(check.reason || 'Invalid generated PNG.');

      const id = crypto.randomUUID();
      const fileName = `moonpro-image-${i + 1}-${id.slice(0, 8)}.png`;
      const storagePath = path.join(PATHS.generatedImagesDir, `${id}_${fileName}`);
      fs.writeFileSync(storagePath, buf);

      if (userId) {
        db.prepare(`
          INSERT INTO generated_assets (id, user_id, conversation_id, asset_type, file_name, format, storage_path, mime_type, size_bytes, metadata_json, created_at)
          VALUES (?, ?, ?, 'image', ?, 'png', ?, 'image/png', ?, ?, datetime('now'))
        `).run(
          id,
          userId,
          req.conversationId || null,
          fileName,
          storagePath,
          buf.length,
          JSON.stringify({ prompt, engine: 'automatic1111' })
        );
      }

      created.push({
        id,
        assetType: 'image',
        fileName,
        format: 'png',
        mimeType: 'image/png',
        sizeBytes: buf.length,
        downloadUrl: `/api/multimodal/assets/${id}/download`,
        previewUrl: `/api/multimodal/assets/${id}/download`,
        metadata: { prompt, engine: 'automatic1111' },
        createdAt: new Date().toISOString(),
      });
    }

    hooks.onProgress?.(100, 'Image generation complete.');
    return created;
  }

  // Lazy auto-install local diffusers engine if not installed yet
  await ensureMediaEngineReady({
    requiresFfmpeg: false,
    signal: hooks.signal,
    onProgress: (dep) => {
      if (!dep.ready) {
        hooks.onProgress?.(Math.min(45, Math.max(5, Math.round(dep.progressPercent * 0.45))), dep.message);
      }
    },
  });

  const batchCount = Math.min(4, Math.max(1, Number(req.count || 1)));
  const width = Math.min(768, Math.max(256, Number(req.width || 384)));
  const height = Math.min(768, Math.max(256, Number(req.height || 384)));
  const steps = Math.min(30, Math.max(4, Number(req.steps || 6)));
  const cfgScale = Number(req.cfgScale || 7.0);

  for (let i = 0; i < batchCount; i++) {
    if (hooks.signal?.aborted) {
      throw new Error('IMAGE_GENERATION_CANCELLED');
    }

    const id = crypto.randomUUID();
    const fileName = `moonpro-image-${i + 1}-${id.slice(0, 8)}.png`;
    const storagePath = path.join(PATHS.generatedImagesDir, `${id}_${fileName}`);

    const dims = await runLocalDiffusersWorker({
      prompt,
      negativePrompt: req.negativePrompt,
      outputPath: storagePath,
      width,
      height,
      steps,
      cfgScale,
      seed: req.seed !== undefined ? req.seed + i : undefined,
      signal: hooks.signal,
      onProgress: (pct, msg) => {
        const base = 45 + Math.round((i / batchCount) * 50);
        const mapped = Math.min(96, base + Math.round((pct / 100) * (50 / batchCount)));
        hooks.onProgress?.(mapped, msg);
      },
    });

    if (!fs.existsSync(storagePath)) {
      throw new Error('Local image generation completed without producing an output file.');
    }
    const buf = fs.readFileSync(storagePath);
    const check = validateGeneratedPngBuffer(buf);
    if (!check.valid) {
      fs.rmSync(storagePath, { force: true });
      throw new Error(check.reason || 'Generated PNG failed validation.');
    }

    const meta = {
      prompt,
      width: dims.width,
      height: dims.height,
      steps,
      engine: 'local_diffusers_cpu (segmind/tiny-sd)',
    };

    if (userId) {
      db.prepare(`
        INSERT INTO generated_assets (id, user_id, conversation_id, asset_type, file_name, format, storage_path, mime_type, size_bytes, metadata_json, created_at)
        VALUES (?, ?, ?, 'image', ?, 'png', ?, 'image/png', ?, ?, datetime('now'))
      `).run(id, userId, req.conversationId || null, fileName, storagePath, buf.length, JSON.stringify(meta));
    }

    created.push({
      id,
      assetType: 'image',
      fileName,
      format: 'png',
      mimeType: 'image/png',
      sizeBytes: buf.length,
      downloadUrl: `/api/multimodal/assets/${id}/download`,
      previewUrl: `/api/multimodal/assets/${id}/download`,
      metadata: meta,
      createdAt: new Date().toISOString(),
    });
  }

  writeLog('INFO', 'MoonPro 1.0.1 image generation succeeded', {
    count: created.length,
    width,
    height,
    userId: userId || null,
  });
  hooks.onProgress?.(100, 'Image generated successfully.');
  return created;
}

export function enqueueImageGenerationJob(userId: string, req: ImageGenRequest): JobRecord {
  return enqueueBackgroundJob(
    userId,
    'image_generation',
    { prompt: req.prompt, width: req.width || 384, height: req.height || 384 },
    async ({ signal, setProgress }) => {
      setProgress(10);
      const assets = await generateImageLocally(req, userId, {
        signal,
        onProgress: (pct) => setProgress(pct),
      });
      setProgress(100);
      return { assets };
    }
  );
}

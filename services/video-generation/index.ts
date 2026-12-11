import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { ensureRuntimeDirectories, PATHS } from '../../backend/config/env.ts';
import { getDb } from '../../backend/database/db.ts';
import { detectHardware } from '../../backend/services/hardwareService.ts';
import { enqueueBackgroundJob, type JobRecord } from '../../backend/services/jobService.ts';
import { writeLog } from '../../backend/services/logger.ts';
import {
  ensureMediaEngineReady,
  getMediaDependencyStatus,
  type MediaDependencyStatus,
} from '../../backend/services/mediaDependencyService.ts';
import { loadModelConfigFile } from '../../backend/services/modelManager.ts';
import { generateImageLocally } from '../image-generation/index.ts';

const execFileAsync = promisify(execFile);

export const VIDEO_DURATION_PRESETS = [10, 30, 60] as const;
export const MIN_VIDEO_DURATION_SECONDS = 1;
export const MAX_VIDEO_DURATION_SECONDS = 3600;

export interface VideoGenRequest {
  prompt: string;
  durationSeconds?: number;
  width?: number;
  height?: number;
  sourceImageFileId?: string;
  conversationId?: string | null;
}

export interface VideoCapabilityReport {
  available: boolean;
  status: string;
  reason: string;
  engineType: 'gpu_video_worker' | 'local_keyframes_ffmpeg' | 'none';
  endpointUrl: string | null;
  installedModelFiles: string[];
  gpuDetected: boolean;
  vramMb: number | null;
  presetsSeconds: number[];
  maxDurationSeconds: number;
  dependencyStatus?: MediaDependencyStatus;
}

export interface GeneratedVideoAsset {
  id: string;
  assetType: 'video';
  fileName: string;
  format: 'mp4';
  mimeType: string;
  sizeBytes: number;
  durationSeconds: number;
  width: number;
  height: number;
  downloadUrl: string;
  previewUrl: string;
  metadata?: Record<string, unknown>;
  createdAt: string;
}

export function validateVideoDurationSeconds(raw: unknown): {
  valid: boolean;
  durationSeconds: number;
  code?: string;
  error?: string;
} {
  if (raw === undefined || raw === null || raw === '') {
    return { valid: true, durationSeconds: 10 };
  }
  const num = Number(raw);
  if (!Number.isFinite(num) || Number.isNaN(num)) {
    return {
      valid: false,
      durationSeconds: 0,
      code: 'INVALID_VIDEO_DURATION',
      error: 'Video duration must be a valid number of seconds between 1 and 3600 (60 minutes).',
    };
  }
  const rounded = Math.round(num);
  if (num <= 0 || rounded < MIN_VIDEO_DURATION_SECONDS) {
    return {
      valid: false,
      durationSeconds: 0,
      code: 'INVALID_VIDEO_DURATION',
      error: 'Video duration must be at least 1 second.',
    };
  }
  if (num > MAX_VIDEO_DURATION_SECONDS) {
    return {
      valid: false,
      durationSeconds: 0,
      code: 'INVALID_VIDEO_DURATION',
      error: `Video duration cannot exceed ${MAX_VIDEO_DURATION_SECONDS} seconds (60 minutes).`,
    };
  }
  return { valid: true, durationSeconds: rounded };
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
  const [hw, depStatus] = await Promise.all([detectHardware(), getMediaDependencyStatus()]);
  const installedModelFiles = scanLocalVideoWeights();
  const cfg = loadModelConfigFile() as { videoEndpoint?: string };
  const wanUrl = cfg.videoEndpoint || process.env.MOONPRO_VIDEO_URL || 'http://127.0.0.1:8190';
  const alive = await probeJsonOk(`${wanUrl.replace(/\/$/, '')}/health`);

  if (alive && hw.gpu.available) {
    return {
      available: true,
      status: 'available',
      reason: `Local GPU video diffusion worker active at ${wanUrl}.`,
      engineType: 'gpu_video_worker',
      endpointUrl: wanUrl,
      installedModelFiles,
      gpuDetected: hw.gpu.available,
      vramMb: hw.gpu.vramMb,
      presetsSeconds: [...VIDEO_DURATION_PRESETS],
      maxDurationSeconds: MAX_VIDEO_DURATION_SECONDS,
      dependencyStatus: depStatus,
    };
  }

  if (!hw.binaries.ffmpeg) {
    return {
      available: false,
      status: 'service_offline',
      reason: 'FFmpeg video encoder is not installed on this host.',
      engineType: 'none',
      endpointUrl: null,
      installedModelFiles,
      gpuDetected: hw.gpu.available,
      vramMb: hw.gpu.vramMb,
      presetsSeconds: [...VIDEO_DURATION_PRESETS],
      maxDurationSeconds: MAX_VIDEO_DURATION_SECONDS,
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
      presetsSeconds: [...VIDEO_DURATION_PRESETS],
      maxDurationSeconds: MAX_VIDEO_DURATION_SECONDS,
      dependencyStatus: depStatus,
    };
  }

  return {
    available: true,
    status: 'available',
    reason: depStatus.ready
      ? 'MoonPro 1.0.1 local video synthesis ready (multi-scene diffusion keyframes + FFmpeg MP4 stitching, up to 3600s).'
      : 'MoonPro 1.0.1 local video synthesis ready (auto-installs diffusion dependencies on first use, up to 3600s).',
    engineType: 'local_keyframes_ffmpeg',
    endpointUrl: null,
    installedModelFiles,
    gpuDetected: hw.gpu.available,
    vramMb: hw.gpu.vramMb,
    presetsSeconds: [...VIDEO_DURATION_PRESETS],
    maxDurationSeconds: MAX_VIDEO_DURATION_SECONDS,
    dependencyStatus: depStatus,
  };
}

function runFfmpegCancellable(args: string[], signal?: AbortSignal, timeoutMs = 300_000): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('VIDEO_GENERATION_CANCELLED'));
      return;
    }

    const child = spawn('ffmpeg', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';

    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      reject(new Error('FFmpeg video encoding timed out.'));
    }, timeoutMs);

    const onAbort = () => {
      child.kill('SIGTERM');
      setTimeout(() => {
        if (!child.killed) child.kill('SIGKILL');
      }, 1000);
      reject(new Error('VIDEO_GENERATION_CANCELLED'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    child.stderr?.on('data', (d: Buffer) => {
      stderr = `${stderr}\n${d.toString('utf8')}`.slice(-2500);
    });

    child.on('error', (err) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      reject(err);
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      if (code === 0) resolve();
      else reject(new Error(`FFmpeg exited with code ${code}: ${stderr.trim()}`));
    });
  });
}

async function probeMp4Metadata(filePath: string): Promise<{ durationSeconds: number; width: number; height: number; codec: string }> {
  const { stdout } = await execFileAsync(
    'ffprobe',
    ['-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', filePath],
    { timeout: 15_000 }
  );
  const parsed = JSON.parse(stdout) as {
    format?: { duration?: string };
    streams?: Array<{ codec_type?: string; codec_name?: string; width?: number; height?: number }>;
  };
  const vStream = (parsed.streams || []).find((s) => s.codec_type === 'video') || parsed.streams?.[0];
  return {
    durationSeconds: Math.round(Number(parsed.format?.duration || 0) * 10) / 10,
    width: Number(vStream?.width || 0),
    height: Number(vStream?.height || 0),
    codec: String(vStream?.codec_name || 'h264'),
  };
}

function buildSceneVariants(prompt: string, keyframeCount: number): string[] {
  const phases = [
    `${prompt}, establishing wide shot, crisp lighting, rich colors`,
    `${prompt}, dynamic close-up camera motion, atmospheric depth`,
    `${prompt}, sweeping panoramic angle, dramatic light rays`,
    `${prompt}, cinematic golden hour detail, smooth motion atmosphere`,
    `${prompt}, epic concluding scene, vibrant clarity`,
  ];
  return phases.slice(0, keyframeCount);
}

export async function generateVideoLocally(
  req: VideoGenRequest,
  userId?: string,
  hooks: {
    signal?: AbortSignal;
    onProgress?: (percent: number, message: string) => void;
  } = {}
): Promise<GeneratedVideoAsset> {
  const prompt = String(req.prompt || '').trim();
  if (!prompt) {
    throw new Error('Video prompt is required.');
  }

  const durValidation = validateVideoDurationSeconds(req.durationSeconds);
  if (!durValidation.valid) {
    throw new Error(`${durValidation.code}: ${durValidation.error}`);
  }
  const durationSeconds = durValidation.durationSeconds;

  const report = await getVideoGenerationCapabilities();
  if (!report.available || report.engineType === 'none') {
    throw new Error(`VIDEO_GENERATION_UNAVAILABLE (${report.status}): ${report.reason}`);
  }

  ensureRuntimeDirectories();
  const db = getDb();

  const id = crypto.randomUUID();
  const fileName = `moonpro-video-${durationSeconds}s-${id.slice(0, 8)}.mp4`;
  const storagePath = path.join(PATHS.generatedVideosDir, `${id}_${fileName}`);

  // If external GPU video worker is online, delegate cleanly
  if (report.engineType === 'gpu_video_worker' && report.endpointUrl) {
    hooks.onProgress?.(20, 'Submitting video job to local GPU video worker...');
    const res = await fetch(`${report.endpointUrl.replace(/\/$/, '')}/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: hooks.signal,
      body: JSON.stringify({ prompt, durationSeconds }),
    });
    if (!res.ok) {
      throw new Error(`GPU video worker returned HTTP ${res.status}.`);
    }
    const buf = Buffer.from(await res.arrayBuffer());
    fs.writeFileSync(storagePath, buf);
    const metaInfo = await probeMp4Metadata(storagePath);
    const meta = { prompt, engine: 'gpu_video_worker', ...metaInfo };
    if (userId) {
      db.prepare(`
        INSERT INTO generated_assets (id, user_id, conversation_id, asset_type, file_name, format, storage_path, mime_type, size_bytes, metadata_json, created_at)
        VALUES (?, ?, ?, 'video', ?, 'mp4', ?, 'video/mp4', ?, ?, datetime('now'))
      `).run(id, userId, req.conversationId || null, fileName, storagePath, buf.length, JSON.stringify(meta));
    }
    hooks.onProgress?.(100, 'Video generation complete.');
    return {
      id,
      assetType: 'video',
      fileName,
      format: 'mp4',
      mimeType: 'video/mp4',
      sizeBytes: buf.length,
      durationSeconds: metaInfo.durationSeconds,
      width: metaInfo.width,
      height: metaInfo.height,
      downloadUrl: `/api/multimodal/assets/${id}/download`,
      previewUrl: `/api/multimodal/assets/${id}/download`,
      metadata: meta,
      createdAt: new Date().toISOString(),
    };
  }

  // Local MoonPro 1.0.1 Multi-Scene Diffusion Keyframe + FFmpeg Multi-Segment Stitching
  await ensureMediaEngineReady({
    requiresFfmpeg: true,
    signal: hooks.signal,
    onProgress: (dep) => {
      if (!dep.ready) {
        hooks.onProgress?.(Math.min(25, Math.max(5, Math.round(dep.progressPercent * 0.25))), dep.message);
      }
    },
  });

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `moonpro-vid-${id.slice(0, 8)}-`));
  try {
    const keyframeCount = durationSeconds <= 15 ? 2 : durationSeconds <= 45 ? 3 : durationSeconds <= 120 ? 4 : 5;
    const scenePrompts = buildSceneVariants(prompt, keyframeCount);
    const sceneFiles: string[] = [];

    const outWidth = 512;
    const outHeight = 288;

    // Step 1: Generate real local diffusion keyframes (lazy-installing runtime/model automatically if missing)
    for (let i = 0; i < scenePrompts.length; i++) {
      if (hooks.signal?.aborted) throw new Error('VIDEO_GENERATION_CANCELLED');
      hooks.onProgress?.(
        5 + Math.round((i / scenePrompts.length) * 60),
        `Synthesizing scene keyframe ${i + 1}/${scenePrompts.length}...`
      );
      const imgs = await generateImageLocally(
        {
          prompt: scenePrompts[i],
          width: 384,
          height: 256,
          steps: 8,
          count: 1,
          seed: 1000 + i * 77,
        },
        undefined,
        {
          signal: hooks.signal,
          onProgress: (p, msg) => {
            const overall = 5 + Math.round(((i + p / 100) / scenePrompts.length) * 60);
            hooks.onProgress?.(Math.min(68, overall), msg);
          },
        }
      );
      if (imgs.length === 0) {
        throw new Error(`Keyframe ${i + 1} generation produced no image.`);
      }
      // Locate generated file on disk to encode with ffmpeg
      const diskName = `${imgs[0].id}_${imgs[0].fileName}`;
      const diskPath = path.join(PATHS.generatedImagesDir, diskName);
      sceneFiles.push(diskPath);
    }

    // Step 2: Render distinct animated camera-motion H.264 segment clips (5s-10s each)
    const fps = 24;
    const baseClipDuration = Math.min(10, Math.max(4, Math.ceil(durationSeconds / sceneFiles.length)));
    const framesPerClip = baseClipDuration * fps;
    const clipPaths: string[] = [];

    for (let i = 0; i < sceneFiles.length; i++) {
      if (hooks.signal?.aborted) throw new Error('VIDEO_GENERATION_CANCELLED');
      const clipPath = path.join(tmpDir, `segment_${i}.mp4`);
      hooks.onProgress?.(
        70 + Math.round((i / sceneFiles.length) * 20),
        `Rendering animated video segment ${i + 1}/${sceneFiles.length}...`
      );

      // Smooth zoom + directional pan varied per segment for natural motion across scenes
      const zoomExpr = i % 2 === 0 ? `'min(zoom+0.0008,1.18)'` : `'max(1.18-on*0.0007,1.0)'`;
      const xExpr = i % 2 === 0 ? `'iw/2-(iw/zoom/2)+on*0.18'` : `'iw/2-(iw/zoom/2)-on*0.18'`;
      const yExpr = `'ih/2-(ih/zoom/2)'`;
      const vf = `scale=1024:576,zoompan=z=${zoomExpr}:x=${xExpr}:y=${yExpr}:d=${framesPerClip}:s=${outWidth}x${outHeight}:fps=${fps},format=yuv420p`;

      await runFfmpegCancellable(
        [
          '-y',
          '-loop',
          '1',
          '-i',
          sceneFiles[i],
          '-vf',
          vf,
          '-t',
          String(baseClipDuration),
          '-c:v',
          'libx264',
          '-preset',
          'veryfast',
          '-pix_fmt',
          'yuv420p',
          '-r',
          String(fps),
          clipPath,
        ],
        hooks.signal,
        180_000
      );
      clipPaths.push(clipPath);
    }

    // Clean temporary intermediate keyframe PNGs that weren't attached to DB
    for (const sf of sceneFiles) {
      fs.rmSync(sf, { force: true });
    }

    // Step 3: Stitch segments cleanly with concat demuxer to exact requested duration (supports 10s..3600s quickly!)
    hooks.onProgress?.(92, `Stitching ${durationSeconds}s MP4 video stream...`);
    const concatListPath = path.join(tmpDir, 'concat.txt');
    const repeatsNeeded = Math.ceil(durationSeconds / (clipPaths.length * baseClipDuration)) + 1;
    const concatLines: string[] = [];
    let accumulatedSec = 0;
    for (let r = 0; r < repeatsNeeded && accumulatedSec < durationSeconds; r++) {
      for (const cp of clipPaths) {
        if (accumulatedSec >= durationSeconds) break;
        concatLines.push(`file '${cp.replace(/'/g, "'\\''")}'`);
        accumulatedSec += baseClipDuration;
      }
    }
    fs.writeFileSync(concatListPath, `${concatLines.join('\n')}\n`, 'utf8');

    await runFfmpegCancellable(
      [
        '-y',
        '-f',
        'concat',
        '-safe',
        '0',
        '-i',
        concatListPath,
        '-t',
        String(durationSeconds),
        '-c:v',
        'copy',
        '-movflags',
        '+faststart',
        storagePath,
      ],
      hooks.signal,
      120_000
    );

    if (!fs.existsSync(storagePath)) {
      throw new Error('FFmpeg failed to write the final MP4 video file.');
    }

    const stat = fs.statSync(storagePath);
    const metaInfo = await probeMp4Metadata(storagePath);
    if (stat.size < 2048 || metaInfo.durationSeconds <= 0) {
      fs.rmSync(storagePath, { force: true });
      throw new Error('Generated MP4 video failed ffprobe integrity validation.');
    }

    const meta = {
      prompt,
      requestedDurationSeconds: durationSeconds,
      durationSeconds: metaInfo.durationSeconds,
      width: metaInfo.width,
      height: metaInfo.height,
      codec: metaInfo.codec,
      segmentsCount: clipPaths.length,
      engine: 'local_keyframes_ffmpeg (segmind/tiny-sd + ffmpeg)',
    };

    if (userId) {
      db.prepare(`
        INSERT INTO generated_assets (id, user_id, conversation_id, asset_type, file_name, format, storage_path, mime_type, size_bytes, metadata_json, created_at)
        VALUES (?, ?, ?, 'video', ?, 'mp4', ?, 'video/mp4', ?, ?, datetime('now'))
      `).run(id, userId, req.conversationId || null, fileName, storagePath, stat.size, JSON.stringify(meta));
    }

    writeLog('INFO', 'MoonPro 1.0.1 video generation succeeded', {
      durationSeconds: metaInfo.durationSeconds,
      requestedDurationSeconds: durationSeconds,
      sizeBytes: stat.size,
      userId: userId || null,
    });

    hooks.onProgress?.(100, 'Video generation complete.');

    return {
      id,
      assetType: 'video',
      fileName,
      format: 'mp4',
      mimeType: 'video/mp4',
      sizeBytes: stat.size,
      durationSeconds: metaInfo.durationSeconds,
      width: metaInfo.width,
      height: metaInfo.height,
      downloadUrl: `/api/multimodal/assets/${id}/download`,
      previewUrl: `/api/multimodal/assets/${id}/download`,
      metadata: meta,
      createdAt: new Date().toISOString(),
    };
  } catch (err) {
    fs.rmSync(storagePath, { force: true });
    throw err;
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

export function enqueueVideoGenerationJob(userId: string, req: VideoGenRequest): JobRecord {
  const check = validateVideoDurationSeconds(req.durationSeconds);
  if (!check.valid) {
    throw new Error(`${check.code}: ${check.error}`);
  }

  return enqueueBackgroundJob(
    userId,
    'video_generation',
    { prompt: req.prompt, durationSeconds: check.durationSeconds },
    async ({ signal, setProgress }) => {
      setProgress(5);
      const asset = await generateVideoLocally(
        { ...req, durationSeconds: check.durationSeconds },
        userId,
        {
          signal,
          onProgress: (pct) => setProgress(pct),
        }
      );
      setProgress(100);
      return { assets: [asset], asset };
    }
  );
}

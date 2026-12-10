import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { PATHS } from '../../backend/config/env.ts';
import { analyzeImageLocally } from '../vision-engine/index.ts';

const execFileAsync = promisify(execFile);

export interface VideoMetadata {
  durationSeconds: number | null;
  width: number | null;
  height: number | null;
  codec: string | null;
  hasAudio: boolean;
  frameCountExtracted: number;
  frames: Array<{ index: number; fileName: string; relativePath: string }>;
  frameAnalyses: Array<{ frame: string; description: string }>;
  visionAvailable: boolean;
  note: string;
}

export async function inspectAndExtractVideo(options: {
  videoPath: string;
  videoId: string;
  maxFrames?: number;
  question?: string;
}): Promise<VideoMetadata> {
  const outDir = path.join(PATHS.uploadsDir, `frames_${options.videoId}`);
  fs.mkdirSync(outDir, { recursive: true });

  // Probe metadata via ffprobe if available
  let durationSeconds: number | null = null;
  let width: number | null = null;
  let height: number | null = null;
  let codec: string | null = null;
  let hasAudio = false;

  try {
    const { stdout } = await execFileAsync(
      'ffprobe',
      ['-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', options.videoPath],
      { timeout: 15000 }
    );
    const parsed = JSON.parse(stdout) as {
      format?: { duration?: string };
      streams?: Array<{ codec_type?: string; codec_name?: string; width?: number; height?: number }>;
    };
    if (parsed.format?.duration) {
      durationSeconds = Math.round(Number(parsed.format.duration) * 100) / 100;
    }
    for (const s of parsed.streams || []) {
      if (s.codec_type === 'video' && !codec) {
        codec = s.codec_name || null;
        width = s.width || null;
        height = s.height || null;
      }
      if (s.codec_type === 'audio') {
        hasAudio = true;
      }
    }
  } catch {
    // ffprobe optional fallback
  }

  const maxFrames = Math.min(8, Math.max(1, options.maxFrames || 4));
  const framePattern = path.join(outDir, 'frame_%02d.png');

  await execFileAsync(
    'ffmpeg',
    ['-y', '-i', options.videoPath, '-vf', 'fps=1', '-frames:v', String(maxFrames), framePattern],
    { timeout: 30000 }
  );

  const extractedFiles = fs
    .readdirSync(outDir)
    .filter((f) => f.endsWith('.png'))
    .sort();

  const frames = extractedFiles.map((fileName, index) => ({
    index: index + 1,
    fileName,
    relativePath: `frames_${options.videoId}/${fileName}`,
  }));

  const frameAnalyses: Array<{ frame: string; description: string }> = [];
  let visionAvailable = true;

  for (const frame of frames) {
    try {
      const res = await analyzeImageLocally({
        imagePath: path.join(outDir, frame.fileName),
        prompt: options.question || 'Describe this video frame briefly.',
      });
      frameAnalyses.push({ frame: frame.fileName, description: res.analysis });
    } catch {
      visionAvailable = false;
      break;
    }
  }

  return {
    durationSeconds,
    width,
    height,
    codec,
    hasAudio,
    frameCountExtracted: frames.length,
    frames,
    frameAnalyses,
    visionAvailable,
    note: visionAvailable
      ? 'Metadata, frames, and local vision frame analysis completed.'
      : 'Metadata and PNG frames extracted via local ffmpeg; frame description requires a local vision-language model.',
  };
}

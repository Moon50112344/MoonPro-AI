import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { PATHS } from '../../backend/config/env.ts';
import { getDb } from '../../backend/database/db.ts';
import { detectHardware } from '../../backend/services/hardwareService.ts';

const execFileAsync = promisify(execFile);

function findPiperVoiceModel(): string | null {
  if (!fs.existsSync(PATHS.modelsDir)) return null;
  for (const entry of fs.readdirSync(PATHS.modelsDir, { withFileTypes: true })) {
    if (entry.isFile() && entry.name.toLowerCase().endsWith('.onnx')) {
      return path.join(PATHS.modelsDir, entry.name);
    }
  }
  return null;
}

export async function synthesizeSpeechLocally(
  text: string,
  voice?: string,
  userId?: string
): Promise<{ assetId: string; downloadUrl: string; sizeBytes: number; voiceModel: string }> {
  const cleanText = String(text || '').trim();
  if (!cleanText) {
    throw new Error('Text to synthesize cannot be empty.');
  }

  const hw = await detectHardware();
  if (!hw.binaries.piper) {
    throw new Error(
      'SPEECH_SYNTHESIS_UNAVAILABLE: Local Piper TTS engine is not installed on this host.'
    );
  }

  const voiceModel =
    voice && /^[a-z0-9_.-]+\.onnx$/i.test(voice) && fs.existsSync(path.join(PATHS.modelsDir, voice))
      ? path.join(PATHS.modelsDir, voice)
      : findPiperVoiceModel();

  if (!voiceModel) {
    throw new Error('Piper ONNX voice model (.onnx) is not configured in ai/models/.');
  }

  fs.mkdirSync(PATHS.generatedAudioDir, { recursive: true });
  const assetId = crypto.randomUUID();
  const fileName = `speech-${assetId.slice(0, 8)}.wav`;
  const outputPath = path.join(PATHS.generatedAudioDir, `${assetId}_${fileName}`);

  await new Promise<void>((resolve, reject) => {
    const child = execFile(
      'piper',
      ['--model', voiceModel, '--output_file', outputPath],
      { timeout: 45_000 },
      (err) => {
        if (err) reject(err);
        else resolve();
      }
    );
    child.stdin?.write(cleanText.slice(0, 4000));
    child.stdin?.end();
  });

  if (!fs.existsSync(outputPath)) {
    throw new Error('Piper did not produce a WAV audio file.');
  }
  const stat = fs.statSync(outputPath);

  if (userId) {
    const db = getDb();
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
    db.prepare(`
      INSERT INTO generated_assets (id, user_id, asset_type, file_name, format, storage_path, mime_type, size_bytes, expires_at)
      VALUES (?, ?, 'audio', ?, 'wav', ?, 'audio/wav', ?, ?)
    `).run(assetId, userId, fileName, outputPath, stat.size, expiresAt);
  }

  return {
    assetId,
    downloadUrl: `/api/files/generated/${assetId}/download`,
    sizeBytes: stat.size,
    voiceModel: path.basename(voiceModel),
  };
}

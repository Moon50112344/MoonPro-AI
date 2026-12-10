import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { PATHS } from '../../backend/config/env.ts';
import { detectHardware } from '../../backend/services/hardwareService.ts';

const execFileAsync = promisify(execFile);

function findWhisperModelFile(): string | null {
  if (!fs.existsSync(PATHS.modelsDir)) return null;
  for (const entry of fs.readdirSync(PATHS.modelsDir, { withFileTypes: true })) {
    if (entry.isFile() && /ggml-.*\.(bin|gguf)$/i.test(entry.name)) {
      return path.join(PATHS.modelsDir, entry.name);
    }
  }
  return null;
}

export async function transcribeAudioLocally(
  audioPath: string,
  language = 'en'
): Promise<{ transcript: string; modelPath: string }> {
  if (!audioPath || !fs.existsSync(audioPath)) {
    throw new Error('Audio file does not exist on disk.');
  }

  const hw = await detectHardware();
  if (!hw.binaries.whisper) {
    throw new Error(
      'SPEECH_RECOGNITION_UNAVAILABLE: Local Whisper binary (whisper.cpp) is not installed on this host.'
    );
  }

  const safeLang = /^[a-z]{2,5}$/i.test(language) ? language : 'en';

  // Prefer whisper-cli with local ggml model when installed
  const modelPath = findWhisperModelFile();
  try {
    await execFileAsync('which', ['whisper-cli'], { timeout: 2000 });
    if (!modelPath) {
      throw new Error('Whisper GGML model file (ggml-*.bin) not configured in ai/models/.');
    }
    const { stdout } = await execFileAsync(
      'whisper-cli',
      ['-m', modelPath, '-f', audioPath, '-l', safeLang, '--no-timestamps'],
      { timeout: 60_000, maxBuffer: 2 * 1024 * 1024 }
    );
    return { transcript: stdout.trim(), modelPath };
  } catch (err) {
    if (err instanceof Error && err.message.includes('Whisper GGML')) throw err;
  }

  // Fallback to official Python whisper CLI if installed
  const { stdout } = await execFileAsync(
    'whisper',
    [audioPath, '--language', safeLang, '--output_format', 'txt'],
    { timeout: 60_000, maxBuffer: 2 * 1024 * 1024 }
  );
  return { transcript: stdout.trim(), modelPath: 'whisper-cli' };
}

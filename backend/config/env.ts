import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const ROOT_DIR = process.cwd();
const EPHEMERAL_SESSION_SECRET = crypto.randomBytes(32).toString('hex');

export const MAX_API_KEYS_PER_PROFILE = 20;

export const PATHS = {
  root: ROOT_DIR,
  aiDir: path.join(ROOT_DIR, 'ai'),
  promptFile: path.join(ROOT_DIR, 'ai', 'prompt.txt'),
  prompt101File: path.join(ROOT_DIR, 'ai', 'prompt-1.0.1.txt'),
  modelConfigFile: path.join(ROOT_DIR, 'ai', 'model-config.json'),
  modelsDir: path.join(ROOT_DIR, 'ai', 'models'),
  dataDir: path.join(ROOT_DIR, 'data'),
  dbFile: path.resolve(process.env.MOONPRO_DB_PATH || path.join(ROOT_DIR, 'data', 'moonpro.db')),
  logsDir: path.join(ROOT_DIR, 'logs'),
  logFile: path.join(ROOT_DIR, 'logs', 'moonpro.log'),
  storageDir: path.join(ROOT_DIR, 'storage'),
  uploadsDir: path.join(ROOT_DIR, 'storage', 'uploads'),
  generatedDir: path.join(ROOT_DIR, 'storage', 'generated'),
  generatedImagesDir: path.join(ROOT_DIR, 'storage', 'generated', 'images'),
  generatedVideosDir: path.join(ROOT_DIR, 'storage', 'generated', 'videos'),
  generatedAudioDir: path.join(ROOT_DIR, 'storage', 'generated', 'audio'),
  generatedFilesDir: path.join(ROOT_DIR, 'storage', 'generated', 'files'),
  temporaryDir: path.join(ROOT_DIR, 'storage', 'temporary'),
  backupsDir: path.join(ROOT_DIR, 'storage', 'backups'),
};

export function ensureRuntimeDirectories(): void {
  const dirs = [
    PATHS.aiDir,
    PATHS.modelsDir,
    PATHS.dataDir,
    PATHS.logsDir,
    PATHS.storageDir,
    PATHS.uploadsDir,
    PATHS.generatedDir,
    PATHS.generatedImagesDir,
    PATHS.generatedVideosDir,
    PATHS.generatedAudioDir,
    PATHS.generatedFilesDir,
    PATHS.temporaryDir,
    PATHS.backupsDir,
  ];
  for (const dir of dirs) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

export function isPrivateOrLocalInferenceUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return (
      host === '127.0.0.1' ||
      host === 'localhost' ||
      host === '::1' ||
      host.startsWith('10.') ||
      host.startsWith('192.168.') ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(host) ||
      host.endsWith('.internal') ||
      host.endsWith('.local')
    );
  } catch {
    return false;
  }
}

export function getConfig() {
  const port = Number(process.env.PORT || 3000);
  const llamacppUrl = process.env.MOONPRO_LLAMACPP_URL || 'http://127.0.0.1:8080';
  const ollamaUrl = process.env.MOONPRO_OLLAMA_URL || 'http://127.0.0.1:11434';

  return {
    port: Number.isFinite(port) && port > 0 ? port : 3000,
    nodeEnv: process.env.NODE_ENV || 'development',
    sessionSecret: process.env.MOONPRO_SESSION_SECRET || EPHEMERAL_SESSION_SECRET,
    sessionTtlMs: 7 * 24 * 60 * 60 * 1000,
    maxUploadBytes: 50 * 1024 * 1024, // 50 MB
    llamacppUrl: isPrivateOrLocalInferenceUrl(llamacppUrl) ? llamacppUrl : 'http://127.0.0.1:8080',
    ollamaUrl: isPrivateOrLocalInferenceUrl(ollamaUrl) ? ollamaUrl : 'http://127.0.0.1:11434',
  };
}

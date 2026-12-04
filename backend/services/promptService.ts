import crypto from 'node:crypto';
import fs from 'node:fs';
import { PATHS } from '../config/env.ts';
import { writeLog } from './logger.ts';

export interface PromptState {
  content: string;
  versionHash: string;
  loadedAt: string;
  reloadCount: number;
  byteLength: number;
  lineCount: number;
}

let cachedPrompt: PromptState | null = null;

export function loadSystemPrompt(customPath?: string): PromptState {
  const targetPath = customPath || PATHS.promptFile;
  if (!fs.existsSync(targetPath)) {
    const err = new Error(`Official system prompt file is missing at ${targetPath}`);
    writeLog('ERROR', 'System prompt missing on load', { path: targetPath });
    throw err;
  }

  const raw = fs.readFileSync(targetPath, 'utf8');
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length < 40) {
    const err = new Error('Official system prompt file ai/prompt.txt is empty or invalid.');
    writeLog('ERROR', 'System prompt empty or invalid', { path: targetPath, length: trimmed.length });
    throw err;
  }

  const versionHash = crypto.createHash('sha256').update(raw).digest('hex').slice(0, 12);
  const reloadCount = cachedPrompt ? cachedPrompt.reloadCount + 1 : 1;

  cachedPrompt = {
    content: raw,
    versionHash,
    loadedAt: new Date().toISOString(),
    reloadCount,
    byteLength: Buffer.byteLength(raw, 'utf8'),
    lineCount: raw.split('\n').length,
  };

  writeLog('INFO', 'Loaded MoonPro system prompt', {
    versionHash: cachedPrompt.versionHash,
    reloadCount,
  });

  return cachedPrompt;
}

export function getSystemPrompt(customPath?: string): PromptState {
  if (customPath) {
    return loadVersionedPrompt(customPath);
  }
  if (!cachedPrompt) {
    return loadSystemPrompt();
  }
  return cachedPrompt;
}

const versionPromptCache = new Map<string, PromptState>();

export function loadVersionedPrompt(promptPath: string): PromptState {
  const existing = versionPromptCache.get(promptPath);
  if (existing && fs.existsSync(promptPath)) {
    return existing;
  }
  if (!fs.existsSync(promptPath)) {
    throw new Error(`Version system prompt file is missing at ${promptPath}`);
  }
  const raw = fs.readFileSync(promptPath, 'utf8');
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length < 40) {
    throw new Error(`Version system prompt file is empty or invalid at ${promptPath}`);
  }
  const state: PromptState = {
    content: raw,
    versionHash: crypto.createHash('sha256').update(raw).digest('hex').slice(0, 12),
    loadedAt: new Date().toISOString(),
    reloadCount: (existing?.reloadCount || 0) + 1,
    byteLength: Buffer.byteLength(raw, 'utf8'),
    lineCount: raw.split('\n').length,
  };
  versionPromptCache.set(promptPath, state);
  return state;
}

export function getSystemPromptForAiVersion(aiVersionId: string): PromptState {
  if (aiVersionId === 'moonpro-1.0.1') {
    const v101Path = `${PATHS.aiDir}/prompt-1.0.1.txt`;
    if (fs.existsSync(v101Path)) {
      return loadVersionedPrompt(v101Path);
    }
  }
  return getSystemPrompt();
}

export function updateSystemPrompt(newContent: string, adminUserId: string, customPath?: string): PromptState {
  const trimmed = (newContent || '').trim();
  if (trimmed.length < 40) {
    throw new Error('System prompt must be at least 40 characters.');
  }
  if (Buffer.byteLength(newContent, 'utf8') > 64 * 1024) {
    throw new Error('System prompt exceeds 64 KB safety limit.');
  }
  const targetPath = customPath || PATHS.promptFile;
  fs.writeFileSync(targetPath, newContent, 'utf8');
  writeLog('AUDIT', 'System prompt updated by administrator', { adminUserId });
  return loadSystemPrompt(targetPath);
}

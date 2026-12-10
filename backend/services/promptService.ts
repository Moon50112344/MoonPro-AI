import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { PATHS } from '../config/env.ts';
import { writeLog } from './logger.ts';

export type EditableAiVersionId = 'moonpro-1.0.0' | 'moonpro-1.0.1';

export interface PromptState {
  content: string;
  versionHash: string;
  loadedAt: string;
  reloadCount: number;
  byteLength: number;
  lineCount: number;
}

export interface EditablePromptInfo extends PromptState {
  aiVersion: EditableAiVersionId;
  displayName: string;
  filePath: string;
  relativePath: string;
  updatedAt: string | null;
}

interface CachedPromptEntry {
  state: PromptState;
  mtimeMs: number;
  ctimeMs: number;
  ino: number;
}

let cachedPrompt: CachedPromptEntry | null = null;
const versionPromptCache = new Map<string, CachedPromptEntry>();

function readPromptFileState(targetPath: string, previousReloadCount = 0): CachedPromptEntry {
  if (!fs.existsSync(targetPath)) {
    const err = new Error(`System prompt file is missing at ${targetPath}`);
    writeLog('ERROR', 'System prompt missing on load', { path: targetPath });
    throw err;
  }

  const stat = fs.statSync(targetPath);
  const raw = fs.readFileSync(targetPath, 'utf8');
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length < 40) {
    const err = new Error(`System prompt file at ${targetPath} is empty or invalid.`);
    writeLog('ERROR', 'System prompt empty or invalid', { path: targetPath, length: trimmed.length });
    throw err;
  }

  const versionHash = crypto.createHash('sha256').update(raw).digest('hex').slice(0, 12);
  const state: PromptState = {
    content: raw,
    versionHash,
    loadedAt: new Date().toISOString(),
    reloadCount: previousReloadCount + 1,
    byteLength: Buffer.byteLength(raw, 'utf8'),
    lineCount: raw.split('\n').length,
  };

  return {
    state,
    mtimeMs: stat.mtimeMs,
    ctimeMs: stat.ctimeMs,
    ino: stat.ino,
  };
}

function isCacheFresh(targetPath: string, entry: CachedPromptEntry | null | undefined): boolean {
  if (!entry || !fs.existsSync(targetPath)) return false;
  try {
    const stat = fs.statSync(targetPath);
    return (
      stat.mtimeMs === entry.mtimeMs &&
      stat.ctimeMs === entry.ctimeMs &&
      stat.size === entry.state.byteLength &&
      stat.ino === entry.ino
    );
  } catch {
    return false;
  }
}

export function loadSystemPrompt(customPath?: string): PromptState {
  const targetPath = customPath || PATHS.promptFile;
  const entry = readPromptFileState(targetPath, cachedPrompt?.state.reloadCount || 0);
  cachedPrompt = entry;
  if (customPath) {
    versionPromptCache.set(targetPath, entry);
  }

  writeLog('INFO', 'Loaded MoonPro system prompt', {
    path: path.basename(targetPath),
    versionHash: entry.state.versionHash,
    reloadCount: entry.state.reloadCount,
  });

  return entry.state;
}

export function getSystemPrompt(customPath?: string): PromptState {
  if (customPath) {
    return loadVersionedPrompt(customPath);
  }
  if (!isCacheFresh(PATHS.promptFile, cachedPrompt)) {
    return loadSystemPrompt();
  }
  return cachedPrompt!.state;
}

export function loadVersionedPrompt(promptPath: string, forceReload = false): PromptState {
  const existing = versionPromptCache.get(promptPath);
  if (!forceReload && isCacheFresh(promptPath, existing)) {
    return existing!.state;
  }
  const entry = readPromptFileState(promptPath, existing?.state.reloadCount || 0);
  versionPromptCache.set(promptPath, entry);
  if (path.resolve(promptPath) === path.resolve(PATHS.promptFile)) {
    cachedPrompt = entry;
  }
  return entry.state;
}

export function resolveEditablePromptTarget(aiVersionId?: string | null): {
  aiVersion: EditableAiVersionId;
  displayName: string;
  filePath: string;
  relativePath: string;
} {
  const normalized = (aiVersionId || 'moonpro-1.0.0').trim().toLowerCase();
  if (normalized === 'moonpro-1.0.0' || normalized === '1.0.0') {
    return {
      aiVersion: 'moonpro-1.0.0',
      displayName: 'MoonPro 1.0.0',
      filePath: PATHS.promptFile,
      relativePath: 'ai/prompt.txt',
    };
  }
  if (normalized === 'moonpro-1.0.1' || normalized === '1.0.1') {
    return {
      aiVersion: 'moonpro-1.0.1',
      displayName: 'MoonPro 1.0.1',
      filePath: PATHS.prompt101File,
      relativePath: 'ai/prompt-1.0.1.txt',
    };
  }
  throw new Error(
    `Prompt editing is only supported for active MoonPro versions (moonpro-1.0.0 and moonpro-1.0.1), received "${aiVersionId}".`
  );
}

export function getSystemPromptForAiVersion(aiVersionId: string): PromptState {
  if (aiVersionId === 'moonpro-1.0.1') {
    if (fs.existsSync(PATHS.prompt101File)) {
      return loadVersionedPrompt(PATHS.prompt101File);
    }
  }
  return getSystemPrompt();
}

export function getPromptInfoForAiVersion(aiVersionId?: string | null, forceReload = false): EditablePromptInfo {
  const target = resolveEditablePromptTarget(aiVersionId);
  const state = loadVersionedPrompt(target.filePath, forceReload);
  let updatedAt: string | null = null;
  try {
    updatedAt = fs.statSync(target.filePath).mtime.toISOString();
  } catch {
    updatedAt = null;
  }
  return {
    ...state,
    aiVersion: target.aiVersion,
    displayName: target.displayName,
    filePath: target.filePath,
    relativePath: target.relativePath,
    updatedAt,
  };
}

export function getAllEditablePrompts(): Record<EditableAiVersionId, EditablePromptInfo> {
  return {
    'moonpro-1.0.0': getPromptInfoForAiVersion('moonpro-1.0.0'),
    'moonpro-1.0.1': getPromptInfoForAiVersion('moonpro-1.0.1'),
  };
}

function validateAndWritePromptFile(targetPath: string, newContent: string): void {
  if (typeof newContent !== 'string') {
    throw new Error('System prompt content must be a text string.');
  }
  const normalized = newContent.replace(/\r\n/g, '\n');
  const trimmed = normalized.trim();
  if (trimmed.length < 40) {
    throw new Error('System prompt must be at least 40 characters.');
  }
  if (Buffer.byteLength(normalized, 'utf8') > 64 * 1024) {
    throw new Error('System prompt exceeds 64 KB safety limit.');
  }

  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, normalized, { encoding: 'utf8', mode: 0o644 });
  fs.chmodSync(tmpPath, 0o644);
  fs.renameSync(tmpPath, targetPath);
}

export function updateSystemPrompt(newContent: string, adminUserId: string, customPath?: string): PromptState {
  const targetPath = customPath || PATHS.promptFile;
  validateAndWritePromptFile(targetPath, newContent);
  writeLog('AUDIT', 'System prompt updated by administrator', {
    adminUserId,
    path: path.basename(targetPath),
  });
  return loadVersionedPrompt(targetPath, true);
}

export function updateSystemPromptForAiVersion(
  aiVersionId: string | null | undefined,
  newContent: string,
  adminUserId: string
): EditablePromptInfo {
  const target = resolveEditablePromptTarget(aiVersionId);
  validateAndWritePromptFile(target.filePath, newContent);
  writeLog('AUDIT', 'Versioned system prompt updated by administrator', {
    adminUserId,
    aiVersion: target.aiVersion,
    path: target.relativePath,
  });
  return getPromptInfoForAiVersion(target.aiVersion, true);
}

export function reloadSystemPromptForAiVersion(aiVersionId?: string | null): EditablePromptInfo {
  const target = resolveEditablePromptTarget(aiVersionId);
  return getPromptInfoForAiVersion(target.aiVersion, true);
}

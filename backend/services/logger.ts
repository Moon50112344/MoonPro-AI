import fs from 'node:fs';
import path from 'node:path';
import { PATHS } from '../config/env.ts';

type LogLevel = 'INFO' | 'WARN' | 'ERROR' | 'AUDIT';

function redactSecrets(value: string): string {
  return value
    .replace(/(mp_live_[a-zA-Z0-9_-]+)/g, '[REDACTED_API_KEY]')
    .replace(/(Bearer\s+)[a-zA-Z0-9._-]+/gi, '$1[REDACTED_TOKEN]')
    .replace(/("password"\s*:\s*")[^"]*(")/gi, '$1[REDACTED]$2')
    .replace(/("passwordHash"\s*:\s*")[^"]*(")/gi, '$1[REDACTED]$2');
}

export function writeLog(level: LogLevel, message: string, meta?: Record<string, unknown>): void {
  try {
    fs.mkdirSync(path.dirname(PATHS.logFile), { recursive: true });
    const entry = {
      timestamp: new Date().toISOString(),
      level,
      message: redactSecrets(message),
      ...(meta ? { meta: JSON.parse(redactSecrets(JSON.stringify(meta))) } : {}),
    };
    fs.appendFileSync(PATHS.logFile, JSON.stringify(entry) + '\n', 'utf8');
  } catch {
    // Avoid crashing app if log write fails
  }
}

export function readRecentLogs(limit = 100): Array<Record<string, unknown>> {
  try {
    if (!fs.existsSync(PATHS.logFile)) return [];
    const lines = fs.readFileSync(PATHS.logFile, 'utf8').trim().split('\n').filter(Boolean);
    return lines
      .slice(-Math.min(limit, 500))
      .reverse()
      .map((line) => {
        try {
          return JSON.parse(line) as Record<string, unknown>;
        } catch {
          return { raw: line };
        }
      });
  } catch {
    return [];
  }
}

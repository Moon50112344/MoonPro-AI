import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { PATHS, ensureRuntimeDirectories } from '../config/env.ts';
import { getDb } from '../database/db.ts';
import { writeLog } from './logger.ts';

export interface BackupRecord {
  fileName: string;
  sizeBytes: number;
  createdAt: string;
  verified: boolean;
}

let backupIntervalHandle: ReturnType<typeof setInterval> | null = null;

function formatTimestampForFilename(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return [
    date.getUTCFullYear(),
    pad(date.getUTCMonth() + 1),
    pad(date.getUTCDate()),
    '-',
    pad(date.getUTCHours()),
    pad(date.getUTCMinutes()),
    pad(date.getUTCSeconds()),
  ].join('');
}

/**
 * Creates a transactionally consistent hot backup using SQLite's native backup API
 * into storage/backups/, then verifies the backup with PRAGMA quick_check.
 */
export async function createDatabaseBackup(options?: { maxRetained?: number; targetDir?: string }): Promise<BackupRecord> {
  ensureRuntimeDirectories();
  const backupDir = options?.targetDir ? path.resolve(options.targetDir) : PATHS.backupsDir;
  fs.mkdirSync(backupDir, { recursive: true });

  const db = getDb();
  const fileName = `moonpro-backup-${formatTimestampForFilename(new Date())}.db`;
  const destPath = path.join(backupDir, fileName);

  await db.backup(destPath);

  let verified = false;
  let verifyDb: Database.Database | null = null;
  try {
    verifyDb = new Database(destPath, { readonly: true });
    const row = verifyDb.prepare('PRAGMA quick_check').get() as { quick_check?: string } | undefined;
    verified = row?.quick_check === 'ok';
  } finally {
    verifyDb?.close();
    for (const suffix of ['-wal', '-shm']) {
      try {
        fs.rmSync(`${destPath}${suffix}`, { force: true });
      } catch {
        // ignore sidecar cleanup errors
      }
    }
  }

  if (!verified) {
    fs.rmSync(destPath, { force: true });
    throw new Error('SQLite backup verification failed (PRAGMA quick_check != ok).');
  }

  const stat = fs.statSync(destPath);

  // Prune older backups beyond retention limit
  const maxRetained = Math.max(1, options?.maxRetained ?? 10);
  const files = fs
    .readdirSync(backupDir)
    .filter((f) => f.startsWith('moonpro-backup-') && f.endsWith('.db'))
    .sort()
    .reverse();

  for (const stale of files.slice(maxRetained)) {
    for (const suffix of ['', '-wal', '-shm']) {
      try {
        fs.rmSync(path.join(backupDir, `${stale}${suffix}`), { force: true });
      } catch {
        // ignore
      }
    }
  }

  writeLog('INFO', 'Created verified SQLite database backup', { fileName, sizeBytes: stat.size });
  return {
    fileName,
    sizeBytes: stat.size,
    createdAt: stat.mtime.toISOString(),
    verified,
  };
}

export function listDatabaseBackups(targetDir?: string): BackupRecord[] {
  const backupDir = targetDir ? path.resolve(targetDir) : PATHS.backupsDir;
  if (!fs.existsSync(backupDir)) return [];

  return fs
    .readdirSync(backupDir)
    .filter((f) => f.startsWith('moonpro-backup-') && f.endsWith('.db'))
    .sort()
    .reverse()
    .map((fileName) => {
      const st = fs.statSync(path.join(backupDir, fileName));
      return {
        fileName,
        sizeBytes: st.size,
        createdAt: st.mtime.toISOString(),
        verified: true,
      };
    });
}

export function startScheduledBackups(intervalMs = 6 * 60 * 60 * 1000): void {
  if (backupIntervalHandle) return;
  backupIntervalHandle = setInterval(() => {
    void createDatabaseBackup().catch((err) => {
      writeLog('WARN', 'Scheduled database backup failed', {
        error: err instanceof Error ? err.message : String(err),
      });
    });
  }, intervalMs);
  backupIntervalHandle.unref();
}

export function stopScheduledBackups(): void {
  if (backupIntervalHandle) {
    clearInterval(backupIntervalHandle);
    backupIntervalHandle = null;
  }
}

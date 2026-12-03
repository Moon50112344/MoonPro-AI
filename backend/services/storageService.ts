import fs from 'node:fs';
import path from 'node:path';
import { PATHS, ensureRuntimeDirectories } from '../config/env.ts';
import { writeLog } from './logger.ts';

export interface DirectoryUsage {
  label: string;
  relativePath: string;
  fileCount: number;
  totalBytes: number;
}

export interface StorageTelemetry {
  totalBytes: number;
  totalFiles: number;
  buckets: DirectoryUsage[];
  databaseBytes: number;
  lastCheckedAt: string;
}

function scanDirectoryStats(dirPath: string): { fileCount: number; totalBytes: number } {
  if (!fs.existsSync(dirPath)) return { fileCount: 0, totalBytes: 0 };
  let fileCount = 0;
  let totalBytes = 0;
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dirPath, entry.name);
    try {
      if (entry.isDirectory()) {
        const sub = scanDirectoryStats(full);
        fileCount += sub.fileCount;
        totalBytes += sub.totalBytes;
      } else if (entry.isFile()) {
        const st = fs.statSync(full);
        fileCount += 1;
        totalBytes += st.size;
      }
    } catch {
      // ignore inaccessible entry
    }
  }
  return { fileCount, totalBytes };
}

export function getStorageTelemetry(): StorageTelemetry {
  ensureRuntimeDirectories();
  const defs: Array<{ label: string; dir: string }> = [
    { label: 'Uploads', dir: PATHS.uploadsDir },
    { label: 'Generated Files', dir: PATHS.generatedFilesDir },
    { label: 'Generated Images', dir: PATHS.generatedImagesDir },
    { label: 'Generated Videos', dir: PATHS.generatedVideosDir },
    { label: 'Generated Audio', dir: PATHS.generatedAudioDir },
    { label: 'Temporary Files', dir: PATHS.temporaryDir },
    { label: 'Database Backups', dir: PATHS.backupsDir },
  ];

  const buckets: DirectoryUsage[] = defs.map((d) => {
    const stats = scanDirectoryStats(d.dir);
    return {
      label: d.label,
      relativePath: path.relative(PATHS.root, d.dir),
      fileCount: stats.fileCount,
      totalBytes: stats.totalBytes,
    };
  });

  let databaseBytes = 0;
  for (const suffix of ['', '-wal', '-shm']) {
    const p = `${PATHS.dbFile}${suffix}`;
    if (fs.existsSync(p)) {
      try {
        databaseBytes += fs.statSync(p).size;
      } catch {
        // ignore
      }
    }
  }

  return {
    totalBytes: buckets.reduce((acc, b) => acc + b.totalBytes, 0) + databaseBytes,
    totalFiles: buckets.reduce((acc, b) => acc + b.fileCount, 0),
    buckets,
    databaseBytes,
    lastCheckedAt: new Date().toISOString(),
  };
}

/**
 * Cleans only stale files inside storage/temporary/.
 * Permanent uploads, generated assets, and database backups are never deleted on restart.
 */
export function cleanupExpiredTemporaryFiles(maxAgeMs = 24 * 60 * 60 * 1000): number {
  ensureRuntimeDirectories();
  if (!fs.existsSync(PATHS.temporaryDir)) return 0;

  const cutoff = Date.now() - maxAgeMs;
  let removed = 0;

  for (const entry of fs.readdirSync(PATHS.temporaryDir, { withFileTypes: true })) {
    const full = path.join(PATHS.temporaryDir, entry.name);
    try {
      const st = fs.statSync(full);
      if (st.mtimeMs < cutoff) {
        fs.rmSync(full, { recursive: true, force: true });
        removed += 1;
      }
    } catch {
      // ignore transient entry error
    }
  }

  if (removed > 0) {
    writeLog('INFO', 'Cleaned expired temporary storage artifacts', { removed });
  }
  return removed;
}

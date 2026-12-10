import crypto from 'node:crypto';
import { getDb } from '../database/db.ts';
import { writeLog } from './logger.ts';

export interface JobRecord {
  id: string;
  userId: string;
  jobType: string;
  status: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';
  progress: number;
  input: Record<string, unknown>;
  result: Record<string, unknown> | null;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
}

const activeAbortControllers = new Map<string, AbortController>();

export function createJob(userId: string, jobType: string, input: Record<string, unknown>): JobRecord {
  const db = getDb();
  const id = crypto.randomUUID();
  db.prepare(`
    INSERT INTO jobs (id, user_id, job_type, status, progress, input_json)
    VALUES (?, ?, ?, 'queued', 0, ?)
  `).run(id, userId, jobType, JSON.stringify(input));

  return getJob(id, userId)!;
}

export function getJob(jobId: string, userId?: string): JobRecord | null {
  const db = getDb();
  const row = userId
    ? (db.prepare('SELECT * FROM jobs WHERE id = ? AND user_id = ?').get(jobId, userId) as Record<string, unknown> | undefined)
    : (db.prepare('SELECT * FROM jobs WHERE id = ?').get(jobId) as Record<string, unknown> | undefined);
  if (!row) return null;

  return {
    id: String(row.id),
    userId: String(row.user_id),
    jobType: String(row.job_type),
    status: row.status as JobRecord['status'],
    progress: Number(row.progress || 0),
    input: JSON.parse(String(row.input_json || '{}')) as Record<string, unknown>,
    result: row.result_json ? (JSON.parse(String(row.result_json)) as Record<string, unknown>) : null,
    errorMessage: row.error_message ? String(row.error_message) : null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export function listUserJobs(userId: string, limit = 30): JobRecord[] {
  const db = getDb();
  const rows = db
    .prepare('SELECT * FROM jobs WHERE user_id = ? ORDER BY created_at DESC LIMIT ?')
    .all(userId, limit) as Array<Record<string, unknown>>;
  return rows.map((row) => ({
    id: String(row.id),
    userId: String(row.user_id),
    jobType: String(row.job_type),
    status: row.status as JobRecord['status'],
    progress: Number(row.progress || 0),
    input: JSON.parse(String(row.input_json || '{}')) as Record<string, unknown>,
    result: row.result_json ? (JSON.parse(String(row.result_json)) as Record<string, unknown>) : null,
    errorMessage: row.error_message ? String(row.error_message) : null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  }));
}

export function updateJobProgress(jobId: string, progress: number, status: JobRecord['status'] = 'running'): void {
  const db = getDb();
  db.prepare("UPDATE jobs SET progress = ?, status = ?, updated_at = datetime('now') WHERE id = ?").run(
    Math.min(100, Math.max(0, Math.round(progress))),
    status,
    jobId
  );
}

export function completeJob(jobId: string, result: Record<string, unknown>): void {
  const db = getDb();
  activeAbortControllers.delete(jobId);
  db.prepare(
    "UPDATE jobs SET status = 'completed', progress = 100, result_json = ?, updated_at = datetime('now') WHERE id = ?"
  ).run(JSON.stringify(result), jobId);
}

export function failJob(jobId: string, errorMessage: string): void {
  const db = getDb();
  activeAbortControllers.delete(jobId);
  db.prepare(
    "UPDATE jobs SET status = 'failed', error_message = ?, updated_at = datetime('now') WHERE id = ?"
  ).run(errorMessage, jobId);
  writeLog('WARN', 'Background job failed', { jobId, errorMessage });
}

export function cancelJob(jobId: string, userId: string): boolean {
  const db = getDb();
  const job = getJob(jobId, userId);
  if (!job) return false;
  if (job.status === 'completed' || job.status === 'failed' || job.status === 'cancelled') {
    return false;
  }
  const ctrl = activeAbortControllers.get(jobId);
  if (ctrl) {
    ctrl.abort();
    activeAbortControllers.delete(jobId);
  }
  db.prepare("UPDATE jobs SET status = 'cancelled', updated_at = datetime('now') WHERE id = ?").run(jobId);
  return true;
}

export function enqueueBackgroundJob(
  userId: string,
  jobType: string,
  input: Record<string, unknown>,
  runner: (ctx: { jobId: string; signal: AbortSignal; setProgress: (p: number) => void }) => Promise<Record<string, unknown>>
): JobRecord {
  const job = createJob(userId, jobType, input);
  const controller = new AbortController();
  activeAbortControllers.set(job.id, controller);

  setImmediate(async () => {
    try {
      updateJobProgress(job.id, 5, 'running');
      const result = await runner({
        jobId: job.id,
        signal: controller.signal,
        setProgress: (p: number) => updateJobProgress(job.id, p, 'running'),
      });
      if (controller.signal.aborted) return;
      completeJob(job.id, result);
    } catch (err) {
      if (controller.signal.aborted) return;
      failJob(job.id, err instanceof Error ? err.message : 'Job execution failed');
    }
  });

  return job;
}

import crypto from 'node:crypto';
import { Router } from 'express';
import { InferenceUnavailableError, streamLocalChat } from '../../services/text-engine/index.ts';
import { getDb } from '../database/db.ts';
import { requireAuth } from '../middleware/authMiddleware.ts';
import { sanitizeFilename } from '../security/auth.ts';

const router = Router();
router.use(requireAuth);

router.get('/', (req, res) => {
  const db = getDb();
  const rows = db
    .prepare('SELECT * FROM workspace_files WHERE user_id = ? ORDER BY updated_at DESC')
    .all(req.authUser!.id) as Array<Record<string, unknown>>;

  res.json({
    files: rows.map((r) => ({
      id: String(r.id),
      name: String(r.name),
      language: String(r.language),
      mode: String(r.mode) as 'code' | 'document',
      content: String(r.content),
      versionHistory: JSON.parse(String(r.version_history_json || '[]')),
      projectId: r.project_id ? String(r.project_id) : null,
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    })),
  });
});

router.post('/', (req, res) => {
  const db = getDb();
  const { name, language = 'typescript', mode = 'code', content = '', projectId = null } = req.body || {};
  const cleanName = sanitizeFilename(String(name || 'untitled.ts'));
  const validMode = mode === 'document' ? 'document' : 'code';
  const id = crypto.randomUUID();

  db.prepare(`
    INSERT INTO workspace_files (id, user_id, project_id, name, language, mode, content, version_history_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, '[]')
  `).run(id, req.authUser!.id, projectId || null, cleanName, String(language).slice(0, 32), validMode, String(content));

  res.status(201).json({
    file: {
      id,
      name: cleanName,
      language: String(language),
      mode: validMode,
      content: String(content),
      versionHistory: [],
      projectId: projectId || null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
  });
});

router.patch('/:id', (req, res) => {
  const db = getDb();
  const existing = db
    .prepare('SELECT * FROM workspace_files WHERE id = ? AND user_id = ?')
    .get(req.params.id, req.authUser!.id) as Record<string, unknown> | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Workspace file not found.', code: 'NOT_FOUND' });
    return;
  }

  const name = req.body.name !== undefined ? sanitizeFilename(String(req.body.name)) : String(existing.name);
  const language = req.body.language !== undefined ? String(req.body.language).slice(0, 32) : String(existing.language);
  const content = req.body.content !== undefined ? String(req.body.content) : String(existing.content);

  let history = JSON.parse(String(existing.version_history_json || '[]')) as Array<{ savedAt: string; content: string }>;
  if (req.body.saveSnapshot && content !== existing.content) {
    history = [{ savedAt: new Date().toISOString(), content: String(existing.content) }, ...history].slice(0, 12);
  }

  db.prepare(`
    UPDATE workspace_files
    SET name = ?, language = ?, content = ?, version_history_json = ?, updated_at = datetime('now')
    WHERE id = ? AND user_id = ?
  `).run(name, language, content, JSON.stringify(history), existing.id, req.authUser!.id);

  res.json({ ok: true, versionHistory: history });
});

router.delete('/:id', (req, res) => {
  const db = getDb();
  const result = db.prepare('DELETE FROM workspace_files WHERE id = ? AND user_id = ?').run(req.params.id, req.authUser!.id);
  if (result.changes === 0) {
    res.status(404).json({ error: 'Workspace file not found.', code: 'NOT_FOUND' });
    return;
  }
  res.json({ ok: true });
});

// Proposes an AI edit/explanation/refactor without overwriting user content
router.post('/:id/assist', async (req, res) => {
  const db = getDb();
  const existing = db
    .prepare('SELECT * FROM workspace_files WHERE id = ? AND user_id = ?')
    .get(req.params.id, req.authUser!.id) as Record<string, unknown> | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Workspace file not found.', code: 'NOT_FOUND' });
    return;
  }

  const { action = 'explain', instruction = '', modelId } = req.body || {};
  const promptText = [
    `Workspace File: ${String(existing.name)} (${String(existing.language)})`,
    `Requested Action: ${String(action)}`,
    instruction ? `User Instruction: ${String(instruction)}` : '',
    'Current File Content:',
    '```',
    String(existing.content).slice(0, 12000),
    '```',
    action === 'edit' || action === 'refactor' || action === 'rewrite'
      ? 'Return the proposed updated file content clearly inside a fenced code block so the user can review and apply it.'
      : 'Provide a clear explanation or debugging suggestions without pretending the code was executed.',
  ]
    .filter(Boolean)
    .join('\n\n');

  try {
    let output = '';
    const result = await streamLocalChat({
      messages: [{ role: 'user', content: promptText }],
      modelId: modelId ? String(modelId) : null,
      onToken: (t) => {
        output += t;
      },
    });
    res.json({
      proposal: output || result.content,
      modelId: result.modelId,
      appliedAutomatically: false,
    });
  } catch (err) {
    const isUnavailable = err instanceof InferenceUnavailableError;
    res.status(503).json({
      error: err instanceof Error ? err.message : 'Local inference unavailable.',
      code: isUnavailable ? err.code : 'MODEL_UNAVAILABLE',
      remediation: isUnavailable ? err.remediation : 'Ensure a local model is active.',
    });
  }
});

export default router;

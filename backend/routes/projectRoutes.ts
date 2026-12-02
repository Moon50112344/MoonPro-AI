import crypto from 'node:crypto';
import { Router } from 'express';
import { getDb } from '../database/db.ts';
import { requireAuth } from '../middleware/authMiddleware.ts';

const router = Router();
router.use(requireAuth);

router.get('/', (req, res) => {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT p.*,
        (SELECT COUNT(*) FROM project_files pf WHERE pf.project_id = p.id) as file_count,
        (SELECT COUNT(*) FROM conversations c WHERE c.project_id = p.id) as conversation_count
       FROM projects p
       WHERE p.user_id = ?
       ORDER BY p.updated_at DESC`
    )
    .all(req.authUser!.id) as Array<Record<string, unknown>>;

  res.json({
    projects: rows.map((r) => ({
      id: String(r.id),
      name: String(r.name),
      description: String(r.description || ''),
      instructions: String(r.instructions || ''),
      fileCount: Number(r.file_count || 0),
      conversationCount: Number(r.conversation_count || 0),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    })),
  });
});

router.post('/', (req, res) => {
  const db = getDb();
  const { name, description, instructions } = req.body || {};
  const cleanName = String(name || '').trim().slice(0, 120);
  if (!cleanName) {
    res.status(400).json({ error: 'Project name is required.', code: 'VALIDATION_ERROR' });
    return;
  }

  const id = crypto.randomUUID();
  db.prepare(`
    INSERT INTO projects (id, user_id, name, description, instructions)
    VALUES (?, ?, ?, ?, ?)
  `).run(id, req.authUser!.id, cleanName, String(description || '').slice(0, 500), String(instructions || '').slice(0, 8000));

  res.status(201).json({
    project: {
      id,
      name: cleanName,
      description: String(description || ''),
      instructions: String(instructions || ''),
      fileCount: 0,
      conversationCount: 0,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
  });
});

router.get('/:id', (req, res) => {
  const db = getDb();
  const project = db
    .prepare('SELECT * FROM projects WHERE id = ? AND user_id = ?')
    .get(req.params.id, req.authUser!.id) as Record<string, unknown> | undefined;
  if (!project) {
    res.status(404).json({ error: 'Project not found.', code: 'NOT_FOUND' });
    return;
  }

  const files = db
    .prepare(
      `SELECT uf.id, uf.original_name, uf.mime_type, uf.size_bytes, uf.created_at,
              substr(COALESCE(uf.extracted_text, ''), 1, 240) as preview
       FROM project_files pf
       JOIN uploaded_files uf ON uf.id = pf.file_id
       WHERE pf.project_id = ? AND uf.user_id = ?
       ORDER BY pf.added_at DESC`
    )
    .all(project.id, req.authUser!.id);

  const conversations = db
    .prepare('SELECT id, title, updated_at FROM conversations WHERE project_id = ? AND user_id = ? ORDER BY updated_at DESC')
    .all(project.id, req.authUser!.id);

  res.json({
    project: {
      id: String(project.id),
      name: String(project.name),
      description: String(project.description || ''),
      instructions: String(project.instructions || ''),
      createdAt: String(project.created_at),
      updatedAt: String(project.updated_at),
    },
    files,
    conversations,
  });
});

router.patch('/:id', (req, res) => {
  const db = getDb();
  const existing = db
    .prepare('SELECT * FROM projects WHERE id = ? AND user_id = ?')
    .get(req.params.id, req.authUser!.id) as Record<string, unknown> | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Project not found.', code: 'NOT_FOUND' });
    return;
  }

  const name = req.body.name !== undefined ? String(req.body.name).trim().slice(0, 120) : String(existing.name);
  const description = req.body.description !== undefined ? String(req.body.description).slice(0, 500) : String(existing.description);
  const instructions = req.body.instructions !== undefined ? String(req.body.instructions).slice(0, 8000) : String(existing.instructions);

  db.prepare("UPDATE projects SET name = ?, description = ?, instructions = ?, updated_at = datetime('now') WHERE id = ? AND user_id = ?").run(
    name || String(existing.name),
    description,
    instructions,
    existing.id,
    req.authUser!.id
  );

  res.json({ ok: true });
});

router.post('/:id/files', (req, res) => {
  const db = getDb();
  const { fileId } = req.body || {};
  const project = db.prepare('SELECT id FROM projects WHERE id = ? AND user_id = ?').get(req.params.id, req.authUser!.id);
  const file = db.prepare('SELECT id FROM uploaded_files WHERE id = ? AND user_id = ?').get(String(fileId), req.authUser!.id);
  if (!project || !file) {
    res.status(404).json({ error: 'Project or file not found.', code: 'NOT_FOUND' });
    return;
  }

  db.prepare('INSERT OR IGNORE INTO project_files (id, project_id, file_id) VALUES (?, ?, ?)').run(
    crypto.randomUUID(),
    req.params.id,
    String(fileId)
  );
  res.status(201).json({ ok: true });
});

router.delete('/:id', (req, res) => {
  const db = getDb();
  const result = db.prepare('DELETE FROM projects WHERE id = ? AND user_id = ?').run(req.params.id, req.authUser!.id);
  if (result.changes === 0) {
    res.status(404).json({ error: 'Project not found.', code: 'NOT_FOUND' });
    return;
  }
  res.json({ ok: true });
});

export default router;

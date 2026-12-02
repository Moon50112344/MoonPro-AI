import crypto from 'node:crypto';
import { Router } from 'express';
import { generateLocalEmbedding, scoreTextSimilarity } from '../../services/embedding-engine/index.ts';
import { getDb } from '../database/db.ts';
import { requireAuth } from '../middleware/authMiddleware.ts';

const router = Router();
router.use(requireAuth);

router.get('/', (req, res) => {
  const db = getDb();
  const projectId = req.query.projectId ? String(req.query.projectId) : null;
  const query = String(req.query.q || '').trim();

  const rows = projectId
    ? (db
        .prepare('SELECT * FROM memories WHERE user_id = ? AND project_id = ? ORDER BY updated_at DESC')
        .all(req.authUser!.id, projectId) as Array<Record<string, unknown>>)
    : (db
        .prepare('SELECT * FROM memories WHERE user_id = ? ORDER BY updated_at DESC')
        .all(req.authUser!.id) as Array<Record<string, unknown>>);

  let mapped = rows.map((r) => ({
    id: String(r.id),
    projectId: r.project_id ? String(r.project_id) : null,
    category: String(r.category),
    content: String(r.content),
    isActive: Boolean(r.is_active),
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
    score: query ? scoreTextSimilarity(query, String(r.content), r.embedding_json ? String(r.embedding_json) : null) : 1,
  }));

  if (query) {
    mapped = mapped
      .filter((m) => m.score > 0 || m.content.toLowerCase().includes(query.toLowerCase()))
      .sort((a, b) => b.score - a.score);
  }

  res.json({ memories: mapped });
});

router.post('/', async (req, res) => {
  const db = getDb();
  const { content, category = 'preference', projectId = null } = req.body || {};
  const clean = String(content || '').trim().slice(0, 2000);
  if (!clean) {
    res.status(400).json({ error: 'Memory content cannot be empty.', code: 'VALIDATION_ERROR' });
    return;
  }

  if (projectId) {
    const owned = db.prepare('SELECT id FROM projects WHERE id = ? AND user_id = ?').get(String(projectId), req.authUser!.id);
    if (!owned) {
      res.status(404).json({ error: 'Project not found.', code: 'NOT_FOUND' });
      return;
    }
  }

  const embedding = await generateLocalEmbedding(clean);
  const id = crypto.randomUUID();
  db.prepare(`
    INSERT INTO memories (id, user_id, project_id, category, content, embedding_json, is_active)
    VALUES (?, ?, ?, ?, ?, ?, 1)
  `).run(id, req.authUser!.id, projectId || null, String(category).slice(0, 40), clean, JSON.stringify(embedding));

  res.status(201).json({
    memory: {
      id,
      projectId: projectId || null,
      category: String(category),
      content: clean,
      isActive: true,
      embeddingMode: embedding.mode,
      createdAt: new Date().toISOString(),
    },
  });
});

router.patch('/:id', async (req, res) => {
  const db = getDb();
  const existing = db
    .prepare('SELECT * FROM memories WHERE id = ? AND user_id = ?')
    .get(req.params.id, req.authUser!.id) as Record<string, unknown> | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Memory not found.', code: 'NOT_FOUND' });
    return;
  }

  const content = req.body.content !== undefined ? String(req.body.content).trim().slice(0, 2000) : String(existing.content);
  const isActive = req.body.isActive !== undefined ? (req.body.isActive ? 1 : 0) : Number(existing.is_active);
  const category = req.body.category !== undefined ? String(req.body.category).slice(0, 40) : String(existing.category);
  const embedding = await generateLocalEmbedding(content);

  db.prepare("UPDATE memories SET content = ?, category = ?, is_active = ?, embedding_json = ?, updated_at = datetime('now') WHERE id = ? AND user_id = ?").run(
    content,
    category,
    isActive,
    JSON.stringify(embedding),
    existing.id,
    req.authUser!.id
  );
  res.json({ ok: true });
});

router.delete('/:id', (req, res) => {
  const db = getDb();
  const result = db.prepare('DELETE FROM memories WHERE id = ? AND user_id = ?').run(req.params.id, req.authUser!.id);
  if (result.changes === 0) {
    res.status(404).json({ error: 'Memory not found.', code: 'NOT_FOUND' });
    return;
  }
  res.json({ ok: true });
});

export default router;

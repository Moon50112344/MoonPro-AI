import crypto from 'node:crypto';
import { Router } from 'express';
import { getDb } from '../database/db.ts';
import { requireAuth } from '../middleware/authMiddleware.ts';
import { TOOL_REGISTRY } from '../services/toolManager.ts';

const router = Router();
router.use(requireAuth);

const VALID_TOOL_NAMES = new Set(TOOL_REGISTRY.filter((t) => t.permission === 'user').map((t) => t.name));

router.get('/', (req, res) => {
  const db = getDb();
  const rows = db
    .prepare('SELECT * FROM custom_assistants WHERE user_id = ? ORDER BY updated_at DESC')
    .all(req.authUser!.id) as Array<Record<string, unknown>>;

  const toolRows = db
    .prepare(
      `SELECT at.assistant_id, at.tool_name, at.is_allowed
       FROM assistant_tools at
       JOIN custom_assistants ca ON ca.id = at.assistant_id
       WHERE ca.user_id = ?`
    )
    .all(req.authUser!.id) as Array<{ assistant_id: string; tool_name: string; is_allowed: number }>;

  const toolsByAst = new Map<string, string[]>();
  for (const t of toolRows) {
    if (!t.is_allowed) continue;
    const list = toolsByAst.get(t.assistant_id) || [];
    list.push(t.tool_name);
    toolsByAst.set(t.assistant_id, list);
  }

  res.json({
    assistants: rows.map((r) => ({
      id: String(r.id),
      name: String(r.name),
      description: String(r.description || ''),
      instructions: String(r.instructions || ''),
      modelId: r.model_id ? String(r.model_id) : null,
      isEnabled: Boolean(r.is_enabled),
      tools: toolsByAst.get(String(r.id)) || [],
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    })),
  });
});

router.post('/', (req, res) => {
  const db = getDb();
  const { name, description, instructions, modelId, tools = [] } = req.body || {};
  const cleanName = String(name || '').trim().slice(0, 100);
  if (!cleanName) {
    res.status(400).json({ error: 'Assistant name is required.', code: 'VALIDATION_ERROR' });
    return;
  }

  const allowedTools = (Array.isArray(tools) ? tools : [])
    .map(String)
    .filter((t) => VALID_TOOL_NAMES.has(t));

  const id = crypto.randomUUID();
  const tx = db.transaction(() => {
    db.prepare(`
      INSERT INTO custom_assistants (id, user_id, name, description, instructions, model_id, is_enabled)
      VALUES (?, ?, ?, ?, ?, ?, 1)
    `).run(
      id,
      req.authUser!.id,
      cleanName,
      String(description || '').slice(0, 500),
      String(instructions || '').slice(0, 8000),
      modelId ? String(modelId) : null
    );

    const insTool = db.prepare(
      'INSERT INTO assistant_tools (id, assistant_id, tool_name, is_allowed) VALUES (?, ?, ?, 1)'
    );
    for (const toolName of allowedTools) {
      insTool.run(crypto.randomUUID(), id, toolName);
    }
  });
  tx();

  res.status(201).json({
    assistant: {
      id,
      name: cleanName,
      description: String(description || ''),
      instructions: String(instructions || ''),
      modelId: modelId ? String(modelId) : null,
      isEnabled: true,
      tools: allowedTools,
    },
  });
});

router.patch('/:id', (req, res) => {
  const db = getDb();
  const existing = db
    .prepare('SELECT * FROM custom_assistants WHERE id = ? AND user_id = ?')
    .get(req.params.id, req.authUser!.id) as Record<string, unknown> | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Assistant not found.', code: 'NOT_FOUND' });
    return;
  }

  const name = req.body.name !== undefined ? String(req.body.name).trim().slice(0, 100) : String(existing.name);
  const description = req.body.description !== undefined ? String(req.body.description).slice(0, 500) : String(existing.description);
  const instructions = req.body.instructions !== undefined ? String(req.body.instructions).slice(0, 8000) : String(existing.instructions);
  const modelId = req.body.modelId !== undefined ? (req.body.modelId ? String(req.body.modelId) : null) : existing.model_id;
  const isEnabled = req.body.isEnabled !== undefined ? (req.body.isEnabled ? 1 : 0) : Number(existing.is_enabled);

  const tx = db.transaction(() => {
    db.prepare(`
      UPDATE custom_assistants
      SET name = ?, description = ?, instructions = ?, model_id = ?, is_enabled = ?, updated_at = datetime('now')
      WHERE id = ? AND user_id = ?
    `).run(name || String(existing.name), description, instructions, modelId, isEnabled, existing.id, req.authUser!.id);

    if (Array.isArray(req.body.tools)) {
      db.prepare('DELETE FROM assistant_tools WHERE assistant_id = ?').run(existing.id);
      const insTool = db.prepare(
        'INSERT INTO assistant_tools (id, assistant_id, tool_name, is_allowed) VALUES (?, ?, ?, 1)'
      );
      for (const t of req.body.tools.map(String).filter((x: string) => VALID_TOOL_NAMES.has(x))) {
        insTool.run(crypto.randomUUID(), existing.id, t);
      }
    }
  });
  tx();

  res.json({ ok: true });
});

router.delete('/:id', (req, res) => {
  const db = getDb();
  const result = db
    .prepare('DELETE FROM custom_assistants WHERE id = ? AND user_id = ?')
    .run(req.params.id, req.authUser!.id);
  if (result.changes === 0) {
    res.status(404).json({ error: 'Assistant not found.', code: 'NOT_FOUND' });
    return;
  }
  res.json({ ok: true });
});

export default router;

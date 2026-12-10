import crypto from 'node:crypto';
import { Router } from 'express';
import { getDb } from '../database/db.ts';
import { requireAuth } from '../middleware/authMiddleware.ts';
import { DEFAULT_AI_VERSION_ID, validateSelectableAiVersion } from '../services/aiVersionRegistry.ts';

const router = Router();
router.use(requireAuth);

router.get('/', (req, res) => {
  const db = getDb();
  const search = String(req.query.q || '').trim();
  const archived = req.query.archived === '1' ? 1 : 0;
  const projectId = req.query.projectId ? String(req.query.projectId) : null;

  let sql = `
    SELECT c.*,
      (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.id AND m.is_active = 1) as message_count,
      (SELECT content FROM messages m WHERE m.conversation_id = c.id AND m.is_active = 1 ORDER BY m.created_at DESC, m.rowid DESC LIMIT 1) as last_message
    FROM conversations c
    WHERE c.user_id = ? AND c.is_archived = ?
  `;
  const params: unknown[] = [req.authUser!.id, archived];

  if (projectId) {
    sql += ' AND c.project_id = ?';
    params.push(projectId);
  }
  if (search) {
    sql += ` AND (c.title LIKE ? OR EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = c.id AND m.is_active = 1 AND m.content LIKE ?))`;
    params.push(`%${search}%`, `%${search}%`);
  }

  sql += ' ORDER BY c.is_pinned DESC, c.updated_at DESC LIMIT 200';
  const rows = db.prepare(sql).all(...params) as Array<Record<string, unknown>>;

  res.json({
    conversations: rows.map((r) => ({
      id: String(r.id),
      title: String(r.title),
      projectId: r.project_id ? String(r.project_id) : null,
      assistantId: r.assistant_id ? String(r.assistant_id) : null,
      versionTier: String(r.version_tier),
      modelId: r.model_id ? String(r.model_id) : null,
      aiVersion: r.ai_version ? String(r.ai_version) : DEFAULT_AI_VERSION_ID,
      aiMode: r.ai_mode === 'thinking' || r.ai_mode === 'fast' ? String(r.ai_mode) : null,
      isPinned: Boolean(r.is_pinned),
      isArchived: Boolean(r.is_archived),
      messageCount: Number(r.message_count || 0),
      lastMessagePreview: r.last_message ? String(r.last_message).slice(0, 120) : '',
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    })),
  });
});

router.post('/', (req, res) => {
  const db = getDb();
  const { title, projectId, assistantId, modelId, aiMode, aiVersion } = req.body || {};
  const validAiMode = aiMode === 'thinking' || aiMode === 'fast' ? aiMode : null;
  let validAiVersion: string | null = null;
  if (aiVersion !== undefined && aiVersion !== null && String(aiVersion).trim() !== '') {
    const check = validateSelectableAiVersion(String(aiVersion));
    if (!check.valid) {
      res.status(403).json({ error: check.error, code: check.code || 'MODEL_VERSION_UNAVAILABLE' });
      return;
    }
    validAiVersion = check.entry.id;
  }

  if (projectId) {
    const owned = db
      .prepare('SELECT id FROM projects WHERE id = ? AND user_id = ?')
      .get(String(projectId), req.authUser!.id);
    if (!owned) {
      res.status(404).json({ error: 'Project not found.', code: 'NOT_FOUND' });
      return;
    }
  }

  if (assistantId) {
    const ownedAst = db
      .prepare('SELECT id FROM custom_assistants WHERE id = ? AND user_id = ?')
      .get(String(assistantId), req.authUser!.id);
    if (!ownedAst) {
      res.status(404).json({ error: 'Custom assistant not found.', code: 'NOT_FOUND' });
      return;
    }
  }

  const id = crypto.randomUUID();
  const cleanTitle = String(title || 'New Conversation').trim().slice(0, 140) || 'New Conversation';

  db.prepare(`
    INSERT INTO conversations (id, user_id, project_id, assistant_id, title, version_tier, model_id, ai_mode, ai_version)
    VALUES (?, ?, ?, ?, ?, 'moonpro', ?, ?, ?)
  `).run(id, req.authUser!.id, projectId || null, assistantId || null, cleanTitle, modelId || null, validAiMode, validAiVersion);

  res.status(201).json({
    conversation: {
      id,
      title: cleanTitle,
      projectId: projectId || null,
      assistantId: assistantId || null,
      versionTier: 'moonpro',
      modelId: modelId || null,
      aiVersion: validAiVersion || DEFAULT_AI_VERSION_ID,
      aiMode: validAiMode,
      isPinned: false,
      isArchived: false,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
  });
});

router.get('/:id', (req, res) => {
  const db = getDb();
  const conv = db
    .prepare('SELECT * FROM conversations WHERE id = ? AND user_id = ?')
    .get(req.params.id, req.authUser!.id) as Record<string, unknown> | undefined;

  if (!conv) {
    res.status(404).json({ error: 'Conversation not found.', code: 'NOT_FOUND' });
    return;
  }

  const msgs = db
    .prepare('SELECT * FROM messages WHERE conversation_id = ? AND is_active = 1 ORDER BY created_at ASC, rowid ASC')
    .all(conv.id) as Array<Record<string, unknown>>;

  res.json({
    conversation: {
      id: String(conv.id),
      title: String(conv.title),
      projectId: conv.project_id ? String(conv.project_id) : null,
      assistantId: conv.assistant_id ? String(conv.assistant_id) : null,
      versionTier: String(conv.version_tier),
      modelId: conv.model_id ? String(conv.model_id) : null,
      aiVersion: conv.ai_version ? String(conv.ai_version) : DEFAULT_AI_VERSION_ID,
      aiMode: conv.ai_mode === 'thinking' || conv.ai_mode === 'fast' ? String(conv.ai_mode) : null,
      isPinned: Boolean(conv.is_pinned),
      isArchived: Boolean(conv.is_archived),
      createdAt: String(conv.created_at),
      updatedAt: String(conv.updated_at),
    },
    messages: msgs.map((m) => ({
      id: String(m.id),
      conversationId: String(m.conversation_id),
      role: String(m.role),
      content: String(m.content),
      attachments: JSON.parse(String(m.attachments_json || '[]')),
      metadata: JSON.parse(String(m.metadata_json || '{}')),
      feedback: m.feedback ? String(m.feedback) : null,
      createdAt: String(m.created_at),
      updatedAt: String(m.updated_at),
    })),
  });
});

router.patch('/:id', (req, res) => {
  const db = getDb();
  const conv = db
    .prepare('SELECT * FROM conversations WHERE id = ? AND user_id = ?')
    .get(req.params.id, req.authUser!.id) as Record<string, unknown> | undefined;
  if (!conv) {
    res.status(404).json({ error: 'Conversation not found.', code: 'NOT_FOUND' });
    return;
  }

  const title = req.body.title !== undefined ? String(req.body.title).trim().slice(0, 140) : String(conv.title);
  const isPinned = req.body.isPinned !== undefined ? (req.body.isPinned ? 1 : 0) : Number(conv.is_pinned);
  const isArchived = req.body.isArchived !== undefined ? (req.body.isArchived ? 1 : 0) : Number(conv.is_archived);
  const modelId = req.body.modelId !== undefined ? req.body.modelId : conv.model_id;
  const aiMode =
    req.body.aiMode === 'thinking' || req.body.aiMode === 'fast' ? req.body.aiMode : conv.ai_mode;
  let aiVersion = conv.ai_version || null;
  if (req.body.aiVersion !== undefined && req.body.aiVersion !== null && String(req.body.aiVersion).trim() !== '') {
    const check = validateSelectableAiVersion(String(req.body.aiVersion));
    if (!check.valid) {
      res.status(403).json({ error: check.error, code: check.code || 'MODEL_VERSION_UNAVAILABLE' });
      return;
    }
    aiVersion = check.entry.id;
  }

  db.prepare(`
    UPDATE conversations
    SET title = ?, is_pinned = ?, is_archived = ?, model_id = ?, ai_mode = ?, ai_version = ?, updated_at = datetime('now')
    WHERE id = ? AND user_id = ?
  `).run(title || 'Untitled Conversation', isPinned, isArchived, modelId || null, aiMode || null, aiVersion, conv.id, req.authUser!.id);

  res.json({ ok: true, aiVersion: aiVersion || DEFAULT_AI_VERSION_ID });
});

router.delete('/:id', (req, res) => {
  const db = getDb();
  const result = db.prepare('DELETE FROM conversations WHERE id = ? AND user_id = ?').run(req.params.id, req.authUser!.id);
  if (result.changes === 0) {
    res.status(404).json({ error: 'Conversation not found.', code: 'NOT_FOUND' });
    return;
  }
  res.json({ ok: true });
});

router.get('/:id/export', (req, res) => {
  const db = getDb();
  const format = String(req.query.format || 'json').toLowerCase();
  const conv = db
    .prepare('SELECT * FROM conversations WHERE id = ? AND user_id = ?')
    .get(req.params.id, req.authUser!.id) as Record<string, unknown> | undefined;
  if (!conv) {
    res.status(404).json({ error: 'Conversation not found.', code: 'NOT_FOUND' });
    return;
  }
  const msgs = db
    .prepare(
      'SELECT role, content, created_at FROM messages WHERE conversation_id = ? AND is_active = 1 ORDER BY created_at ASC, rowid ASC'
    )
    .all(conv.id) as Array<{ role: string; content: string; created_at: string }>;

  if (format === 'md' || format === 'markdown') {
    const md = [
      `# ${String(conv.title)}`,
      `Exported from MoonPro on ${new Date().toISOString()}`,
      '',
      ...msgs.map((m) => `### ${m.role.toUpperCase()} (${m.created_at})\n\n${m.content}\n`),
    ].join('\n');
    res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="conversation-${conv.id}.md"`);
    res.send(md);
    return;
  }

  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="conversation-${conv.id}.json"`);
  res.send(JSON.stringify({ conversation: conv, messages: msgs }, null, 2));
});

router.patch('/:convId/messages/:msgId', (req, res) => {
  const db = getDb();
  const conv = db
    .prepare('SELECT id FROM conversations WHERE id = ? AND user_id = ?')
    .get(req.params.convId, req.authUser!.id);
  if (!conv) {
    res.status(404).json({ error: 'Conversation not found.', code: 'NOT_FOUND' });
    return;
  }

  const msg = db
    .prepare('SELECT * FROM messages WHERE id = ? AND conversation_id = ?')
    .get(req.params.msgId, req.params.convId) as Record<string, unknown> | undefined;
  if (!msg) {
    res.status(404).json({ error: 'Message not found.', code: 'NOT_FOUND' });
    return;
  }

  if (req.body.feedback !== undefined) {
    const fb = req.body.feedback === 'up' || req.body.feedback === 'down' ? req.body.feedback : null;
    db.prepare("UPDATE messages SET feedback = ?, updated_at = datetime('now') WHERE id = ?").run(fb, msg.id);
  }

  if (req.body.content !== undefined && msg.role === 'user') {
    const nextContent = String(req.body.content).trim();
    if (!nextContent) {
      res.status(400).json({ error: 'Message content cannot be empty.', code: 'VALIDATION_ERROR' });
      return;
    }
    db.prepare("UPDATE messages SET content = ?, updated_at = datetime('now') WHERE id = ?").run(nextContent, msg.id);
  }

  res.json({ ok: true });
});

router.get('/:id/branches', (req, res) => {
  const db = getDb();
  const conv = db
    .prepare('SELECT id FROM conversations WHERE id = ? AND user_id = ?')
    .get(req.params.id, req.authUser!.id);
  if (!conv) {
    res.status(404).json({ error: 'Conversation not found.', code: 'NOT_FOUND' });
    return;
  }

  const rows = db
    .prepare(
      `SELECT id, parent_message_id, label, archived_messages_json, created_at
       FROM conversation_branches
       WHERE conversation_id = ?
       ORDER BY created_at DESC`
    )
    .all(req.params.id) as Array<Record<string, unknown>>;

  res.json({
    branches: rows.map((r) => ({
      id: String(r.id),
      parentMessageId: r.parent_message_id ? String(r.parent_message_id) : null,
      label: r.label ? String(r.label) : null,
      archivedMessages: JSON.parse(String(r.archived_messages_json || '[]')),
      createdAt: String(r.created_at),
    })),
  });
});

router.post('/:convId/messages/:msgId/edit-branch', (req, res) => {
  const db = getDb();
  const conv = db
    .prepare('SELECT id FROM conversations WHERE id = ? AND user_id = ?')
    .get(req.params.convId, req.authUser!.id);
  if (!conv) {
    res.status(404).json({ error: 'Conversation not found.', code: 'NOT_FOUND' });
    return;
  }

  const target = db
    .prepare(
      `SELECT rowid as row_num, id, role, content, created_at
       FROM messages
       WHERE id = ? AND conversation_id = ? AND is_active = 1`
    )
    .get(req.params.msgId, req.params.convId) as
    | { row_num: number; id: string; role: string; content: string; created_at: string }
    | undefined;

  if (!target) {
    res.status(404).json({ error: 'Active message not found.', code: 'NOT_FOUND' });
    return;
  }
  if (target.role !== 'user') {
    res.status(400).json({ error: 'Only user messages can be edited and branched.', code: 'VALIDATION_ERROR' });
    return;
  }

  const nextContent = String(req.body?.content || '').trim();
  if (!nextContent) {
    res.status(400).json({ error: 'Edited message content cannot be empty.', code: 'VALIDATION_ERROR' });
    return;
  }

  const branchId = crypto.randomUUID();
  let archivedCount = 0;

  const applyBranch = db.transaction(() => {
    const trailingRows = db
      .prepare(
        `SELECT id, role, content, attachments_json, metadata_json, created_at
         FROM messages
         WHERE conversation_id = ? AND is_active = 1 AND rowid >= ?
         ORDER BY created_at ASC, rowid ASC`
      )
      .all(req.params.convId, target.row_num) as Array<Record<string, unknown>>;

    archivedCount = trailingRows.length;

    db.prepare(
      `INSERT INTO conversation_branches (id, conversation_id, parent_message_id, label, archived_messages_json)
       VALUES (?, ?, ?, ?, ?)`
    ).run(
      branchId,
      req.params.convId,
      target.id,
      target.content.slice(0, 80),
      JSON.stringify(
        trailingRows.map((row) => ({
          id: String(row.id),
          role: String(row.role),
          content: String(row.content),
          createdAt: String(row.created_at),
        }))
      )
    );

    db.prepare(
      `UPDATE messages
       SET is_active = 0, updated_at = datetime('now')
       WHERE conversation_id = ? AND is_active = 1 AND rowid > ?`
    ).run(req.params.convId, target.row_num);

    db.prepare(
      `UPDATE messages
       SET content = ?, branch_id = ?, updated_at = datetime('now')
       WHERE id = ? AND conversation_id = ?`
    ).run(nextContent, branchId, target.id, req.params.convId);

    db.prepare("UPDATE conversations SET updated_at = datetime('now') WHERE id = ?").run(req.params.convId);
  });

  applyBranch();

  res.json({
    ok: true,
    editedMessageId: target.id,
    branchId,
    archivedCount,
    content: nextContent,
  });
});

router.delete('/:convId/messages/:msgId', (req, res) => {
  const db = getDb();
  const conv = db
    .prepare('SELECT id FROM conversations WHERE id = ? AND user_id = ?')
    .get(req.params.convId, req.authUser!.id);
  if (!conv) {
    res.status(404).json({ error: 'Conversation not found.', code: 'NOT_FOUND' });
    return;
  }
  const result = db
    .prepare('DELETE FROM messages WHERE id = ? AND conversation_id = ?')
    .run(req.params.msgId, req.params.convId);
  if (result.changes === 0) {
    res.status(404).json({ error: 'Message not found.', code: 'NOT_FOUND' });
    return;
  }
  res.json({ ok: true });
});

export default router;

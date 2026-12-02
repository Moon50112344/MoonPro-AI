import crypto from 'node:crypto';
import { Router } from 'express';
import { getDb } from '../database/db.ts';
import { clearSessionCookie, requireAuth } from '../middleware/authMiddleware.ts';
import { generateToken, hashPassword, hashToken, verifyPassword } from '../security/auth.ts';
import { writeLog } from '../services/logger.ts';

const router = Router();
router.use(requireAuth);

router.get('/', (req, res) => {
  const db = getDb();
  let settings = db.prepare('SELECT * FROM user_settings WHERE user_id = ?').get(req.authUser!.id) as
    | Record<string, unknown>
    | undefined;

  if (!settings) {
    db.prepare('INSERT INTO user_settings (user_id) VALUES (?)').run(req.authUser!.id);
    settings = db.prepare('SELECT * FROM user_settings WHERE user_id = ?').get(req.authUser!.id) as Record<string, unknown>;
  }

  res.json({
    settings: {
      theme: String(settings.theme),
      language: String(settings.language),
      preferredModelId: settings.preferred_model_id ? String(settings.preferred_model_id) : null,
      memoryEnabled: Boolean(settings.memory_enabled),
      memoryPrivacyMode: String(settings.memory_privacy_mode),
      voiceInputEnabled: Boolean(settings.voice_input_enabled),
      voiceTtsEnabled: Boolean(settings.voice_tts_enabled),
      preferredVoice: String(settings.preferred_voice || 'default'),
      conversationPrivacy: String(settings.conversation_privacy),
    },
  });
});

router.patch('/', (req, res) => {
  const db = getDb();
  const current = db.prepare('SELECT * FROM user_settings WHERE user_id = ?').get(req.authUser!.id) as
    | Record<string, unknown>
    | undefined;
  const b = req.body || {};

  const theme = b.theme === 'light' ? 'light' : b.theme === 'dark' ? 'dark' : String(current?.theme || 'dark');
  const language = b.language ? String(b.language).slice(0, 12) : String(current?.language || 'en');
  const preferredModelId =
    b.preferredModelId !== undefined ? (b.preferredModelId ? String(b.preferredModelId) : null) : current?.preferred_model_id;
  const memoryEnabled = b.memoryEnabled !== undefined ? (b.memoryEnabled ? 1 : 0) : Number(current?.memory_enabled ?? 1);
  const memoryPrivacyMode = b.memoryPrivacyMode ? String(b.memoryPrivacyMode).slice(0, 32) : String(current?.memory_privacy_mode || 'standard');
  const voiceInputEnabled = b.voiceInputEnabled !== undefined ? (b.voiceInputEnabled ? 1 : 0) : Number(current?.voice_input_enabled ?? 1);
  const voiceTtsEnabled = b.voiceTtsEnabled !== undefined ? (b.voiceTtsEnabled ? 1 : 0) : Number(current?.voice_tts_enabled ?? 0);
  const preferredVoice = b.preferredVoice ? String(b.preferredVoice).slice(0, 40) : String(current?.preferred_voice || 'default');
  const conversationPrivacy = b.conversationPrivacy ? String(b.conversationPrivacy).slice(0, 32) : String(current?.conversation_privacy || 'private');

  db.prepare(`
    UPDATE user_settings
    SET theme = ?, language = ?, preferred_model_id = ?, memory_enabled = ?, memory_privacy_mode = ?,
        voice_input_enabled = ?, voice_tts_enabled = ?, preferred_voice = ?, conversation_privacy = ?,
        updated_at = datetime('now')
    WHERE user_id = ?
  `).run(
    theme,
    language,
    preferredModelId || null,
    memoryEnabled,
    memoryPrivacyMode,
    voiceInputEnabled,
    voiceTtsEnabled,
    preferredVoice,
    conversationPrivacy,
    req.authUser!.id
  );

  if (b.displayName) {
    db.prepare("UPDATE users SET display_name = ?, updated_at = datetime('now') WHERE id = ?").run(
      String(b.displayName).trim().slice(0, 60),
      req.authUser!.id
    );
  }

  res.json({ ok: true });
});

router.post('/password', (req, res) => {
  const db = getDb();
  const { currentPassword, newPassword } = req.body || {};
  if (!currentPassword || !newPassword || String(newPassword).length < 8) {
    res.status(400).json({ error: 'Current password and new password (min 8 chars) are required.', code: 'VALIDATION_ERROR' });
    return;
  }
  const user = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(req.authUser!.id) as { password_hash: string };
  if (!verifyPassword(String(currentPassword), user.password_hash)) {
    res.status(401).json({ error: 'Current password is incorrect.', code: 'AUTHENTICATION_FAILED' });
    return;
  }
  db.prepare("UPDATE users SET password_hash = ?, updated_at = datetime('now') WHERE id = ?").run(
    hashPassword(String(newPassword)),
    req.authUser!.id
  );
  res.json({ ok: true });
});

router.get('/api-keys', (req, res) => {
  const db = getDb();
  const rows = db
    .prepare('SELECT id, name, key_prefix, scopes, rate_limit_per_min, last_used_at, revoked_at, created_at FROM api_keys WHERE user_id = ? ORDER BY created_at DESC')
    .all(req.authUser!.id);
  res.json({ apiKeys: rows });
});

router.post('/api-keys', (req, res) => {
  const db = getDb();
  const { name, scopes = 'chat,files,projects' } = req.body || {};
  const cleanName = String(name || 'Developer Key').trim().slice(0, 80);
  const rawKey = `mp_live_${generateToken(24)}`;
  const keyHash = hashToken(rawKey);
  const keyPrefix = rawKey.slice(0, 14);
  const id = crypto.randomUUID();

  db.prepare(`
    INSERT INTO api_keys (id, user_id, name, key_prefix, key_hash, scopes)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(id, req.authUser!.id, cleanName, keyPrefix, keyHash, String(scopes).slice(0, 150));

  writeLog('AUDIT', 'Created MoonPro developer API key', { userId: req.authUser!.id, keyId: id });
  res.status(201).json({
    apiKey: {
      id,
      name: cleanName,
      keyPrefix,
      rawKey, // Returned once only on creation
      scopes: String(scopes),
    },
  });
});

router.post('/api-keys/:id/revoke', (req, res) => {
  const db = getDb();
  const result = db
    .prepare("UPDATE api_keys SET revoked_at = datetime('now') WHERE id = ? AND user_id = ? AND revoked_at IS NULL")
    .run(req.params.id, req.authUser!.id);
  if (result.changes === 0) {
    res.status(404).json({ error: 'Active API key not found.', code: 'NOT_FOUND' });
    return;
  }
  res.json({ ok: true });
});

router.get('/export-data', (req, res) => {
  const db = getDb();
  const uid = req.authUser!.id;
  const payload = {
    exportedAt: new Date().toISOString(),
    user: req.authUser,
    settings: db.prepare('SELECT * FROM user_settings WHERE user_id = ?').get(uid),
    conversations: db.prepare('SELECT * FROM conversations WHERE user_id = ?').all(uid),
    messages: db
      .prepare('SELECT m.* FROM messages m JOIN conversations c ON c.id = m.conversation_id WHERE c.user_id = ?')
      .all(uid),
    projects: db.prepare('SELECT * FROM projects WHERE user_id = ?').all(uid),
    memories: db.prepare('SELECT id, project_id, category, content, is_active, created_at FROM memories WHERE user_id = ?').all(uid),
    assistants: db.prepare('SELECT * FROM custom_assistants WHERE user_id = ?').all(uid),
  };

  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="moonpro-account-export.json"');
  res.send(JSON.stringify(payload, null, 2));
});

router.delete('/account', (req, res) => {
  const db = getDb();
  const { password } = req.body || {};
  const user = db.prepare('SELECT password_hash, role FROM users WHERE id = ?').get(req.authUser!.id) as
    | { password_hash: string; role: string }
    | undefined;
  if (!user || !verifyPassword(String(password || ''), user.password_hash)) {
    res.status(401).json({ error: 'Password confirmation failed.', code: 'AUTHENTICATION_FAILED' });
    return;
  }
  if (user.role === 'admin') {
    const adminCount = (db.prepare("SELECT COUNT(*) as c FROM users WHERE role = 'admin'").get() as { c: number }).c;
    if (adminCount <= 1) {
      res.status(400).json({ error: 'Cannot delete the sole administrator account.', code: 'LAST_ADMIN' });
      return;
    }
  }
  db.prepare('DELETE FROM users WHERE id = ?').run(req.authUser!.id);
  clearSessionCookie(req, res);
  res.json({ ok: true });
});

export default router;

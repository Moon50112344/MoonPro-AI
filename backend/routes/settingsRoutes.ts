import crypto from 'node:crypto';
import { Router } from 'express';
import { MAX_API_KEYS_PER_PROFILE } from '../config/env.ts';
import { getDb } from '../database/db.ts';
import { clearSessionCookie, requireAuth } from '../middleware/authMiddleware.ts';
import { generateToken, hashPassword, hashToken, verifyPassword } from '../security/auth.ts';
import { writeLog } from '../services/logger.ts';
import { DEFAULT_AI_VERSION_ID, validateSelectableAiVersion } from '../services/aiVersionRegistry.ts';

const router = Router();
router.use(requireAuth);

function computeApiKeyQuota(userId: string): { used: number; max: number; remaining: number } {
  const db = getDb();
  const countRow = db
    .prepare("SELECT COUNT(*) as c FROM api_keys WHERE user_id = ? AND status != 'deleted'")
    .get(userId) as { c: number };
  const used = Number(countRow?.c || 0);
  return {
    used,
    max: MAX_API_KEYS_PER_PROFILE,
    remaining: Math.max(0, MAX_API_KEYS_PER_PROFILE - used),
  };
}

router.get('/', (req, res) => {
  const db = getDb();
  let settings = db.prepare('SELECT * FROM user_settings WHERE user_id = ?').get(req.authUser!.id) as
    | Record<string, unknown>
    | undefined;

  if (!settings) {
    db.prepare('INSERT INTO user_settings (user_id) VALUES (?)').run(req.authUser!.id);
    settings = db.prepare('SELECT * FROM user_settings WHERE user_id = ?').get(req.authUser!.id) as Record<string, unknown>;
  }

  const rawAiVersion = settings.ai_version ? String(settings.ai_version) : DEFAULT_AI_VERSION_ID;
  const versionCheck = validateSelectableAiVersion(rawAiVersion);

  res.json({
    settings: {
      theme: String(settings.theme),
      language: String(settings.language),
      preferredModelId: settings.preferred_model_id ? String(settings.preferred_model_id) : null,
      aiVersion: versionCheck.valid ? versionCheck.entry.id : DEFAULT_AI_VERSION_ID,
      aiMode: settings.ai_mode === 'thinking' ? 'thinking' : 'fast',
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

  let nextAiVersion =
    current?.ai_version && validateSelectableAiVersion(String(current.ai_version)).valid
      ? validateSelectableAiVersion(String(current.ai_version)).entry.id
      : DEFAULT_AI_VERSION_ID;

  if (b.aiVersion !== undefined && b.aiVersion !== null && String(b.aiVersion).trim() !== '') {
    const versionCheck = validateSelectableAiVersion(String(b.aiVersion));
    if (!versionCheck.valid) {
      res.status(403).json({
        error: versionCheck.error,
        code: versionCheck.code || 'MODEL_VERSION_UNAVAILABLE',
      });
      return;
    }
    nextAiVersion = versionCheck.entry.id;
  }

  const theme = b.theme === 'light' ? 'light' : b.theme === 'dark' ? 'dark' : String(current?.theme || 'dark');
  const language = b.language ? String(b.language).slice(0, 12) : String(current?.language || 'en');
  const preferredModelId =
    b.preferredModelId !== undefined ? (b.preferredModelId ? String(b.preferredModelId) : null) : current?.preferred_model_id;
  const aiMode =
    b.aiMode === 'thinking' || b.aiMode === 'fast'
      ? b.aiMode
      : current?.ai_mode === 'thinking'
        ? 'thinking'
        : 'fast';
  const memoryEnabled = b.memoryEnabled !== undefined ? (b.memoryEnabled ? 1 : 0) : Number(current?.memory_enabled ?? 1);
  const memoryPrivacyMode = b.memoryPrivacyMode ? String(b.memoryPrivacyMode).slice(0, 32) : String(current?.memory_privacy_mode || 'standard');
  const voiceInputEnabled = b.voiceInputEnabled !== undefined ? (b.voiceInputEnabled ? 1 : 0) : Number(current?.voice_input_enabled ?? 1);
  const voiceTtsEnabled = b.voiceTtsEnabled !== undefined ? (b.voiceTtsEnabled ? 1 : 0) : Number(current?.voice_tts_enabled ?? 0);
  const preferredVoice = b.preferredVoice ? String(b.preferredVoice).slice(0, 40) : String(current?.preferred_voice || 'default');
  const conversationPrivacy = b.conversationPrivacy ? String(b.conversationPrivacy).slice(0, 32) : String(current?.conversation_privacy || 'private');

  db.prepare(`
    UPDATE user_settings
    SET theme = ?, language = ?, preferred_model_id = ?, ai_version = ?, ai_mode = ?, memory_enabled = ?, memory_privacy_mode = ?,
        voice_input_enabled = ?, voice_tts_enabled = ?, preferred_voice = ?, conversation_privacy = ?,
        updated_at = datetime('now')
    WHERE user_id = ?
  `).run(
    theme,
    language,
    preferredModelId || null,
    nextAiVersion,
    aiMode,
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

  res.json({ ok: true, aiMode, aiVersion: nextAiVersion });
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
  const includeDeleted = req.query.includeDeleted === '1' || req.query.includeDeleted === 'true';
  const rows = db
    .prepare(
      `SELECT id, name, key_prefix, scopes, rate_limit_per_min,
              CASE
                WHEN deleted_at IS NOT NULL OR status = 'deleted' THEN 'deleted'
                WHEN revoked_at IS NOT NULL OR status = 'revoked' THEN 'revoked'
                ELSE 'active'
              END as status,
              last_used_at, revoked_at, deleted_at, created_at
       FROM api_keys
       WHERE user_id = ? ${includeDeleted ? '' : "AND status != 'deleted' AND deleted_at IS NULL"}
       ORDER BY created_at DESC, rowid DESC`
    )
    .all(req.authUser!.id) as Array<Record<string, unknown>>;

  const apiKeys = rows.map((row) => ({
    id: String(row.id),
    name: String(row.name),
    keyPrefix: String(row.key_prefix),
    scopes: String(row.scopes),
    rateLimitPerMin: Number(row.rate_limit_per_min || 60),
    status: String(row.status) as 'active' | 'revoked' | 'deleted',
    lastUsedAt: row.last_used_at ? String(row.last_used_at) : null,
    revokedAt: row.revoked_at ? String(row.revoked_at) : null,
    deletedAt: row.deleted_at ? String(row.deleted_at) : null,
    createdAt: String(row.created_at),
  }));

  res.json({
    apiKeys,
    quota: computeApiKeyQuota(req.authUser!.id),
  });
});

router.post('/api-keys', (req, res) => {
  const db = getDb();
  const { name, scopes = 'chat,files,projects' } = req.body || {};
  const cleanName = String(name || 'Developer Key').trim().slice(0, 80) || 'Developer Key';
  const cleanScopes = String(scopes || 'chat,files,projects')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .join(',')
    .slice(0, 150) || 'chat,files,projects';

  const rawKey = `mp_live_${generateToken(24)}`;
  const keyHash = hashToken(rawKey);
  const keyPrefix = rawKey.slice(0, 15);
  const id = crypto.randomUUID();

  try {
    const createTx = db.transaction(() => {
      const countRow = db
        .prepare("SELECT COUNT(*) as c FROM api_keys WHERE user_id = ? AND status != 'deleted' AND deleted_at IS NULL")
        .get(req.authUser!.id) as { c: number };
      if (Number(countRow?.c || 0) >= MAX_API_KEYS_PER_PROFILE) {
        return false;
      }

      db.prepare(`
        INSERT INTO api_keys (id, user_id, name, key_prefix, key_hash, scopes, status)
        VALUES (?, ?, ?, ?, ?, ?, 'active')
      `).run(id, req.authUser!.id, cleanName, keyPrefix, keyHash, cleanScopes);
      return true;
    });

    const created = createTx();
    if (!created) {
      res.status(409).json({
        error: `You have reached the maximum of ${MAX_API_KEYS_PER_PROFILE} API keys. Delete an existing key before creating another.`,
        code: 'API_KEY_LIMIT_REACHED',
        quota: computeApiKeyQuota(req.authUser!.id),
      });
      return;
    }

    const row = db
      .prepare(
        'SELECT id, name, key_prefix, scopes, rate_limit_per_min, status, last_used_at, revoked_at, deleted_at, created_at FROM api_keys WHERE id = ?'
      )
      .get(id) as Record<string, unknown>;

    writeLog('AUDIT', 'Created MoonPro developer API key', {
      userId: req.authUser!.id,
      keyId: id,
      keyPrefix,
    });

    res.status(201).json({
      apiKey: {
        id,
        name: cleanName,
        keyPrefix,
        rawKey, // Returned once only on creation
        scopes: cleanScopes,
        status: 'active',
        created_at: String(row?.created_at || new Date().toISOString()),
      },
      quota: computeApiKeyQuota(req.authUser!.id),
    });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Unable to create API key.',
      code: 'INTERNAL_ERROR',
    });
  }
});

router.post('/api-keys/:id/revoke', (req, res) => {
  const db = getDb();
  const result = db
    .prepare(
      "UPDATE api_keys SET status = 'revoked', revoked_at = datetime('now') WHERE id = ? AND user_id = ? AND status = 'active' AND revoked_at IS NULL AND deleted_at IS NULL"
    )
    .run(req.params.id, req.authUser!.id);
  if (result.changes === 0) {
    res.status(404).json({ error: 'Active API key not found.', code: 'NOT_FOUND' });
    return;
  }
  writeLog('AUDIT', 'Revoked MoonPro developer API key', { userId: req.authUser!.id, keyId: req.params.id });
  res.json({ ok: true, quota: computeApiKeyQuota(req.authUser!.id) });
});

router.delete('/api-keys/:id', (req, res) => {
  const db = getDb();
  const result = db
    .prepare(
      "UPDATE api_keys SET status = 'deleted', deleted_at = datetime('now'), revoked_at = COALESCE(revoked_at, datetime('now')) WHERE id = ? AND user_id = ? AND status != 'deleted' AND deleted_at IS NULL"
    )
    .run(req.params.id, req.authUser!.id);
  if (result.changes === 0) {
    res.status(404).json({ error: 'API key not found or already deleted.', code: 'NOT_FOUND' });
    return;
  }
  writeLog('AUDIT', 'Deleted MoonPro developer API key', { userId: req.authUser!.id, keyId: req.params.id });
  res.json({ ok: true, quota: computeApiKeyQuota(req.authUser!.id) });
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

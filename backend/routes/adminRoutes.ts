import crypto from 'node:crypto';
import { Router } from 'express';
import { getDb } from '../database/db.ts';
import { requireAdmin } from '../middleware/authMiddleware.ts';
import { createDatabaseBackup, listDatabaseBackups } from '../services/backupService.ts';
import { getCapabilitySnapshot } from '../services/capabilityService.ts';
import { readRecentLogs, writeLog } from '../services/logger.ts';
import {
  getBootstrapStatus,
  triggerModelBootstrapRetry,
  updateCustomModelUrl,
} from '../services/modelBootstrapService.ts';
import { registerModel, setModelLoadedState, updateModelConfig } from '../services/modelManager.ts';
import {
  getAllEditablePrompts,
  getPromptInfoForAiVersion,
  reloadSystemPromptForAiVersion,
  updateSystemPromptForAiVersion,
} from '../services/promptService.ts';
import { getStorageTelemetry } from '../services/storageService.ts';
import {
  installToolDependenciesByAdmin,
  listToolsWithAvailability,
  runToolHealthCheck,
  setToolEnabledByAdmin,
} from '../services/toolManager.ts';

const router = Router();
router.use(requireAdmin);

function recordAdminAction(adminId: string, action: string, targetType: string, targetId: string | null, details: Record<string, unknown> = {}) {
  const db = getDb();
  db.prepare(`
    INSERT INTO admin_logs (id, admin_user_id, action, target_type, target_id, details_json)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(crypto.randomUUID(), adminId, action, targetType, targetId, JSON.stringify(details));
}

router.get('/overview', async (_req, res) => {
  const db = getDb();
  const [snapshot, tools] = await Promise.all([getCapabilitySnapshot(), listToolsWithAvailability()]);
  const prompts = getAllEditablePrompts();
  const prompt = prompts['moonpro-1.0.0'];
  const users = db
    .prepare('SELECT id, email, username, display_name, role, is_active, created_at FROM users ORDER BY created_at DESC')
    .all();
  const jobs = db.prepare('SELECT * FROM jobs ORDER BY created_at DESC LIMIT 50').all();
  const auditLogs = db
    .prepare(
      `SELECT al.*, u.username as admin_username
       FROM admin_logs al
       JOIN users u ON u.id = al.admin_user_id
       ORDER BY al.created_at DESC LIMIT 60`
    )
    .all();

  res.json({
    snapshot,
    tools,
    storage: getStorageTelemetry(),
    backups: listDatabaseBackups(),
    prompt,
    prompts,
    users,
    jobs,
    auditLogs,
    serverLogs: readRecentLogs(80),
  });
});

router.post('/backups', async (req, res) => {
  try {
    const backup = await createDatabaseBackup();
    recordAdminAction(req.authUser!.id, 'create_database_backup', 'database', backup.fileName, {
      sizeBytes: backup.sizeBytes,
      verified: backup.verified,
    });
    res.status(201).json({ backup, backups: listDatabaseBackups(), storage: getStorageTelemetry() });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Database backup failed.',
      code: 'BACKUP_ERROR',
    });
  }
});

router.get('/tools', async (_req, res) => {
  const tools = await listToolsWithAvailability();
  res.json({ tools });
});

router.post('/tools/:id/health', async (req, res) => {
  try {
    const tool = await runToolHealthCheck(req.params.id);
    res.json({ tool });
  } catch (err) {
    res.status(404).json({ error: err instanceof Error ? err.message : 'Tool check failed.', code: 'NOT_FOUND' });
  }
});

router.post('/tools/:id/install', async (req, res) => {
  try {
    const tool = await installToolDependenciesByAdmin(req.params.id, req.authUser!.id);
    res.json({ tool });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Tool install failed.', code: 'TOOL_INSTALL_FAILED' });
  }
});

router.patch('/tools/:id/toggle', async (req, res) => {
  try {
    const enabled = Boolean(req.body?.enabled);
    const tool = await setToolEnabledByAdmin(req.params.id, enabled, req.authUser!.id);
    res.json({ tool });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Tool toggle failed.', code: 'VALIDATION_ERROR' });
  }
});

router.patch('/users/:id', (req, res) => {
  const db = getDb();
  const { role, isActive } = req.body || {};
  const target = db.prepare('SELECT id, role FROM users WHERE id = ?').get(req.params.id) as
    | { id: string; role: string }
    | undefined;
  if (!target) {
    res.status(404).json({ error: 'User not found.', code: 'NOT_FOUND' });
    return;
  }

  if (target.id === req.authUser!.id && (role === 'user' || isActive === false)) {
    res.status(400).json({ error: 'Administrators cannot demote or disable their own active account.', code: 'VALIDATION_ERROR' });
    return;
  }

  const nextRole = role === 'admin' || role === 'user' ? role : target.role;
  const nextActive = isActive !== undefined ? (isActive ? 1 : 0) : 1;

  db.prepare("UPDATE users SET role = ?, is_active = ?, updated_at = datetime('now') WHERE id = ?").run(
    nextRole,
    nextActive,
    target.id
  );
  recordAdminAction(req.authUser!.id, 'update_user', 'user', target.id, { role: nextRole, isActive: Boolean(nextActive) });
  res.json({ ok: true });
});

router.get('/prompt', (req, res) => {
  try {
    const requestedVersion =
      typeof req.query?.aiVersion === 'string' && req.query.aiVersion.trim()
        ? req.query.aiVersion.trim()
        : 'moonpro-1.0.0';
    const prompt = getPromptInfoForAiVersion(requestedVersion);
    res.json({ prompt, prompts: getAllEditablePrompts() });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to read prompt.', code: 'VALIDATION_ERROR' });
  }
});

const handlePromptUpdate = (req: Parameters<Parameters<typeof router.put>[1]>[0], res: Parameters<Parameters<typeof router.put>[1]>[1]) => {
  try {
    const aiVersion =
      typeof req.body?.aiVersion === 'string' && req.body.aiVersion.trim()
        ? req.body.aiVersion.trim()
        : 'moonpro-1.0.0';
    const updated = updateSystemPromptForAiVersion(aiVersion, String(req.body?.content || ''), req.authUser!.id);
    recordAdminAction(req.authUser!.id, 'update_system_prompt', 'prompt', updated.versionHash, {
      aiVersion: updated.aiVersion,
      file: updated.relativePath,
    });
    res.json({ prompt: updated, prompts: getAllEditablePrompts() });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Prompt update failed.', code: 'VALIDATION_ERROR' });
  }
};

router.put('/prompt', handlePromptUpdate);
router.patch('/prompt', handlePromptUpdate);

router.post('/prompt/reload', (req, res) => {
  try {
    const requestedVersion =
      typeof req.body?.aiVersion === 'string' && req.body.aiVersion.trim()
        ? req.body.aiVersion.trim()
        : null;
    if (requestedVersion) {
      const reloaded = reloadSystemPromptForAiVersion(requestedVersion);
      recordAdminAction(req.authUser!.id, 'reload_system_prompt', 'prompt', reloaded.versionHash, {
        aiVersion: reloaded.aiVersion,
        file: reloaded.relativePath,
      });
      res.json({ prompt: reloaded, prompts: getAllEditablePrompts() });
      return;
    }

    const p100 = reloadSystemPromptForAiVersion('moonpro-1.0.0');
    const p101 = reloadSystemPromptForAiVersion('moonpro-1.0.1');
    recordAdminAction(req.authUser!.id, 'reload_system_prompt', 'prompt', `${p100.versionHash},${p101.versionHash}`, {
      aiVersions: ['moonpro-1.0.0', 'moonpro-1.0.1'],
    });
    res.json({ prompt: p100, prompts: getAllEditablePrompts() });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Prompt reload failed.', code: 'PROMPT_ERROR' });
  }
});

router.patch('/versions/:versionId', (req, res) => {
  const db = getDb();
  const { status, badgeLabel } = req.body || {};
  const validStatuses = new Set(['available', 'locked', 'coming_soon', 'disabled_by_admin']);
  if (!validStatuses.has(String(status))) {
    res.status(400).json({ error: 'Invalid version status.', code: 'VALIDATION_ERROR' });
    return;
  }

  const label = badgeLabel
    ? String(badgeLabel).slice(0, 40)
    : status === 'available'
      ? 'Available version'
      : status === 'coming_soon'
        ? 'Coming soon'
        : 'Locked';

  const result = db
    .prepare("UPDATE version_entitlements SET status = ?, badge_label = ?, updated_at = datetime('now') WHERE version_id = ?")
    .run(String(status), label, req.params.versionId);

  if (result.changes === 0) {
    res.status(404).json({ error: 'Version not found.', code: 'NOT_FOUND' });
    return;
  }

  recordAdminAction(req.authUser!.id, 'update_version_entitlement', 'version', req.params.versionId, { status, label });
  res.json({ ok: true });
});

router.patch('/capabilities/:id', (req, res) => {
  const db = getDb();
  const { adminDisabled, reason } = req.body || {};
  db.prepare(`
    INSERT INTO capability_overrides (capability_id, admin_disabled, reason, updated_at)
    VALUES (?, ?, ?, datetime('now'))
    ON CONFLICT(capability_id) DO UPDATE SET
      admin_disabled = excluded.admin_disabled,
      reason = excluded.reason,
      updated_at = datetime('now')
  `).run(req.params.id, adminDisabled ? 1 : 0, reason ? String(reason).slice(0, 200) : null);

  recordAdminAction(req.authUser!.id, 'toggle_capability', 'capability', req.params.id, {
    adminDisabled: Boolean(adminDisabled),
  });
  res.json({ ok: true });
});

router.post('/models/register', (req, res) => {
  try {
    const result = registerModel(req.body || {});
    recordAdminAction(req.authUser!.id, 'register_model', 'model', result.id, { name: req.body?.name });
    res.status(201).json(result);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Model registration failed.', code: 'VALIDATION_ERROR' });
  }
});

router.patch('/models/:id/config', (req, res) => {
  try {
    updateModelConfig(req.params.id, req.body || {});
    recordAdminAction(req.authUser!.id, 'update_model_config', 'model', req.params.id);
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Config update failed.', code: 'VALIDATION_ERROR' });
  }
});

router.post('/models/:id/state', (req, res) => {
  try {
    const loaded = Boolean(req.body?.loaded);
    setModelLoadedState(req.params.id, loaded);
    recordAdminAction(req.authUser!.id, loaded ? 'load_model' : 'unload_model', 'model', req.params.id);
    writeLog('AUDIT', `Model ${loaded ? 'loaded' : 'unloaded'}`, { modelId: req.params.id });
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Model state change failed.', code: 'MODEL_ERROR' });
  }
});

router.get('/models/bootstrap/status', (_req, res) => {
  res.json({ bootstrap: getBootstrapStatus() });
});

router.patch('/models/bootstrap/config', (req, res) => {
  try {
    const customModelUrl = typeof req.body?.customModelUrl === 'string' ? req.body.customModelUrl : '';
    const bootstrap = updateCustomModelUrl(customModelUrl);
    recordAdminAction(req.authUser!.id, 'update_bootstrap_url', 'model', 'default', {
      usingDefaultUrl: bootstrap.usingDefaultUrl,
    });
    res.json({ bootstrap });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Invalid custom model URL.',
      code: 'VALIDATION_ERROR',
    });
  }
});

router.post('/models/bootstrap/retry', (req, res) => {
  const bootstrap = triggerModelBootstrapRetry();
  recordAdminAction(req.authUser!.id, 'trigger_model_bootstrap', 'model', 'default');
  res.json({ bootstrap });
});

export default router;

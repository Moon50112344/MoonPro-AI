import { Router } from 'express';
import {
  evaluateCalculation,
  evaluateDateCalculation,
  tryDateCalculation,
} from '../../services/calculator/index.ts';
import { extractTextWithOcr } from '../../services/ocr/index.ts';
import { getDb } from '../database/db.ts';
import { requireAuth } from '../middleware/authMiddleware.ts';
import { listToolsWithAvailability, validateToolInvocation } from '../services/toolManager.ts';

const router = Router();
router.use(requireAuth);

router.get('/', async (req, res) => {
  const tools = await listToolsWithAvailability();
  const isAdmin = req.authUser?.role === 'admin';

  // Hide raw admin-only diagnostic paths/details from ordinary users
  res.json({
    tools: tools.map((t) => ({
      id: t.id,
      name: t.name,
      displayName: t.displayName,
      description: isAdmin ? t.adminDescription : t.userDescription,
      runtimeStatus: t.runtimeStatus,
      installStatus: t.installStatus,
      dependencyState: t.dependencyState,
      permission: t.permission,
      inputSchema: t.inputSchema,
      outputSchema: t.outputSchema,
      canAdminInstall: isAdmin ? t.canAdminInstall : false,
      ...(isAdmin ? { installationSource: t.installationSource, errorMessage: t.errorMessage, lastHealthCheck: t.lastHealthCheck } : {}),
    })),
  });
});

router.post('/calculate', async (req, res) => {
  const perm = await validateToolInvocation({
    toolName: 'calculator',
    userRole: req.authUser!.role,
  });
  if (!perm.allowed) {
    res.status(403).json({ error: perm.reason || 'Calculator unavailable.', code: 'TOOL_UNAVAILABLE' });
    return;
  }

  const expression = String(req.body?.expression || '').trim();
  if (!expression) {
    res.status(400).json({ error: 'Mathematical expression is required.', code: 'VALIDATION_ERROR' });
    return;
  }

  try {
    const dateRes = tryDateCalculation(expression);
    const result = dateRes || evaluateCalculation(expression);
    res.json({ result });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Invalid mathematical expression.',
      code: 'CALCULATION_ERROR',
    });
  }
});

router.post('/date-calculate', async (req, res) => {
  const perm = await validateToolInvocation({
    toolName: 'date_calculator',
    userRole: req.authUser!.role,
  });
  if (!perm.allowed) {
    res.status(403).json({ error: perm.reason || 'Date calculator unavailable.', code: 'TOOL_UNAVAILABLE' });
    return;
  }

  const expression = String(req.body?.expression || '').trim();
  if (!expression) {
    res.status(400).json({ error: 'Date expression is required.', code: 'VALIDATION_ERROR' });
    return;
  }

  try {
    const result = evaluateDateCalculation(expression);
    res.json({ result });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Invalid date expression.',
      code: 'DATE_CALCULATION_ERROR',
    });
  }
});

router.post('/ocr', async (req, res) => {
  const perm = await validateToolInvocation({
    toolName: 'ocr',
    userRole: req.authUser!.role,
  });
  if (!perm.allowed) {
    res.status(503).json({ error: perm.reason || 'OCR engine unavailable.', code: 'TOOL_UNAVAILABLE' });
    return;
  }

  const fileId = String(req.body?.fileId || '').trim();
  const language = req.body?.language ? String(req.body.language) : 'eng';
  if (!fileId) {
    res.status(400).json({ error: 'fileId is required.', code: 'VALIDATION_ERROR' });
    return;
  }

  const db = getDb();
  const file = db
    .prepare('SELECT id, original_name, storage_path FROM uploaded_files WHERE id = ? AND user_id = ?')
    .get(fileId, req.authUser!.id) as { id: string; original_name: string; storage_path: string } | undefined;

  if (!file) {
    res.status(404).json({ error: 'Image file not found.', code: 'NOT_FOUND' });
    return;
  }

  try {
    const result = await extractTextWithOcr(file.storage_path, language);
    res.json({ fileName: file.original_name, result });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'OCR extraction failed.',
      code: 'OCR_ERROR',
    });
  }
});

export default router;

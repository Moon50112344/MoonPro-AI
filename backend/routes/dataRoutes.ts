import { Router } from 'express';
import {
  analyzeDataset,
  loadTabularDataset,
  runIsolatedPythonAnalysis,
} from '../../services/data-analysis/index.ts';
import { getDb } from '../database/db.ts';
import { requireAuth } from '../middleware/authMiddleware.ts';
import { detectHardware } from '../services/hardwareService.ts';

const router = Router();
router.use(requireAuth);

router.post('/analyze', (req, res) => {
  const db = getDb();
  const { fileId, cleanEmpty, filterColumn, filterQuery, sortBy, sortDir, groupBy, valueColumn } = req.body || {};

  const file = db
    .prepare('SELECT id, original_name, storage_path FROM uploaded_files WHERE id = ? AND user_id = ?')
    .get(String(fileId), req.authUser!.id) as { id: string; original_name: string; storage_path: string } | undefined;

  if (!file) {
    res.status(404).json({ error: 'Dataset file not found.', code: 'NOT_FOUND' });
    return;
  }

  try {
    const rows = loadTabularDataset(file.storage_path, file.original_name);
    const analysis = analyzeDataset(rows, {
      cleanEmpty: Boolean(cleanEmpty),
      filterColumn: filterColumn ? String(filterColumn) : undefined,
      filterQuery: filterQuery ? String(filterQuery) : undefined,
      sortBy: sortBy ? String(sortBy) : undefined,
      sortDir: sortDir === 'desc' ? 'desc' : 'asc',
      groupBy: groupBy ? String(groupBy) : undefined,
      valueColumn: valueColumn ? String(valueColumn) : undefined,
    });

    res.json({
      fileName: file.original_name,
      analysis,
    });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Unable to parse dataset file.',
      code: 'DATASET_PARSE_ERROR',
    });
  }
});

router.post('/python-sandbox', async (req, res) => {
  const hw = await detectHardware();
  if (!hw.binaries.python3) {
    res.status(503).json({
      error: 'Python 3 runtime is not installed on this host.',
      code: 'SERVICE_OFFLINE',
    });
    return;
  }

  const { fileId, script } = req.body || {};
  if (!script || !String(script).trim()) {
    res.status(400).json({ error: 'Python script is required.', code: 'VALIDATION_ERROR' });
    return;
  }

  let datasetRows: Array<Record<string, unknown>> = [];
  if (fileId) {
    const db = getDb();
    const file = db
      .prepare('SELECT original_name, storage_path FROM uploaded_files WHERE id = ? AND user_id = ?')
      .get(String(fileId), req.authUser!.id) as { original_name: string; storage_path: string } | undefined;
    if (!file) {
      res.status(404).json({ error: 'Dataset file not found.', code: 'NOT_FOUND' });
      return;
    }
    datasetRows = loadTabularDataset(file.storage_path, file.original_name);
  }

  try {
    const result = await runIsolatedPythonAnalysis({
      script: String(script).slice(0, 8000),
      datasetRows,
    });
    res.json({ result });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Sandbox execution rejected.',
      code: 'SANDBOX_ERROR',
    });
  }
});

export default router;

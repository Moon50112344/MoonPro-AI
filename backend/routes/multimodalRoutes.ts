import fs from 'node:fs';
import path from 'node:path';
import { Router } from 'express';
import {
  enqueueImageGenerationJob,
  getImageGenerationCapabilities,
} from '../../services/image-generation/index.ts';
import { extractTextWithOcr } from '../../services/ocr/index.ts';
import { transcribeAudioLocally } from '../../services/speech-recognition/index.ts';
import { synthesizeSpeechLocally } from '../../services/speech-synthesis/index.ts';
import {
  enqueueVideoGenerationJob,
  getVideoGenerationCapabilities,
  validateVideoDurationSeconds,
} from '../../services/video-generation/index.ts';
import { inspectAndExtractVideo } from '../../services/video-understanding/index.ts';
import { analyzeImageLocally } from '../../services/vision-engine/index.ts';
import { PATHS } from '../config/env.ts';
import { getDb } from '../database/db.ts';
import { requireAuth } from '../middleware/authMiddleware.ts';
import { resolveSafePath, sanitizeFilename } from '../security/auth.ts';
import { validateSelectableAiVersion } from '../services/aiVersionRegistry.ts';
import { getMediaDependencyStatus } from '../services/mediaDependencyService.ts';
import { cancelJob, enqueueBackgroundJob, getJob, listUserJobs } from '../services/jobService.ts';

const router = Router();
router.use(requireAuth);

router.get('/capabilities', async (_req, res) => {
  const [image, video, dependencyStatus] = await Promise.all([
    getImageGenerationCapabilities(),
    getVideoGenerationCapabilities(),
    getMediaDependencyStatus(),
  ]);
  res.json({ image, video, dependencyStatus });
});

router.get('/assets', (req, res) => {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT id, asset_type, file_name, format, mime_type, size_bytes, metadata_json, created_at
       FROM generated_assets
       WHERE user_id = ? AND asset_type IN ('image', 'video', 'audio')
       ORDER BY created_at DESC
       LIMIT 60`
    )
    .all(req.authUser!.id) as Array<Record<string, unknown>>;

  res.json({
    assets: rows.map((r) => ({
      id: String(r.id),
      assetType: String(r.asset_type),
      fileName: String(r.file_name),
      format: String(r.format),
      mimeType: String(r.mime_type),
      sizeBytes: Number(r.size_bytes),
      downloadUrl: `/api/multimodal/assets/${r.id}/download`,
      previewUrl: `/api/multimodal/assets/${r.id}/download`,
      metadata: JSON.parse(String(r.metadata_json || '{}')),
      createdAt: String(r.created_at),
    })),
  });
});

router.get('/assets/:id/download', (req, res) => {
  const db = getDb();
  const row = db
    .prepare('SELECT * FROM generated_assets WHERE id = ? AND user_id = ?')
    .get(req.params.id, req.authUser!.id) as Record<string, unknown> | undefined;

  if (!row) {
    res.status(404).json({ error: 'Generated media asset not found.', code: 'NOT_FOUND' });
    return;
  }

  const filePath = String(row.storage_path);
  try {
    resolveSafePath(PATHS.storageDir, path.relative(PATHS.storageDir, filePath));
  } catch {
    res.status(403).json({ error: 'Invalid storage path.', code: 'PERMISSION_DENIED' });
    return;
  }

  if (!fs.existsSync(filePath)) {
    res.status(404).json({ error: 'Media asset no longer exists on disk.', code: 'FILE_MISSING' });
    return;
  }

  res.setHeader('Content-Type', String(row.mime_type));
  res.setHeader('Content-Disposition', `inline; filename="${sanitizeFilename(String(row.file_name))}"`);
  fs.createReadStream(filePath).pipe(res);
});

router.post('/vision/analyze', async (req, res) => {
  const db = getDb();
  const { fileId, question, modelId } = req.body || {};
  const file = db
    .prepare('SELECT id, original_name, storage_path FROM uploaded_files WHERE id = ? AND user_id = ?')
    .get(String(fileId), req.authUser!.id) as { id: string; original_name: string; storage_path: string } | undefined;

  if (!file) {
    res.status(404).json({ error: 'Image file not found.', code: 'NOT_FOUND' });
    return;
  }

  try {
    const result = await analyzeImageLocally({
      imagePath: file.storage_path,
      prompt: String(question || 'Describe this image and extract any visible text.'),
      modelId: modelId ? String(modelId) : undefined,
    });
    res.json({ result });
  } catch (err) {
    res.status(503).json({
      error: err instanceof Error ? err.message : 'Vision model unavailable.',
      code: 'MODEL_NOT_INSTALLED',
    });
  }
});

router.post('/ocr', async (req, res) => {
  const db = getDb();
  const { fileId, language } = req.body || {};
  const file = db
    .prepare('SELECT id, original_name, storage_path FROM uploaded_files WHERE id = ? AND user_id = ?')
    .get(String(fileId), req.authUser!.id) as { id: string; original_name: string; storage_path: string } | undefined;

  if (!file) {
    res.status(404).json({ error: 'Image file not found.', code: 'NOT_FOUND' });
    return;
  }

  try {
    const result = await extractTextWithOcr(file.storage_path, language ? String(language) : 'eng');
    res.json({ fileName: file.original_name, result });
  } catch (err) {
    res.status(503).json({
      error: err instanceof Error ? err.message : 'OCR engine unavailable.',
      code: 'OCR_UNAVAILABLE',
    });
  }
});

router.post('/video/analyze', async (req, res) => {
  const db = getDb();
  const { fileId, maxFrames, question } = req.body || {};
  const file = db
    .prepare('SELECT id, original_name, storage_path FROM uploaded_files WHERE id = ? AND user_id = ?')
    .get(String(fileId), req.authUser!.id) as { id: string; original_name: string; storage_path: string } | undefined;

  if (!file) {
    res.status(404).json({ error: 'Video file not found.', code: 'NOT_FOUND' });
    return;
  }

  const job = enqueueBackgroundJob(
    req.authUser!.id,
    'video_understanding',
    { fileId: file.id, fileName: file.original_name },
    async ({ setProgress }) => {
      setProgress(25);
      const analysis = await inspectAndExtractVideo({
        videoPath: file.storage_path,
        videoId: file.id,
        maxFrames: Number(maxFrames || 4),
        question: question ? String(question) : undefined,
      });
      setProgress(100);
      return analysis as unknown as Record<string, unknown>;
    }
  );

  res.status(202).json({ job });
});

router.get('/video/frame', (req, res) => {
  const rel = String(req.query.path || '');
  try {
    const safe = resolveSafePath(PATHS.uploadsDir, rel);
    res.sendFile(safe);
  } catch {
    res.status(403).json({ error: 'Invalid frame path.', code: 'PERMISSION_DENIED' });
  }
});

router.post('/image/generate', async (req, res) => {
  const requestedAiVersion = req.body?.aiVersion ? String(req.body.aiVersion) : 'moonpro-1.0.1';
  const verCheck = validateSelectableAiVersion(requestedAiVersion);
  if (!verCheck.valid) {
    res.status(403).json({
      error: verCheck.error || 'Selected AI version is unavailable.',
      code: verCheck.code || 'MODEL_VERSION_UNAVAILABLE',
    });
    return;
  }
  if (!verCheck.entry.capabilities.image_generation) {
    res.status(403).json({
      error: `Image generation is not supported in ${verCheck.entry.display_name}. Switch to MoonPro 1.0.1 to generate images.`,
      code: 'VERSION_NOT_SUPPORTED',
    });
    return;
  }

  const prompt = String(req.body?.prompt || '').trim();
  if (!prompt) {
    res.status(400).json({ error: 'Image prompt is required.', code: 'VALIDATION_ERROR' });
    return;
  }

  const report = await getImageGenerationCapabilities();
  if (!report.available) {
    res.status(503).json({
      error: report.reason,
      code: report.status.toUpperCase(),
      capabilities: report,
    });
    return;
  }

  const job = enqueueImageGenerationJob(req.authUser!.id, { ...req.body, prompt });
  res.status(202).json({ job });
});

router.post('/video/generate', async (req, res) => {
  const requestedAiVersion = req.body?.aiVersion ? String(req.body.aiVersion) : 'moonpro-1.0.1';
  const verCheck = validateSelectableAiVersion(requestedAiVersion);
  if (!verCheck.valid) {
    res.status(403).json({
      error: verCheck.error || 'Selected AI version is unavailable.',
      code: verCheck.code || 'MODEL_VERSION_UNAVAILABLE',
    });
    return;
  }
  if (!verCheck.entry.capabilities.video_generation) {
    res.status(403).json({
      error: `Video generation is not supported in ${verCheck.entry.display_name}. Switch to MoonPro 1.0.1 to generate videos.`,
      code: 'VERSION_NOT_SUPPORTED',
    });
    return;
  }

  const prompt = String(req.body?.prompt || '').trim();
  if (!prompt) {
    res.status(400).json({ error: 'Video prompt is required.', code: 'VALIDATION_ERROR' });
    return;
  }

  const durationCheck = validateVideoDurationSeconds(req.body?.durationSeconds);
  if (!durationCheck.valid) {
    res.status(400).json({
      error: durationCheck.error,
      code: durationCheck.code || 'INVALID_VIDEO_DURATION',
    });
    return;
  }

  const report = await getVideoGenerationCapabilities();
  if (!report.available) {
    res.status(503).json({
      error: report.reason,
      code: report.status.toUpperCase(),
      capabilities: report,
    });
    return;
  }

  const job = enqueueVideoGenerationJob(req.authUser!.id, {
    ...req.body,
    prompt,
    durationSeconds: durationCheck.durationSeconds,
  });
  res.status(202).json({ job });
});

router.post('/audio/transcribe', async (req, res) => {
  const db = getDb();
  const { fileId, language } = req.body || {};
  const file = db
    .prepare('SELECT storage_path FROM uploaded_files WHERE id = ? AND user_id = ?')
    .get(String(fileId), req.authUser!.id) as { storage_path: string } | undefined;

  if (!file) {
    res.status(404).json({ error: 'Audio file not found.', code: 'NOT_FOUND' });
    return;
  }

  try {
    const result = await transcribeAudioLocally(file.storage_path, language ? String(language) : undefined);
    res.json({ result });
  } catch (err) {
    res.status(503).json({
      error: err instanceof Error ? err.message : 'Speech recognition unavailable.',
      code: 'MODEL_NOT_INSTALLED',
    });
  }
});

router.post('/audio/synthesize', async (req, res) => {
  try {
    const result = await synthesizeSpeechLocally(
      String(req.body?.text || ''),
      req.body?.voice ? String(req.body.voice) : undefined,
      req.authUser!.id
    );
    res.json({ result });
  } catch (err) {
    res.status(503).json({
      error: err instanceof Error ? err.message : 'Speech synthesis unavailable.',
      code: 'MODEL_NOT_INSTALLED',
    });
  }
});

router.get('/jobs', (req, res) => {
  res.json({ jobs: listUserJobs(req.authUser!.id) });
});

router.get('/jobs/:id', (req, res) => {
  const job = getJob(req.params.id, req.authUser!.id);
  if (!job) {
    res.status(404).json({ error: 'Job not found.', code: 'NOT_FOUND' });
    return;
  }
  res.json({ job });
});

router.post('/jobs/:id/cancel', (req, res) => {
  const ok = cancelJob(req.params.id, req.authUser!.id);
  if (!ok) {
    res.status(400).json({ error: 'Job cannot be cancelled.', code: 'INVALID_STATE' });
    return;
  }
  res.json({ ok: true });
});

export default router;

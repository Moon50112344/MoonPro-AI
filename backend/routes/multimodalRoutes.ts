import path from 'node:path';
import { Router } from 'express';
import { generateImageLocally } from '../../services/image-generation/index.ts';
import { extractTextWithOcr } from '../../services/ocr/index.ts';
import { transcribeAudioLocally } from '../../services/speech-recognition/index.ts';
import { synthesizeSpeechLocally } from '../../services/speech-synthesis/index.ts';
import { generateVideoLocally } from '../../services/video-generation/index.ts';
import { inspectAndExtractVideo } from '../../services/video-understanding/index.ts';
import { analyzeImageLocally } from '../../services/vision-engine/index.ts';
import { PATHS } from '../config/env.ts';
import { getDb } from '../database/db.ts';
import { requireAuth } from '../middleware/authMiddleware.ts';
import { resolveSafePath } from '../security/auth.ts';
import { getCapabilitySnapshot, isVersionUnlocked } from '../services/capabilityService.ts';
import { cancelJob, enqueueBackgroundJob, getJob, listUserJobs } from '../services/jobService.ts';

const router = Router();
router.use(requireAuth);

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
  if (!isVersionUnlocked('moonpro_plus')) {
    res.status(403).json({
      error: 'Local image generation belongs to MoonPro+, which is currently locked by Moon Studio.',
      code: 'VERSION_LOCKED',
    });
    return;
  }

  const snapshot = await getCapabilitySnapshot();
  const cap = snapshot.capabilities.find((c) => c.id === 'image_generation');
  if (!cap || cap.status !== 'available') {
    res.status(503).json({
      error: cap?.reason || 'Image generation service is unavailable.',
      code: cap?.status?.toUpperCase() || 'SERVICE_OFFLINE',
    });
    return;
  }

  try {
    await generateImageLocally(req.body || {});
  } catch (err) {
    res.status(503).json({
      error: err instanceof Error ? err.message : 'Image generation unavailable.',
      code: 'SERVICE_OFFLINE',
    });
  }
});

router.post('/video/generate', async (req, res) => {
  if (!isVersionUnlocked('moonpro_plusplus')) {
    res.status(403).json({
      error: 'Local video generation belongs to MoonPro++, which is currently locked by Moon Studio.',
      code: 'VERSION_LOCKED',
    });
    return;
  }

  try {
    await generateVideoLocally(req.body || {});
  } catch (err) {
    res.status(503).json({
      error: err instanceof Error ? err.message : 'Video generation unavailable.',
      code: 'SERVICE_OFFLINE',
    });
  }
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

import crypto from 'node:crypto';
import fs from 'node:fs';
import { Router } from 'express';
import { processUploadedDocument } from '../../services/document-processing/index.ts';
import { transcribeAudioLocally } from '../../services/speech-recognition/index.ts';
import { synthesizeSpeechLocally } from '../../services/speech-synthesis/index.ts';
import { InferenceUnavailableError, streamLocalChat } from '../../services/text-engine/index.ts';
import { PATHS } from '../config/env.ts';
import { getDb } from '../database/db.ts';
import { requireAuth } from '../middleware/authMiddleware.ts';
import { sanitizeFilename } from '../security/auth.ts';
import { createRateLimiter } from '../security/rateLimit.ts';
import {
  DEFAULT_AI_VERSION_ID,
  looksLikeAiVersionIdentifier,
  validateSelectableAiVersion,
} from '../services/aiVersionRegistry.ts';
import { getCapabilitySnapshot, isVersionUnlocked } from '../services/capabilityService.ts';
import { getJob } from '../services/jobService.ts';
import { listModels } from '../services/modelManager.ts';
import { listToolsWithAvailability } from '../services/toolManager.ts';

const router = Router();
const apiLimiter = createRateLimiter({ windowMs: 60_000, max: 60, name: 'api_v1' });

router.get('/health', (_req, res) => {
  res.json({
    service: 'MoonPro',
    vendor: 'Moon Studio',
    status: 'ok',
    timestamp: new Date().toISOString(),
  });
});

router.get('/capabilities', async (_req, res) => {
  const snapshot = await getCapabilitySnapshot();
  res.json(snapshot);
});

router.get('/models', requireAuth, async (_req, res) => {
  const models = await listModels();
  res.json({ models });
});

router.get('/tools', requireAuth, async (_req, res) => {
  const tools = await listToolsWithAvailability();
  res.json({ tools });
});

router.post('/chat', requireAuth, apiLimiter, async (req, res) => {
  const { message, modelId, aiVersion, stream = false, conversationId, versionTier = 'moonpro' } = req.body || {};
  if (!isVersionUnlocked(String(versionTier))) {
    res.status(403).json({ error: `Version ${versionTier} is locked.`, code: 'VERSION_LOCKED' });
    return;
  }

  const rawRequestedVersion =
    aiVersion !== undefined && aiVersion !== null && String(aiVersion).trim() !== ''
      ? String(aiVersion)
      : looksLikeAiVersionIdentifier(modelId)
        ? String(modelId)
        : null;

  if (rawRequestedVersion) {
    const check = validateSelectableAiVersion(rawRequestedVersion);
    if (!check.valid) {
      res.status(403).json({ error: check.error, code: check.code || 'MODEL_VERSION_UNAVAILABLE' });
      return;
    }
  }
  const effectiveAiVersion = rawRequestedVersion
    ? validateSelectableAiVersion(rawRequestedVersion).entry.id
    : DEFAULT_AI_VERSION_ID;
  const effectiveModelId = modelId && !looksLikeAiVersionIdentifier(String(modelId)) ? String(modelId) : null;

  if (!message || !String(message).trim()) {
    res.status(400).json({ error: 'message is required.', code: 'VALIDATION_ERROR' });
    return;
  }

  const db = getDb();
  const convId = conversationId ? String(conversationId) : crypto.randomUUID();
  if (!conversationId) {
    db.prepare('INSERT INTO conversations (id, user_id, title, version_tier, model_id, ai_version) VALUES (?, ?, ?, ?, ?, ?)').run(
      convId,
      req.authUser!.id,
      String(message).slice(0, 60),
      'moonpro',
      effectiveModelId,
      effectiveAiVersion
    );
  }

  if (stream) {
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    try {
      const result = await streamLocalChat({
        messages: [{ role: 'user', content: String(message) }],
        modelId: effectiveModelId,
        aiVersion: effectiveAiVersion,
        onToken: (token) => {
          res.write(`data: ${JSON.stringify({ token })}\n\n`);
        },
      });
      res.write(`data: ${JSON.stringify({ done: true, conversationId: convId, modelId: result.modelId, aiVersion: effectiveAiVersion })}\n\n`);
      res.end();
    } catch (err) {
      const code = err instanceof InferenceUnavailableError ? err.code : 'INFERENCE_ERROR';
      res.write(`data: ${JSON.stringify({ error: err instanceof Error ? err.message : 'Inference error', code })}\n\n`);
      res.end();
    }
    return;
  }

  try {
    const result = await streamLocalChat({
      messages: [{ role: 'user', content: String(message) }],
      modelId: effectiveModelId,
      aiVersion: effectiveAiVersion,
      onToken: () => {},
    });
    res.json({
      conversationId: convId,
      modelId: result.modelId,
      aiVersion: effectiveAiVersion,
      provider: result.provider,
      content: result.content,
      tokensEstimate: result.tokensEstimate,
    });
  } catch (err) {
    const isUnavailable = err instanceof InferenceUnavailableError;
    res.status(503).json({
      error: err instanceof Error ? err.message : 'Inference error.',
      code: isUnavailable ? err.code : 'MODEL_UNAVAILABLE',
      remediation: isUnavailable ? err.remediation : undefined,
    });
  }
});

router.get('/conversations', requireAuth, apiLimiter, (req, res) => {
  const db = getDb();
  const rows = db
    .prepare('SELECT id, title, project_id, version_tier, model_id, created_at, updated_at FROM conversations WHERE user_id = ? ORDER BY updated_at DESC LIMIT 100')
    .all(req.authUser!.id);
  res.json({ conversations: rows });
});

router.post('/conversations', requireAuth, apiLimiter, (req, res) => {
  const db = getDb();
  const id = crypto.randomUUID();
  const title = String(req.body?.title || 'API Conversation').slice(0, 120);
  db.prepare('INSERT INTO conversations (id, user_id, title, version_tier) VALUES (?, ?, ?, ?)').run(
    id,
    req.authUser!.id,
    title,
    'moonpro'
  );
  res.status(201).json({ id, title });
});

router.get('/conversations/:id', requireAuth, apiLimiter, (req, res) => {
  const db = getDb();
  const conv = db.prepare('SELECT * FROM conversations WHERE id = ? AND user_id = ?').get(req.params.id, req.authUser!.id);
  if (!conv) {
    res.status(404).json({ error: 'Conversation not found.', code: 'NOT_FOUND' });
    return;
  }
  const messages = db.prepare('SELECT id, role, content, created_at FROM messages WHERE conversation_id = ? ORDER BY created_at ASC').all(req.params.id);
  res.json({ conversation: conv, messages });
});

router.delete('/conversations/:id', requireAuth, apiLimiter, (req, res) => {
  const db = getDb();
  const result = db.prepare('DELETE FROM conversations WHERE id = ? AND user_id = ?').run(req.params.id, req.authUser!.id);
  if (result.changes === 0) {
    res.status(404).json({ error: 'Conversation not found.', code: 'NOT_FOUND' });
    return;
  }
  res.json({ ok: true });
});

router.post('/files/upload', requireAuth, apiLimiter, async (req, res) => {
  const { fileName, contentBase64, textContent } = req.body || {};
  if (!fileName || (!contentBase64 && textContent === undefined)) {
    res.status(400).json({ error: 'fileName and either contentBase64 or textContent are required.', code: 'VALIDATION_ERROR' });
    return;
  }
  fs.mkdirSync(PATHS.uploadsDir, { recursive: true });
  const cleanName = sanitizeFilename(String(fileName));
  const id = crypto.randomUUID();
  const storedName = `${id}_${cleanName}`;
  const storagePath = `${PATHS.uploadsDir}/${storedName}`;
  const buffer = contentBase64 ? Buffer.from(String(contentBase64), 'base64') : Buffer.from(String(textContent), 'utf8');
  fs.writeFileSync(storagePath, buffer);
  const processed = await processUploadedDocument(storagePath, cleanName);

  const db = getDb();
  db.prepare(`
    INSERT INTO uploaded_files (id, user_id, original_name, stored_name, storage_path, mime_type, size_bytes, extracted_text, metadata_json)
    VALUES (?, ?, ?, ?, ?, 'application/octet-stream', ?, ?, ?)
  `).run(id, req.authUser!.id, cleanName, storedName, storagePath, buffer.length, processed.extractedText, JSON.stringify(processed.metadata));

  res.status(201).json({ id, fileName: cleanName, sizeBytes: buffer.length, metadata: processed.metadata });
});

router.get('/files/:id', requireAuth, apiLimiter, (req, res) => {
  const db = getDb();
  const row = db.prepare('SELECT id, original_name, size_bytes, extracted_text, metadata_json, created_at FROM uploaded_files WHERE id = ? AND user_id = ?').get(
    req.params.id,
    req.authUser!.id
  );
  if (!row) {
    res.status(404).json({ error: 'File not found.', code: 'NOT_FOUND' });
    return;
  }
  res.json({ file: row });
});

router.get('/projects', requireAuth, apiLimiter, (req, res) => {
  const db = getDb();
  const projects = db.prepare('SELECT id, name, description, created_at, updated_at FROM projects WHERE user_id = ?').all(req.authUser!.id);
  res.json({ projects });
});

router.post('/projects', requireAuth, apiLimiter, (req, res) => {
  const db = getDb();
  const name = String(req.body?.name || '').trim().slice(0, 120);
  if (!name) {
    res.status(400).json({ error: 'name is required.', code: 'VALIDATION_ERROR' });
    return;
  }
  const id = crypto.randomUUID();
  db.prepare('INSERT INTO projects (id, user_id, name, description, instructions) VALUES (?, ?, ?, ?, ?)').run(
    id,
    req.authUser!.id,
    name,
    String(req.body?.description || ''),
    String(req.body?.instructions || '')
  );
  res.status(201).json({ id, name });
});

router.post('/images/generate', requireAuth, apiLimiter, async (req, res) => {
  const aiVersion = String(req.body?.aiVersion || 'moonpro-1.0.1');
  const check = validateSelectableAiVersion(aiVersion);
  if (!check.valid || !check.entry.capabilities.image_generation) {
    res.status(403).json({
      error: !check.valid ? check.error : 'Image generation requires MoonPro 1.0.1.',
      code: 'VERSION_NOT_SUPPORTED',
    });
    return;
  }
  const prompt = String(req.body?.prompt || '').trim();
  if (!prompt) {
    res.status(400).json({ error: 'prompt is required.', code: 'VALIDATION_ERROR' });
    return;
  }
  try {
    const { enqueueImageGenerationJob, getImageGenerationCapabilities } = await import('../../services/image-generation/index.ts');
    const cap = await getImageGenerationCapabilities();
    if (!cap.available) {
      res.status(503).json({ error: cap.reason, code: cap.status.toUpperCase() });
      return;
    }
    const job = enqueueImageGenerationJob(req.authUser!.id, { ...req.body, prompt });
    res.status(202).json({ job });
  } catch (err) {
    res.status(503).json({ error: err instanceof Error ? err.message : 'Image generation unavailable.', code: 'SERVICE_UNAVAILABLE' });
  }
});

router.post('/videos/generate', requireAuth, apiLimiter, async (req, res) => {
  const aiVersion = String(req.body?.aiVersion || 'moonpro-1.0.1');
  const check = validateSelectableAiVersion(aiVersion);
  if (!check.valid || !check.entry.capabilities.video_generation) {
    res.status(403).json({
      error: !check.valid ? check.error : 'Video generation requires MoonPro 1.0.1.',
      code: 'VERSION_NOT_SUPPORTED',
    });
    return;
  }
  const prompt = String(req.body?.prompt || '').trim();
  if (!prompt) {
    res.status(400).json({ error: 'prompt is required.', code: 'VALIDATION_ERROR' });
    return;
  }
  try {
    const { enqueueVideoGenerationJob, getVideoGenerationCapabilities, validateVideoDurationSeconds } = await import(
      '../../services/video-generation/index.ts'
    );
    const durCheck = validateVideoDurationSeconds(req.body?.durationSeconds);
    if (!durCheck.valid) {
      res.status(400).json({ error: durCheck.error, code: durCheck.code || 'INVALID_VIDEO_DURATION' });
      return;
    }
    const cap = await getVideoGenerationCapabilities();
    if (!cap.available) {
      res.status(503).json({ error: cap.reason, code: cap.status.toUpperCase() });
      return;
    }
    const job = enqueueVideoGenerationJob(req.authUser!.id, {
      ...req.body,
      prompt,
      durationSeconds: durCheck.durationSeconds,
    });
    res.status(202).json({ job });
  } catch (err) {
    res.status(503).json({ error: err instanceof Error ? err.message : 'Video generation unavailable.', code: 'SERVICE_UNAVAILABLE' });
  }
});

router.post('/audio/transcribe', requireAuth, apiLimiter, async (_req, res) => {
  try {
    await transcribeAudioLocally('');
  } catch (err) {
    res.status(503).json({ error: err instanceof Error ? err.message : 'Speech recognition unavailable.', code: 'SERVICE_UNAVAILABLE' });
  }
});

router.post('/audio/synthesize', requireAuth, apiLimiter, async (req, res) => {
  try {
    await synthesizeSpeechLocally(String(req.body?.text || ''));
  } catch (err) {
    res.status(503).json({ error: err instanceof Error ? err.message : 'Speech synthesis unavailable.', code: 'SERVICE_UNAVAILABLE' });
  }
});

router.get('/jobs/:id', requireAuth, apiLimiter, (req, res) => {
  const job = getJob(req.params.id, req.authUser!.id);
  if (!job) {
    res.status(404).json({ error: 'Job not found.', code: 'NOT_FOUND' });
    return;
  }
  res.json({ job });
});

export default router;

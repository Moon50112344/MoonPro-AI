import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Router } from 'express';
import multer from 'multer';
import { compareDocuments, processUploadedDocument } from '../../services/document-processing/index.ts';
import {
  buildGeneratedFilePreview,
  generateDownloadableFile,
  generateProjectBundle,
  isSupportedGenFormat,
  type SupportedGenFormat,
} from '../../services/file-generation/index.ts';
import { getConfig, PATHS } from '../config/env.ts';
import { getDb } from '../database/db.ts';
import { requireAuth } from '../middleware/authMiddleware.ts';
import { resolveSafePath, sanitizeFilename } from '../security/auth.ts';

const router = Router();
router.use(requireAuth);

const ALLOWED_EXTENSIONS = new Set([
  '.txt', '.md', '.markdown', '.pdf', '.docx', '.xlsx', '.xls', '.csv', '.json',
  '.html', '.htm', '.css', '.js', '.ts', '.tsx', '.jsx', '.py', '.java', '.kt',
  '.c', '.cpp', '.h', '.hpp', '.php', '.sql', '.xml', '.yaml', '.yml',
  '.png', '.jpg', '.jpeg', '.webp', '.gif',
  '.mp3', '.wav', '.ogg', '.m4a', '.webm',
  '.mp4', '.mov', '.mkv',
]);

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    fs.mkdirSync(PATHS.uploadsDir, { recursive: true });
    cb(null, PATHS.uploadsDir);
  },
  filename: (_req, file, cb) => {
    const clean = sanitizeFilename(file.originalname);
    cb(null, `${crypto.randomUUID()}_${clean}`);
  },
});

const upload = multer({
  storage,
  limits: {
    fileSize: getConfig().maxUploadBytes,
    files: 10,
  },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (!ALLOWED_EXTENSIONS.has(ext)) {
      cb(new Error(`UNSUPPORTED_FILE: Extension "${ext || 'none'}" is not permitted.`));
      return;
    }
    cb(null, true);
  },
});

router.get('/', (req, res) => {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT id, original_name, mime_type, size_bytes, metadata_json, project_id, conversation_id, created_at,
              substr(COALESCE(extracted_text, ''), 1, 300) as preview
       FROM uploaded_files
       WHERE user_id = ?
       ORDER BY created_at DESC
       LIMIT 150`
    )
    .all(req.authUser!.id) as Array<Record<string, unknown>>;

  res.json({
    files: rows.map((r) => ({
      id: String(r.id),
      originalName: String(r.original_name),
      mimeType: String(r.mime_type),
      sizeBytes: Number(r.size_bytes),
      metadata: JSON.parse(String(r.metadata_json || '{}')),
      projectId: r.project_id ? String(r.project_id) : null,
      conversationId: r.conversation_id ? String(r.conversation_id) : null,
      preview: String(r.preview || ''),
      createdAt: String(r.created_at),
    })),
  });
});

router.post('/upload', (req, res) => {
  upload.array('files', 10)(req, res, async (err) => {
    if (err) {
      const msg = err instanceof Error ? err.message : 'File upload failed.';
      const code = msg.includes('File too large') ? 'FILE_TOO_LARGE' : 'UPLOAD_ERROR';
      res.status(400).json({ error: msg, code });
      return;
    }

    const uploaded = (req.files as Express.Multer.File[]) || [];
    if (uploaded.length === 0) {
      res.status(400).json({ error: 'No files were attached.', code: 'INVALID_FILE' });
      return;
    }

    const db = getDb();
    const projectId = req.body?.projectId ? String(req.body.projectId) : null;
    const conversationId = req.body?.conversationId ? String(req.body.conversationId) : null;
    const results: Array<Record<string, unknown>> = [];

    for (const file of uploaded) {
      const fileId = crypto.randomUUID();
      const processed = await processUploadedDocument(file.path, file.originalname);

      db.prepare(`
        INSERT INTO uploaded_files (id, user_id, conversation_id, project_id, original_name, stored_name, storage_path, mime_type, size_bytes, extracted_text, metadata_json)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        fileId,
        req.authUser!.id,
        conversationId,
        projectId,
        sanitizeFilename(file.originalname),
        file.filename,
        file.path,
        file.mimetype || 'application/octet-stream',
        file.size,
        processed.extractedText,
        JSON.stringify(processed.metadata)
      );

      if (projectId) {
        const ownedProj = db
          .prepare('SELECT id FROM projects WHERE id = ? AND user_id = ?')
          .get(projectId, req.authUser!.id);
        if (ownedProj) {
          db.prepare('INSERT OR IGNORE INTO project_files (id, project_id, file_id) VALUES (?, ?, ?)').run(
            crypto.randomUUID(),
            projectId,
            fileId
          );
        }
      }

      results.push({
        id: fileId,
        originalName: sanitizeFilename(file.originalname),
        mimeType: file.mimetype,
        sizeBytes: file.size,
        metadata: processed.metadata,
        extractedPreview: processed.extractedText.slice(0, 600),
      });
    }

    res.status(201).json({ files: results });
  });
});

router.get('/generated/list', (req, res) => {
  const db = getDb();
  const rows = db
    .prepare('SELECT * FROM generated_assets WHERE user_id = ? ORDER BY created_at DESC LIMIT 100')
    .all(req.authUser!.id) as Array<Record<string, unknown>>;

  res.json({
    assets: rows.map((r) => ({
      id: String(r.id),
      fileName: String(r.file_name),
      format: String(r.format),
      assetType: String(r.asset_type),
      mimeType: String(r.mime_type),
      sizeBytes: Number(r.size_bytes),
      downloadUrl: `/api/files/generated/${r.id}/download`,
      previewUrl: `/api/files/generated/${r.id}/preview`,
      status: 'generated',
      createdAt: String(r.created_at),
    })),
  });
});

router.post('/generate', async (req, res) => {
  try {
    const { fileName, format, content, conversationId } = req.body || {};
    if (!fileName || !format || content === undefined) {
      res.status(400).json({ error: 'fileName, format, and content are required.', code: 'VALIDATION_ERROR' });
      return;
    }

    const fmt = String(format).toLowerCase();
    if (!isSupportedGenFormat(fmt)) {
      res.status(400).json({ error: `Unsupported file generation format: ${format}`, code: 'UNSUPPORTED_FORMAT' });
      return;
    }

    const asset = await generateDownloadableFile({
      userId: req.authUser!.id,
      conversationId: conversationId ? String(conversationId) : null,
      fileName: String(fileName),
      format: fmt as SupportedGenFormat,
      content,
    });

    res.status(201).json({ asset });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'File generation failed.',
      code: 'GENERATION_ERROR',
    });
  }
});

router.post('/generate-project', async (req, res) => {
  try {
    const { projectName, files, conversationId } = req.body || {};
    if (!projectName || !Array.isArray(files) || files.length === 0) {
      res.status(400).json({ error: 'projectName and non-empty files array are required.', code: 'VALIDATION_ERROR' });
      return;
    }

    const bundle = await generateProjectBundle({
      userId: req.authUser!.id,
      conversationId: conversationId ? String(conversationId) : null,
      projectName: String(projectName),
      files,
    });

    res.status(201).json(bundle);
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Project bundle generation failed.',
      code: 'GENERATION_ERROR',
    });
  }
});

router.get('/generated/:id/preview', async (req, res) => {
  const db = getDb();
  const row = db
    .prepare('SELECT * FROM generated_assets WHERE id = ? AND user_id = ?')
    .get(req.params.id, req.authUser!.id) as
    | {
        id: string;
        file_name: string;
        format: string;
        mime_type: string;
        size_bytes: number;
        storage_path: string;
        created_at: string;
      }
    | undefined;

  if (!row) {
    res.status(404).json({ error: 'Generated file not found.', code: 'NOT_FOUND' });
    return;
  }

  try {
    resolveSafePath(PATHS.storageDir, path.relative(PATHS.storageDir, row.storage_path));
  } catch {
    res.status(403).json({ error: 'Invalid storage path.', code: 'PERMISSION_DENIED' });
    return;
  }

  if (!fs.existsSync(row.storage_path)) {
    res.status(404).json({ error: 'Generated file no longer exists on disk.', code: 'FILE_MISSING' });
    return;
  }

  try {
    const preview = await buildGeneratedFilePreview(row);
    res.json({ preview });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Unable to build file preview.',
      code: 'PREVIEW_ERROR',
    });
  }
});

router.get('/generated/:id/download', (req, res) => {
  const db = getDb();
  const row = db
    .prepare('SELECT * FROM generated_assets WHERE id = ? AND user_id = ?')
    .get(req.params.id, req.authUser!.id) as Record<string, unknown> | undefined;

  if (!row) {
    res.status(404).json({ error: 'Generated file not found.', code: 'NOT_FOUND' });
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
    res.status(404).json({ error: 'Generated file no longer exists on disk.', code: 'FILE_MISSING' });
    return;
  }

  const safeName = sanitizeFilename(String(row.file_name));
  const mime = String(row.mime_type);
  const inlinePdf = req.query.inline === '1' && mime === 'application/pdf';
  res.setHeader('Content-Type', mime);
  res.setHeader('Content-Disposition', `${inlinePdf ? 'inline' : 'attachment'}; filename="${safeName}"`);
  fs.createReadStream(filePath).pipe(res);
});

router.post('/compare', (req, res) => {
  const db = getDb();
  const { fileAId, fileBId } = req.body || {};
  const fileA = db
    .prepare('SELECT original_name, extracted_text FROM uploaded_files WHERE id = ? AND user_id = ?')
    .get(String(fileAId), req.authUser!.id) as { original_name: string; extracted_text: string | null } | undefined;
  const fileB = db
    .prepare('SELECT original_name, extracted_text FROM uploaded_files WHERE id = ? AND user_id = ?')
    .get(String(fileBId), req.authUser!.id) as { original_name: string; extracted_text: string | null } | undefined;

  if (!fileA || !fileB) {
    res.status(404).json({ error: 'One or both files were not found.', code: 'NOT_FOUND' });
    return;
  }

  const diff = compareDocuments(
    { name: fileA.original_name, text: fileA.extracted_text || '' },
    { name: fileB.original_name, text: fileB.extracted_text || '' }
  );
  res.json({ comparison: diff });
});

router.get('/:id', (req, res) => {
  const db = getDb();
  const row = db
    .prepare('SELECT * FROM uploaded_files WHERE id = ? AND user_id = ?')
    .get(req.params.id, req.authUser!.id) as Record<string, unknown> | undefined;
  if (!row) {
    res.status(404).json({ error: 'File not found.', code: 'NOT_FOUND' });
    return;
  }
  res.json({
    file: {
      id: String(row.id),
      originalName: String(row.original_name),
      mimeType: String(row.mime_type),
      sizeBytes: Number(row.size_bytes),
      extractedText: String(row.extracted_text || ''),
      metadata: JSON.parse(String(row.metadata_json || '{}')),
      createdAt: String(row.created_at),
    },
  });
});

router.delete('/:id', (req, res) => {
  const db = getDb();
  const row = db
    .prepare('SELECT storage_path FROM uploaded_files WHERE id = ? AND user_id = ?')
    .get(req.params.id, req.authUser!.id) as { storage_path: string } | undefined;
  if (!row) {
    res.status(404).json({ error: 'File not found.', code: 'NOT_FOUND' });
    return;
  }
  db.prepare('DELETE FROM uploaded_files WHERE id = ? AND user_id = ?').run(req.params.id, req.authUser!.id);
  try {
    if (fs.existsSync(row.storage_path)) fs.unlinkSync(row.storage_path);
  } catch {
    // ignore unlink failure
  }
  res.json({ ok: true });
});

export default router;

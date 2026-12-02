import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Document, Packer, Paragraph, TextRun } from 'docx';
import JSZip from 'jszip';
import PDFDocument from 'pdfkit';
import * as XLSX from 'xlsx';
import { PATHS } from '../../backend/config/env.ts';
import { getDb } from '../../backend/database/db.ts';
import { sanitizeFilename } from '../../backend/security/auth.ts';

export type SupportedGenFormat =
  | 'txt'
  | 'md'
  | 'pdf'
  | 'docx'
  | 'xlsx'
  | 'csv'
  | 'json'
  | 'html'
  | 'css'
  | 'js'
  | 'zip';

const MIME_BY_FORMAT: Record<SupportedGenFormat, string> = {
  txt: 'text/plain; charset=utf-8',
  md: 'text/markdown; charset=utf-8',
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  csv: 'text/csv; charset=utf-8',
  json: 'application/json; charset=utf-8',
  html: 'text/html; charset=utf-8',
  css: 'text/css; charset=utf-8',
  js: 'application/javascript; charset=utf-8',
  zip: 'application/zip',
};

export interface GeneratedAssetRecord {
  id: string;
  fileName: string;
  format: SupportedGenFormat;
  mimeType: string;
  sizeBytes: number;
  downloadUrl: string;
  createdAt: string;
}

export async function generateDownloadableFile(options: {
  userId: string;
  conversationId?: string | null;
  fileName: string;
  format: SupportedGenFormat;
  content: string | Array<Record<string, unknown>>;
}): Promise<GeneratedAssetRecord> {
  const fmt = options.format.toLowerCase() as SupportedGenFormat;
  if (!MIME_BY_FORMAT[fmt]) {
    throw new Error(`Unsupported file generation format: ${options.format}`);
  }

  fs.mkdirSync(PATHS.generatedFilesDir, { recursive: true });
  const cleanBase = sanitizeFilename(options.fileName).replace(/\.[^.]+$/, '') || 'moonpro-output';
  const finalName = `${cleanBase}.${fmt}`;
  const assetId = crypto.randomUUID();
  const storagePath = path.join(PATHS.generatedFilesDir, `${assetId}_${finalName}`);

  if (fmt === 'pdf') {
    const text = typeof options.content === 'string' ? options.content : JSON.stringify(options.content, null, 2);
    await new Promise<void>((resolve, reject) => {
      const doc = new PDFDocument({ margin: 50 });
      const stream = fs.createWriteStream(storagePath);
      doc.pipe(stream);
      doc.fontSize(16).text(cleanBase, { underline: true });
      doc.moveDown();
      doc.fontSize(11).text(text, { align: 'left', lineGap: 3 });
      doc.end();
      stream.on('finish', resolve);
      stream.on('error', reject);
    });
  } else if (fmt === 'docx') {
    const text = typeof options.content === 'string' ? options.content : JSON.stringify(options.content, null, 2);
    const paragraphs = text.split(/\r?\n/).map(
      (line) =>
        new Paragraph({
          children: [new TextRun(line)],
        })
    );
    const doc = new Document({
      sections: [{ children: paragraphs }],
    });
    const buffer = await Packer.toBuffer(doc);
    fs.writeFileSync(storagePath, buffer);
  } else if (fmt === 'xlsx') {
    const rows = Array.isArray(options.content)
      ? options.content
      : String(options.content)
          .split(/\r?\n/)
          .filter(Boolean)
          .map((line, idx) => ({ Row: idx + 1, Value: line }));
    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.json_to_sheet(rows);
    XLSX.utils.book_append_sheet(wb, ws, 'Sheet1');
    XLSX.writeFile(wb, storagePath);
  } else if (fmt === 'csv') {
    if (Array.isArray(options.content)) {
      const ws = XLSX.utils.json_to_sheet(options.content);
      const csv = XLSX.utils.sheet_to_csv(ws);
      fs.writeFileSync(storagePath, csv, 'utf8');
    } else {
      fs.writeFileSync(storagePath, String(options.content), 'utf8');
    }
  } else if (fmt === 'zip') {
    const zip = new JSZip();
    if (typeof options.content === 'string') {
      zip.file(`${cleanBase}.txt`, options.content);
    } else if (Array.isArray(options.content)) {
      zip.file(`${cleanBase}.json`, JSON.stringify(options.content, null, 2));
    }
    const buf = await zip.generateAsync({ type: 'nodebuffer' });
    fs.writeFileSync(storagePath, buf);
  } else {
    const text = typeof options.content === 'string' ? options.content : JSON.stringify(options.content, null, 2);
    fs.writeFileSync(storagePath, text, 'utf8');
  }

  const stats = fs.statSync(storagePath);
  const db = getDb();
  const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();

  db.prepare(`
    INSERT INTO generated_assets (id, user_id, conversation_id, asset_type, file_name, format, storage_path, mime_type, size_bytes, expires_at)
    VALUES (?, ?, ?, 'file', ?, ?, ?, ?, ?, ?)
  `).run(
    assetId,
    options.userId,
    options.conversationId || null,
    finalName,
    fmt,
    storagePath,
    MIME_BY_FORMAT[fmt],
    stats.size,
    expiresAt
  );

  return {
    id: assetId,
    fileName: finalName,
    format: fmt,
    mimeType: MIME_BY_FORMAT[fmt],
    sizeBytes: stats.size,
    downloadUrl: `/api/files/generated/${assetId}/download`,
    createdAt: new Date().toISOString(),
  };
}

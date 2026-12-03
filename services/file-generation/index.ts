import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Document, HeadingLevel, Packer, Paragraph, TextRun } from 'docx';
import JSZip from 'jszip';
import mammoth from 'mammoth';
import PDFDocument from 'pdfkit';
import { PDFParse } from 'pdf-parse';
import * as XLSX from 'xlsx';
import { PATHS, ensureRuntimeDirectories } from '../../backend/config/env.ts';
import { getDb } from '../../backend/database/db.ts';
import { sanitizeFilename } from '../../backend/security/auth.ts';

export type SupportedGenFormat =
  | 'py'
  | 'js'
  | 'ts'
  | 'html'
  | 'css'
  | 'java'
  | 'kt'
  | 'c'
  | 'cpp'
  | 'php'
  | 'sql'
  | 'sh'
  | 'cmd'
  | 'bat'
  | 'json'
  | 'xml'
  | 'yaml'
  | 'yml'
  | 'txt'
  | 'md'
  | 'pdf'
  | 'docx'
  | 'rtf'
  | 'csv'
  | 'xlsx'
  | 'zip';

export const MIME_BY_FORMAT: Record<SupportedGenFormat, string> = {
  py: 'text/x-python; charset=utf-8',
  js: 'application/javascript; charset=utf-8',
  ts: 'text/typescript; charset=utf-8',
  html: 'text/html; charset=utf-8',
  css: 'text/css; charset=utf-8',
  java: 'text/x-java-source; charset=utf-8',
  kt: 'text/x-kotlin; charset=utf-8',
  c: 'text/x-c; charset=utf-8',
  cpp: 'text/x-c++; charset=utf-8',
  php: 'application/x-httpd-php; charset=utf-8',
  sql: 'application/sql; charset=utf-8',
  sh: 'application/x-sh; charset=utf-8',
  cmd: 'text/plain; charset=utf-8',
  bat: 'text/plain; charset=utf-8',
  json: 'application/json; charset=utf-8',
  xml: 'application/xml; charset=utf-8',
  yaml: 'application/yaml; charset=utf-8',
  yml: 'application/yaml; charset=utf-8',
  txt: 'text/plain; charset=utf-8',
  md: 'text/markdown; charset=utf-8',
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  rtf: 'application/rtf',
  csv: 'text/csv; charset=utf-8',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  zip: 'application/zip',
};

const CODE_TEXT_FORMATS = new Set<SupportedGenFormat>([
  'py', 'js', 'ts', 'html', 'css', 'java', 'kt', 'c', 'cpp', 'php', 'sql', 'sh', 'cmd', 'bat', 'json', 'xml', 'yaml', 'yml', 'txt', 'md',
]);

export interface GeneratedAssetRecord {
  id: string;
  fileName: string;
  format: SupportedGenFormat;
  mimeType: string;
  sizeBytes: number;
  downloadUrl: string;
  previewUrl: string;
  createdAt: string;
  status: 'generated';
}

export interface ProjectBundleFileInput {
  relativePath: string;
  content: string | Array<Record<string, unknown>>;
  format?: SupportedGenFormat;
}

export interface GeneratedFilePreview {
  id: string;
  fileName: string;
  format: string;
  mimeType: string;
  sizeBytes: number;
  previewKind: 'text' | 'table' | 'archive' | 'pdf' | 'binary';
  textContent?: string;
  sheetPreview?: { sheetName: string; rows: Array<Record<string, unknown>> };
  archiveEntries?: Array<{ path: string; compressedSize: number; uncompressedSize: number; isDir: boolean }>;
  createdAt: string;
}

export function isSupportedGenFormat(fmt: string): fmt is SupportedGenFormat {
  return Object.prototype.hasOwnProperty.call(MIME_BY_FORMAT, fmt.toLowerCase());
}

export function inferFormatFromFileName(fileName: string, fallback: SupportedGenFormat = 'txt'): SupportedGenFormat {
  const ext = path.extname(fileName || '').replace(/^\./, '').toLowerCase();
  if (isSupportedGenFormat(ext)) return ext;
  return fallback;
}

export function stripMarkdownCodeFence(raw: string): string {
  const trimmed = raw.trim();
  const match = trimmed.match(/^```[a-zA-Z0-9_+-]*\r?\n([\s\S]*?)\r?\n```\s*$/);
  if (match?.[1] !== undefined) {
    return match[1].trim() + '\n';
  }
  return trimmed;
}

function escapeRtf(text: string): string {
  return text
    .replace(/\\/g, '\\\\')
    .replace(/\{/g, '\\{')
    .replace(/\}/g, '\\}')
    .replace(/[^\x00-\x7F]/g, (ch) => `\\u${ch.charCodeAt(0)}?`);
}

function buildRtfDocument(title: string, body: string): string {
  const lines = body.split(/\r?\n/);
  const rtfLines = [
    '{\\rtf1\\ansi\\deff0',
    '{\\fonttbl{\\f0 Arial;}{\\f1 Courier New;}}',
    `\\fs28\\b ${escapeRtf(title)}\\b0\\par\\par`,
    ...lines.map((line) => `\\fs22 ${escapeRtf(line)}\\par`),
    '}',
  ];
  return rtfLines.join('\n');
}

function renderFormattedPdfContent(doc: PDFKit.PDFDocument, title: string, text: string): void {
  doc.font('Helvetica-Bold').fontSize(18).fillColor('#111827').text(title);
  doc.moveDown(0.5);
  doc.moveTo(50, doc.y).lineTo(545, doc.y).strokeColor('#cbd5e1').lineWidth(0.75).stroke();
  doc.moveDown(0.75);

  const lines = text.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trimEnd();
    if (!line.trim()) {
      doc.moveDown(0.45);
      continue;
    }
    if (line.startsWith('### ')) {
      doc.moveDown(0.35);
      doc.font('Helvetica-Bold').fontSize(12).fillColor('#1e3a8a').text(line.slice(4));
      doc.moveDown(0.2);
    } else if (line.startsWith('## ')) {
      doc.moveDown(0.45);
      doc.font('Helvetica-Bold').fontSize(13.5).fillColor('#0f172a').text(line.slice(3));
      doc.moveDown(0.25);
    } else if (line.startsWith('# ')) {
      doc.moveDown(0.5);
      doc.font('Helvetica-Bold').fontSize(15).fillColor('#0f172a').text(line.slice(2));
      doc.moveDown(0.3);
    } else if (/^[-*]\s+/.test(line)) {
      doc.font('Helvetica').fontSize(10.5).fillColor('#1f2937').text(`•  ${line.replace(/^[-*]\s+/, '')}`, {
        indent: 12,
        lineGap: 2.5,
      });
    } else {
      doc.font('Helvetica').fontSize(10.5).fillColor('#1f2937').text(line, {
        align: 'left',
        lineGap: 3,
      });
    }
  }
}

export function validateGeneratedContent(format: SupportedGenFormat, filePath: string, rawText?: string): void {
  if (!fs.existsSync(filePath)) {
    throw new Error('Generated file could not be written to storage.');
  }
  const st = fs.statSync(filePath);
  if (!st.isFile() || st.size === 0) {
    throw new Error(`Generated ${format.toUpperCase()} file is empty.`);
  }

  if (format === 'json' && rawText !== undefined) {
    JSON.parse(rawText);
  } else if (format === 'html' && rawText !== undefined) {
    if (!/<[a-z][\s\S]*>/i.test(rawText)) {
      throw new Error('Generated HTML content is missing valid markup tags.');
    }
  } else if (format === 'pdf') {
    const header = Buffer.alloc(4);
    const fd = fs.openSync(filePath, 'r');
    try {
      fs.readSync(fd, header, 0, 4, 0);
    } finally {
      fs.closeSync(fd);
    }
    if (header.toString('ascii') !== '%PDF') {
      throw new Error('Generated PDF failed binary header validation.');
    }
  } else if ((format === 'docx' || format === 'xlsx' || format === 'zip') && st.size < 4) {
    throw new Error(`Generated ${format.toUpperCase()} archive failed validation.`);
  } else if (format === 'py') {
    // Verify Python syntax safely using py_compile in temp dir without executing user code
    try {
      const pyCacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'moonpro-pychk-'));
      try {
        execFileSync('python3', ['-m', 'py_compile', filePath], {
          timeout: 4000,
          env: { PATH: '/usr/bin:/bin', PYTHONPYCACHEPREFIX: pyCacheDir },
        });
      } finally {
        fs.rmSync(pyCacheDir, { recursive: true, force: true });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Python syntax validation failed';
      if (!msg.includes('ENOENT')) {
        throw new Error(`Generated Python file contains a syntax error: ${msg.slice(0, 220)}`);
      }
    }
  }
}

async function writeFormattedFile(
  storagePath: string,
  cleanBase: string,
  fmt: SupportedGenFormat,
  content: string | Array<Record<string, unknown>>
): Promise<string | undefined> {
  if (fmt === 'pdf') {
    const text = typeof content === 'string' ? content : JSON.stringify(content, null, 2);
    await new Promise<void>((resolve, reject) => {
      const doc = new PDFDocument({ margin: 50 });
      const stream = fs.createWriteStream(storagePath);
      doc.pipe(stream);
      renderFormattedPdfContent(doc, cleanBase, text);
      doc.end();
      stream.on('finish', resolve);
      stream.on('error', reject);
    });
    return text;
  }

  if (fmt === 'docx') {
    const text = typeof content === 'string' ? content : JSON.stringify(content, null, 2);
    const paragraphs = text.split(/\r?\n/).map((line) => {
      if (line.startsWith('# ')) {
        return new Paragraph({ text: line.slice(2), heading: HeadingLevel.HEADING_1 });
      }
      if (line.startsWith('## ')) {
        return new Paragraph({ text: line.slice(3), heading: HeadingLevel.HEADING_2 });
      }
      if (line.startsWith('### ')) {
        return new Paragraph({ text: line.slice(4), heading: HeadingLevel.HEADING_3 });
      }
      return new Paragraph({ children: [new TextRun(line)] });
    });
    const doc = new Document({
      sections: [{ children: paragraphs }],
    });
    const buffer = await Packer.toBuffer(doc);
    fs.writeFileSync(storagePath, buffer);
    return text;
  }

  if (fmt === 'rtf') {
    const text = typeof content === 'string' ? content : JSON.stringify(content, null, 2);
    const rtf = buildRtfDocument(cleanBase, text);
    fs.writeFileSync(storagePath, rtf, 'utf8');
    return text;
  }

  if (fmt === 'xlsx') {
    const rows = Array.isArray(content)
      ? content
      : String(content)
          .split(/\r?\n/)
          .filter(Boolean)
          .map((line, idx) => ({ Row: idx + 1, Value: line }));
    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.json_to_sheet(rows);
    XLSX.utils.book_append_sheet(wb, ws, 'Sheet1');
    XLSX.writeFile(wb, storagePath);
    return undefined;
  }

  if (fmt === 'csv') {
    if (Array.isArray(content)) {
      const ws = XLSX.utils.json_to_sheet(content);
      const csv = XLSX.utils.sheet_to_csv(ws);
      fs.writeFileSync(storagePath, csv, 'utf8');
      return csv;
    }
    const clean = stripMarkdownCodeFence(String(content));
    fs.writeFileSync(storagePath, clean, 'utf8');
    return clean;
  }

  if (fmt === 'zip') {
    const zip = new JSZip();
    if (typeof content === 'string') {
      zip.file(`${cleanBase}.txt`, content);
    } else if (Array.isArray(content)) {
      zip.file(`${cleanBase}.json`, JSON.stringify(content, null, 2));
    }
    const buf = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
    fs.writeFileSync(storagePath, buf);
    return undefined;
  }

  if (fmt === 'json') {
    const raw =
      typeof content === 'string' ? stripMarkdownCodeFence(content) : JSON.stringify(content, null, 2);
    const parsed = JSON.parse(raw);
    const pretty = JSON.stringify(parsed, null, 2) + '\n';
    fs.writeFileSync(storagePath, pretty, 'utf8');
    return pretty;
  }

  let text = typeof content === 'string' ? content : JSON.stringify(content, null, 2);
  if (CODE_TEXT_FORMATS.has(fmt) && fmt !== 'md' && fmt !== 'txt') {
    text = stripMarkdownCodeFence(text);
  }
  if (fmt === 'cmd' || fmt === 'bat') {
    text = text.replace(/\r?\n/g, '\r\n');
  }
  fs.writeFileSync(storagePath, text, 'utf8');
  return text;
}

function registerGeneratedAsset(options: {
  assetId: string;
  userId: string;
  conversationId?: string | null;
  finalName: string;
  format: SupportedGenFormat;
  storagePath: string;
  sizeBytes: number;
  metadata?: Record<string, unknown>;
}): GeneratedAssetRecord {
  const db = getDb();
  const createdAt = new Date().toISOString();
  db.prepare(`
    INSERT INTO generated_assets (id, user_id, conversation_id, asset_type, file_name, format, storage_path, mime_type, size_bytes, metadata_json, created_at)
    VALUES (?, ?, ?, 'file', ?, ?, ?, ?, ?, ?, datetime('now'))
  `).run(
    options.assetId,
    options.userId,
    options.conversationId || null,
    options.finalName,
    options.format,
    options.storagePath,
    MIME_BY_FORMAT[options.format],
    options.sizeBytes,
    JSON.stringify(options.metadata || {})
  );

  return {
    id: options.assetId,
    fileName: options.finalName,
    format: options.format,
    mimeType: MIME_BY_FORMAT[options.format],
    sizeBytes: options.sizeBytes,
    downloadUrl: `/api/files/generated/${options.assetId}/download`,
    previewUrl: `/api/files/generated/${options.assetId}/preview`,
    createdAt,
    status: 'generated',
  };
}

export async function generateDownloadableFile(options: {
  userId: string;
  conversationId?: string | null;
  fileName: string;
  format: SupportedGenFormat;
  content: string | Array<Record<string, unknown>>;
}): Promise<GeneratedAssetRecord> {
  const fmt = options.format.toLowerCase() as SupportedGenFormat;
  if (!isSupportedGenFormat(fmt)) {
    throw new Error(`Unsupported file generation format: ${options.format}`);
  }

  ensureRuntimeDirectories();
  const cleanBase = sanitizeFilename(options.fileName).replace(/\.[^.]+$/, '') || 'moonpro-output';
  const finalName = `${cleanBase}.${fmt}`;
  const assetId = crypto.randomUUID();
  const storagePath = path.join(PATHS.generatedFilesDir, `${assetId}_${finalName}`);

  try {
    const writtenText = await writeFormattedFile(storagePath, cleanBase, fmt, options.content);
    validateGeneratedContent(fmt, storagePath, writtenText);
  } catch (err) {
    fs.rmSync(storagePath, { force: true });
    throw err;
  }

  const stats = fs.statSync(storagePath);
  return registerGeneratedAsset({
    assetId,
    userId: options.userId,
    conversationId: options.conversationId,
    finalName,
    format: fmt,
    storagePath,
    sizeBytes: stats.size,
  });
}

function sanitizeRelativeBundlePath(rawPath: string): string {
  const normalized = rawPath.replace(/\\/g, '/').replace(/^\/+/, '');
  const parts = normalized
    .split('/')
    .map((p) => p.trim())
    .filter((p) => p && p !== '.' && p !== '..')
    .map((p) => sanitizeFilename(p));
  if (parts.length === 0) {
    throw new Error(`Invalid project file path "${rawPath}".`);
  }
  return parts.join('/');
}

export async function generateProjectBundle(options: {
  userId: string;
  conversationId?: string | null;
  projectName: string;
  files: ProjectBundleFileInput[];
}): Promise<{ files: GeneratedAssetRecord[]; archive: GeneratedAssetRecord }> {
  if (!Array.isArray(options.files) || options.files.length === 0) {
    throw new Error('At least one project file is required.');
  }

  ensureRuntimeDirectories();
  const cleanProject =
    sanitizeFilename(options.projectName || 'moonpro-project')
      .replace(/\.zip$/i, '')
      .replace(/\s+/g, '-') || 'moonpro-project';

  const zip = new JSZip();
  const createdFiles: GeneratedAssetRecord[] = [];
  const createdPaths: string[] = [];
  const bundleFolder = zip.folder(cleanProject)!;

  try {
    for (const item of options.files) {
      const relPath = sanitizeRelativeBundlePath(item.relativePath);
      const baseName = path.basename(relPath);
      const fmt = item.format || inferFormatFromFileName(baseName, 'txt');
      const cleanBase = baseName.replace(/\.[^.]+$/, '') || 'file';
      const finalName = `${cleanBase}.${fmt}`;
      const assetId = crypto.randomUUID();
      const storagePath = path.join(PATHS.generatedFilesDir, `${assetId}_${finalName}`);
      createdPaths.push(storagePath);

      const writtenText = await writeFormattedFile(storagePath, cleanBase, fmt, item.content);
      validateGeneratedContent(fmt, storagePath, writtenText);

      const fileBytes = fs.readFileSync(storagePath);
      bundleFolder.file(relPath, fileBytes);

      const record = registerGeneratedAsset({
        assetId,
        userId: options.userId,
        conversationId: options.conversationId,
        finalName,
        format: fmt,
        storagePath,
        sizeBytes: fileBytes.length,
        metadata: { projectBundle: cleanProject, relativePath: relPath },
      });
      createdFiles.push(record);
    }

    const zipId = crypto.randomUUID();
    const zipName = `${cleanProject}.zip`;
    const zipPath = path.join(PATHS.generatedFilesDir, `${zipId}_${zipName}`);
    createdPaths.push(zipPath);
    const zipBuf = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
    fs.writeFileSync(zipPath, zipBuf);
    validateGeneratedContent('zip', zipPath);

    const archive = registerGeneratedAsset({
      assetId: zipId,
      userId: options.userId,
      conversationId: options.conversationId,
      finalName: zipName,
      format: 'zip',
      storagePath: zipPath,
      sizeBytes: zipBuf.length,
      metadata: {
        bundledFiles: createdFiles.map((f) => f.fileName),
        fileCount: createdFiles.length,
      },
    });

    return { files: createdFiles, archive };
  } catch (err) {
    for (const p of createdPaths) {
      fs.rmSync(p, { force: true });
    }
    if (createdFiles.length > 0) {
      const db = getDb();
      const del = db.prepare('DELETE FROM generated_assets WHERE id = ?');
      for (const rec of createdFiles) {
        del.run(rec.id);
      }
    }
    throw err;
  }
}

export async function buildGeneratedFilePreview(row: {
  id: string;
  file_name: string;
  format: string;
  mime_type: string;
  size_bytes: number;
  storage_path: string;
  created_at: string;
}): Promise<GeneratedFilePreview> {
  const fmt = String(row.format).toLowerCase();
  const filePath = String(row.storage_path);
  const buffer = fs.readFileSync(filePath);

  if (fmt === 'zip') {
    const zip = await JSZip.loadAsync(buffer);
    const archiveEntries: GeneratedFilePreview['archiveEntries'] = [];
    zip.forEach((relPath, entry) => {
      const data = entry as JSZip.JSZipObject & { _data?: { compressedSize?: number; uncompressedSize?: number } };
      archiveEntries.push({
        path: relPath,
        isDir: entry.dir,
        compressedSize: data._data?.compressedSize ?? 0,
        uncompressedSize: data._data?.uncompressedSize ?? 0,
      });
    });
    return {
      id: String(row.id),
      fileName: String(row.file_name),
      format: fmt,
      mimeType: String(row.mime_type),
      sizeBytes: Number(row.size_bytes),
      previewKind: 'archive',
      archiveEntries,
      createdAt: String(row.created_at),
    };
  }

  if (fmt === 'xlsx') {
    const wb = XLSX.read(buffer, { type: 'buffer' });
    const firstSheet = wb.SheetNames[0] || 'Sheet1';
    const rows = firstSheet ? XLSX.utils.sheet_to_json<Record<string, unknown>>(wb.Sheets[firstSheet]).slice(0, 50) : [];
    return {
      id: String(row.id),
      fileName: String(row.file_name),
      format: fmt,
      mimeType: String(row.mime_type),
      sizeBytes: Number(row.size_bytes),
      previewKind: 'table',
      sheetPreview: { sheetName: firstSheet, rows },
      createdAt: String(row.created_at),
    };
  }

  if (fmt === 'pdf') {
    const parser = new PDFParse({ data: new Uint8Array(buffer) });
    let textContent = '';
    try {
      const parsed = await parser.getText();
      textContent = (parsed?.text || '').trim().slice(0, 20000);
    } finally {
      await parser.destroy().catch(() => {});
    }
    return {
      id: String(row.id),
      fileName: String(row.file_name),
      format: fmt,
      mimeType: String(row.mime_type),
      sizeBytes: Number(row.size_bytes),
      previewKind: 'pdf',
      textContent: textContent || '(PDF contains no selectable text)',
      createdAt: String(row.created_at),
    };
  }

  if (fmt === 'docx') {
    const extracted = await mammoth.extractRawText({ buffer });
    return {
      id: String(row.id),
      fileName: String(row.file_name),
      format: fmt,
      mimeType: String(row.mime_type),
      sizeBytes: Number(row.size_bytes),
      previewKind: 'text',
      textContent: (extracted.value || '').trim().slice(0, 20000),
      createdAt: String(row.created_at),
    };
  }

  if (isSupportedGenFormat(fmt) && (CODE_TEXT_FORMATS.has(fmt) || fmt === 'csv' || fmt === 'rtf')) {
    return {
      id: String(row.id),
      fileName: String(row.file_name),
      format: fmt,
      mimeType: String(row.mime_type),
      sizeBytes: Number(row.size_bytes),
      previewKind: 'text',
      textContent: buffer.toString('utf8').slice(0, 30000),
      createdAt: String(row.created_at),
    };
  }

  return {
    id: String(row.id),
    fileName: String(row.file_name),
    format: fmt,
    mimeType: String(row.mime_type),
    sizeBytes: Number(row.size_bytes),
    previewKind: 'binary',
    createdAt: String(row.created_at),
  };
}

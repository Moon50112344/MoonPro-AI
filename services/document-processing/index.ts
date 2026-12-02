import fs from 'node:fs';
import path from 'node:path';
import mammoth from 'mammoth';
import { PDFParse } from 'pdf-parse';
import * as XLSX from 'xlsx';

export interface ProcessedDocument {
  extractedText: string;
  metadata: {
    format: string;
    lineCount: number;
    wordCount: number;
    charCount: number;
    sheets?: string[];
    pageCount?: number;
  };
}

const TEXT_CODE_EXTS = new Set([
  '.txt',
  '.md',
  '.markdown',
  '.json',
  '.csv',
  '.html',
  '.htm',
  '.css',
  '.js',
  '.mjs',
  '.cjs',
  '.ts',
  '.tsx',
  '.jsx',
  '.py',
  '.java',
  '.kt',
  '.c',
  '.cpp',
  '.h',
  '.hpp',
  '.php',
  '.sql',
  '.xml',
  '.yaml',
  '.yml',
  '.sh',
  '.env',
]);

export async function processUploadedDocument(filePath: string, originalName: string): Promise<ProcessedDocument> {
  const ext = path.extname(originalName).toLowerCase();
  const buffer = fs.readFileSync(filePath);

  if (ext === '.pdf') {
    const parser = new PDFParse({ data: new Uint8Array(buffer) });
    try {
      const result = await parser.getText();
      const text = (result?.text || '').trim();
      const totalPages = typeof result?.total === 'number' ? result.total : undefined;
      return {
        extractedText: text,
        metadata: {
          format: 'pdf',
          lineCount: text ? text.split('\n').length : 0,
          wordCount: text ? text.split(/\s+/).filter(Boolean).length : 0,
          charCount: text.length,
          pageCount: totalPages,
        },
      };
    } finally {
      await parser.destroy().catch(() => {});
    }
  }

  if (ext === '.docx') {
    const res = await mammoth.extractRawText({ buffer });
    const text = (res.value || '').trim();
    return {
      extractedText: text,
      metadata: {
        format: 'docx',
        lineCount: text ? text.split('\n').length : 0,
        wordCount: text ? text.split(/\s+/).filter(Boolean).length : 0,
        charCount: text.length,
      },
    };
  }

  if (ext === '.xlsx' || ext === '.xls') {
    const workbook = XLSX.read(buffer, { type: 'buffer' });
    const sections: string[] = [];
    for (const sheetName of workbook.SheetNames) {
      const sheet = workbook.Sheets[sheetName];
      const csv = XLSX.utils.sheet_to_csv(sheet);
      sections.push(`### Sheet: ${sheetName}\n${csv.trim()}`);
    }
    const text = sections.join('\n\n').trim();
    return {
      extractedText: text,
      metadata: {
        format: 'xlsx',
        lineCount: text ? text.split('\n').length : 0,
        wordCount: text ? text.split(/\s+/).filter(Boolean).length : 0,
        charCount: text.length,
        sheets: workbook.SheetNames,
      },
    };
  }

  if (TEXT_CODE_EXTS.has(ext) || ext === '') {
    const text = buffer.toString('utf8');
    return {
      extractedText: text,
      metadata: {
        format: ext.replace(/^\./, '') || 'text',
        lineCount: text ? text.split('\n').length : 0,
        wordCount: text ? text.split(/\s+/).filter(Boolean).length : 0,
        charCount: text.length,
      },
    };
  }

  return {
    extractedText: '',
    metadata: {
      format: ext.replace(/^\./, '') || 'binary',
      lineCount: 0,
      wordCount: 0,
      charCount: 0,
    },
  };
}

export function compareDocuments(
  docA: { name: string; text: string },
  docB: { name: string; text: string }
): {
  fileA: string;
  fileB: string;
  linesA: number;
  linesB: number;
  addedLines: string[];
  removedLines: string[];
  unchangedCount: number;
} {
  const linesA = docA.text.split(/\r?\n/);
  const linesB = docB.text.split(/\r?\n/);
  const setA = new Set(linesA);
  const setB = new Set(linesB);

  const addedLines = linesB.filter((l) => l.trim() && !setA.has(l)).slice(0, 100);
  const removedLines = linesA.filter((l) => l.trim() && !setB.has(l)).slice(0, 100);
  const unchangedCount = linesA.filter((l) => setB.has(l)).length;

  return {
    fileA: docA.name,
    fileB: docB.name,
    linesA: linesA.length,
    linesB: linesB.length,
    addedLines,
    removedLines,
    unchangedCount,
  };
}

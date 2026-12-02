import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const SUPPORTED_OCR_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.tif', '.tiff']);

export interface OcrResult {
  text: string;
  engine: 'tesseract';
  version: string;
  language: string;
  charCount: number;
  lineCount: number;
}

export async function checkTesseractHealth(): Promise<{
  available: boolean;
  version: string | null;
  languages: string[];
  error?: string;
}> {
  try {
    const { stdout } = await execFileAsync('tesseract', ['--version'], { timeout: 3000 });
    const firstLine = stdout.trim().split('\n')[0] || 'tesseract';
    let languages: string[] = ['eng'];
    try {
      const langsOut = await execFileAsync('tesseract', ['--list-langs'], { timeout: 3000 });
      const lines = langsOut.stdout
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l && !l.toLowerCase().startsWith('list of available'));
      if (lines.length > 0) languages = lines;
    } catch {
      // default eng
    }
    return { available: true, version: firstLine, languages };
  } catch (err) {
    return {
      available: false,
      version: null,
      languages: [],
      error: err instanceof Error ? err.message : 'Tesseract OCR binary not found on host.',
    };
  }
}

export async function extractTextWithOcr(
  imagePath: string,
  language = 'eng'
): Promise<OcrResult> {
  if (!imagePath || !fs.existsSync(imagePath)) {
    throw new Error('Target image file for OCR does not exist.');
  }

  const ext = path.extname(imagePath).toLowerCase();
  if (!SUPPORTED_OCR_EXTS.has(ext)) {
    throw new Error(`Unsupported image format "${ext || 'unknown'}" for OCR.`);
  }

  const safeLang = /^[a-z0-9_+]{2,20}$/i.test(language) ? language : 'eng';
  const health = await checkTesseractHealth();
  if (!health.available) {
    throw new Error('OCR_NOT_INSTALLED: Tesseract OCR engine is not installed on this host.');
  }

  const { stdout } = await execFileAsync(
    'tesseract',
    [imagePath, 'stdout', '-l', safeLang, '--psm', '3'],
    { timeout: 25_000, maxBuffer: 2 * 1024 * 1024 }
  );

  const text = stdout.trim();
  return {
    text,
    engine: 'tesseract',
    version: health.version || 'tesseract',
    language: safeLang,
    charCount: text.length,
    lineCount: text ? text.split('\n').length : 0,
  };
}

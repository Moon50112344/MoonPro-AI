import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  hashPassword,
  resolveSafePath,
  validatePublicWebUrl,
  verifyPassword,
} from '../backend/security/auth.ts';
import {
  DEFAULT_MODEL_FILENAME,
  DEFAULT_MODEL_SHA256,
  DEFAULT_MODEL_URL,
  resolveEffectiveModelSource,
  validateGgufFile,
} from '../backend/services/modelBootstrapService.ts';
import { loadSystemPrompt } from '../backend/services/promptService.ts';
import { execFileSync } from 'node:child_process';
import { evaluateCalculation, tryDetectAndCalculateFromPrompt } from '../services/calculator/index.ts';
import { analyzeDataset, runIsolatedPythonAnalysis } from '../services/data-analysis/index.ts';
import { compareDocuments } from '../services/document-processing/index.ts';
import { computeLocalLexicalVector, scoreTextSimilarity } from '../services/embedding-engine/index.ts';
import { checkTesseractHealth, extractTextWithOcr } from '../services/ocr/index.ts';

test('password hashing uses salt and verifies securely', () => {
  const hash = hashPassword('MoonStudioSecret!99');
  assert.ok(hash.includes(':'));
  assert.equal(verifyPassword('MoonStudioSecret!99', hash), true);
  assert.equal(verifyPassword('wrong-password', hash), false);
});

test('path traversal confinement blocks escaping base directory', () => {
  const base = path.join(os.tmpdir(), 'moonpro-safe-base');
  const valid = resolveSafePath(base, 'sub/file.txt');
  assert.ok(valid.startsWith(base + path.sep));
  assert.throws(() => resolveSafePath(base, '../../etc/passwd'), /PATH_TRAVERSAL_BLOCKED/);
});

test('SSRF validator blocks localhost, private IPs, and non-HTTP schemes', async () => {
  await assert.rejects(() => validatePublicWebUrl('http://127.0.0.1:8080/health'), /BLOCKED_PRIVATE_IP/);
  await assert.rejects(() => validatePublicWebUrl('http://localhost:3000'), /BLOCKED_PRIVATE_HOST/);
  await assert.rejects(() => validatePublicWebUrl('http://169.254.169.254/latest/meta-data/'), /BLOCKED_PRIVATE_IP/);
  await assert.rejects(() => validatePublicWebUrl('file:///etc/passwd'), /UNSUPPORTED_URL_SCHEME/);
});

test('system prompt loader loads official ai/prompt.txt and fails on missing or empty files', () => {
  const loaded = loadSystemPrompt();
  assert.ok(loaded.content.includes('MoonPro'));
  assert.ok(loaded.content.includes('Moon Studio'));
  assert.ok(loaded.versionHash.length === 12);

  const tmpEmpty = path.join(os.tmpdir(), `empty_prompt_${Date.now()}.txt`);
  fs.writeFileSync(tmpEmpty, '   ', 'utf8');
  assert.throws(() => loadSystemPrompt(tmpEmpty), /empty or invalid/);
  fs.unlinkSync(tmpEmpty);

  assert.throws(() => loadSystemPrompt('/tmp/nonexistent_moonpro_prompt_xyz.txt'), /missing/);
  // Restore canonical prompt in cache
  loadSystemPrompt();
});

test('model bootstrap source resolution falls back to default Qwen3-0.6B-Q8_0 when custom URL is empty', () => {
  const fallback = resolveEffectiveModelSource('');
  assert.equal(fallback.usingDefault, true);
  assert.equal(fallback.url, DEFAULT_MODEL_URL);
  assert.equal(fallback.fileName, DEFAULT_MODEL_FILENAME);
  assert.equal(fallback.expectedSha256, DEFAULT_MODEL_SHA256);

  const custom = resolveEffectiveModelSource('https://example.org/models/custom-model.gguf');
  assert.equal(custom.usingDefault, false);
  assert.equal(custom.fileName, 'custom-model.gguf');
  assert.equal(custom.expectedSha256, null);

  assert.throws(() => resolveEffectiveModelSource('ftp://example.org/model.gguf'), /http:\/\/ or https:\/\//);
  assert.throws(() => resolveEffectiveModelSource('not-a-valid-url'), /not a valid URL/);
});

test('GGUF validator rejects corrupt headers/sizes and validates valid magic headers', async () => {
  const badPath = path.join(os.tmpdir(), `bad_model_${Date.now()}.gguf`);
  const goodPath = path.join(os.tmpdir(), `good_model_${Date.now()}.gguf`);
  try {
    fs.writeFileSync(badPath, Buffer.from('NOT_GGUF_HEADER_DATA_1234567890'));
    const badRes = await validateGgufFile(badPath, { minBytes: 8 });
    assert.equal(badRes.valid, false);
    assert.match(badRes.reason || '', /Invalid GGUF/);

    fs.writeFileSync(goodPath, Buffer.from('GGUF\x03\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00'));
    const goodRes = await validateGgufFile(goodPath, { minBytes: 8 });
    assert.equal(goodRes.valid, true);

    const wrongSize = await validateGgufFile(goodPath, { minBytes: 8, expectedBytes: 9999 });
    assert.equal(wrongSize.valid, false);
  } finally {
    fs.rmSync(badPath, { force: true });
    fs.rmSync(goodPath, { force: true });
  }
});

test('data analysis computes column profiles, filtering, sorting, and chart series', () => {
  const rows = [
    { region: 'North', revenue: 120 },
    { region: 'South', revenue: 80 },
    { region: 'North', revenue: 180 },
    { region: '', revenue: '' },
  ];
  const result = analyzeDataset(rows, {
    cleanEmpty: false,
    sortBy: 'revenue',
    sortDir: 'desc',
    groupBy: 'region',
    valueColumn: 'revenue',
  });
  assert.equal(result.rowCount, 4);
  const revCol = result.columns.find((c) => c.name === 'revenue');
  assert.ok(revCol);
  assert.equal(revCol.min, 80);
  assert.equal(revCol.max, 180);
  assert.equal(revCol.median, 120);
  assert.ok(result.chartSeries && result.chartSeries.some((s) => s.label === 'North' && s.value === 300));
});

test('isolated Python sandbox runs safe analysis and blocks restricted modules', async () => {
  const res = await runIsolatedPythonAnalysis({
    datasetRows: [{ x: 10 }, { x: 20 }],
    script: 'print(sum(r["x"] for r in dataset))',
  });
  assert.equal(res.exitCode, 0);
  assert.equal(res.stdout, '30');

  await assert.rejects(
    () =>
      runIsolatedPythonAnalysis({
        datasetRows: [],
        script: 'import os\nprint(os.environ)',
      }),
    /SANDBOX_POLICY_VIOLATION/
  );
});

test('document comparison and local embedding similarity work deterministically', () => {
  const diff = compareDocuments(
    { name: 'a.txt', text: 'alpha\nbeta' },
    { name: 'b.txt', text: 'alpha\ngamma' }
  );
  assert.equal(diff.unchangedCount, 1);
  assert.deepEqual(diff.addedLines, ['gamma']);
  assert.deepEqual(diff.removedLines, ['beta']);

  const vec = computeLocalLexicalVector('typescript strict validation');
  const score = scoreTextSimilarity('typescript validation', 'typescript strict validation', JSON.stringify({ mode: 'local-lexical', vector: vec }));
  assert.ok(score > 0.5);
});

test('calculator evaluates arithmetic, percentages, scientific functions, unit conversions, and blocks arbitrary code', () => {
  assert.equal(evaluateCalculation('(12 + 8) * 3 / 2').result, 30);
  assert.equal(evaluateCalculation('15% of 240').result, 36);
  assert.equal(evaluateCalculation('200 + 10%').result, 220);
  assert.equal(evaluateCalculation('sqrt(144) + pow(2, 5)').result, 44);
  assert.equal(evaluateCalculation('100 C to F').formattedResult, '212 °F');
  assert.equal(evaluateCalculation('5 km to m').formattedResult, '5000 m');

  const promptMatch = tryDetectAndCalculateFromPrompt('What is 15% of 240?');
  assert.ok(promptMatch);
  assert.equal(promptMatch.result, 36);

  assert.equal(tryDetectAndCalculateFromPrompt('Tell me a story about the moon'), null);
  assert.throws(() => evaluateCalculation('process.exit(1)'), /Unsupported|Unknown identifier/);
  assert.throws(() => evaluateCalculation('10 / 0'), /Division by zero/);
});

test('tesseract OCR engine reports healthy status and extracts printed text from PNG images', async () => {
  const health = await checkTesseractHealth();
  assert.equal(health.available, true);
  assert.ok((health.version || '').toLowerCase().includes('tesseract'));

  const tmpImg = path.join(os.tmpdir(), `moonpro_ocr_test_${Date.now()}.png`);
  try {
    execFileSync('python3', [
      '-c',
      `from PIL import Image, ImageDraw, ImageFont; f = ImageFont.truetype("/usr/share/fonts/truetype/lyx/cmr10.ttf", 48); img = Image.new("RGB", (600, 140), "white"); d = ImageDraw.Draw(img); d.text((30, 40), "MOONPRO OCR 2026", fill="black", font=f); img.save(${JSON.stringify(tmpImg)})`,
    ]);
    const ocr = await extractTextWithOcr(tmpImg, 'eng');
    assert.ok(ocr.text.toUpperCase().includes('MOONPRO'));
    assert.ok(ocr.charCount >= 7);
  } finally {
    fs.rmSync(tmpImg, { force: true });
  }
});

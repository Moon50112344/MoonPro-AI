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
import {
  AI_VERSION_REGISTRY,
  getRegistryEntryWithPrompt,
  validateSelectableAiVersion,
} from '../backend/services/aiVersionRegistry.ts';
import { getSystemPromptForAiVersion, loadSystemPrompt } from '../backend/services/promptService.ts';
import { execFileSync } from 'node:child_process';
import { evaluateCalculation, evaluateDateCalculation, tryDetectAndCalculateFromPrompt } from '../services/calculator/index.ts';
import { analyzeDataset, runIsolatedPythonAnalysis } from '../services/data-analysis/index.ts';
import { compareDocuments } from '../services/document-processing/index.ts';
import { computeLocalLexicalVector, scoreTextSimilarity } from '../services/embedding-engine/index.ts';
import {
  buildGeneratedFilePreview,
  generateDownloadableFile,
  generateProjectBundle,
  type SupportedGenFormat,
} from '../services/file-generation/index.ts';
import { checkTesseractHealth, extractTextWithOcr } from '../services/ocr/index.ts';
import { closeDatabase, initDatabase } from '../backend/database/db.ts';
import { detectFileGenerationIntent } from '../services/file-generation/llmContentGenerator.ts';
import { createThinkTagStripper } from '../services/text-engine/index.ts';
import { validateAndSanitizeOutput, validateHtmlSvgBlock, validatePythonCodeSyntax } from '../services/text-engine/outputValidator.ts';
import { analyzePromptFor101 } from '../services/text-engine/toolOrchestrator.ts';
import { searchPublicWebWithMeta, shouldUseWebSearch } from '../services/web-research/index.ts';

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

test('date calculator computes intervals, arithmetic, and weekdays deterministically', () => {
  const diff = evaluateDateCalculation('days between 2026-01-01 and 2026-01-31');
  assert.equal(diff.method, 'date_calculation');
  assert.equal(diff.result, 30);
  assert.ok(diff.formattedResult.includes('30 days'));

  const added = evaluateDateCalculation('2026-03-01 + 14 days');
  assert.ok(added.formattedResult.startsWith('2026-03-15'));

  const wk = tryDetectAndCalculateFromPrompt('what day of the week is 2026-07-04?');
  assert.ok(wk);
  assert.ok(wk.formattedResult.includes('Saturday'));
});

test('file generation writes and validates all 26 formats, rejects broken Python syntax, and bundles ZIP projects', async () => {
  const tmpDb = path.join(os.tmpdir(), `moonpro_unit_files_${Date.now()}.db`);
  closeDatabase();
  const db = initDatabase(tmpDb);
  const uid = `unit-test-user-${Date.now()}`;
  db.prepare(
    `INSERT INTO users (id, email, username, display_name, password_hash, role) VALUES (?, ?, ?, 'U Test', 'h:s', 'user')`
  ).run(uid, `${uid}@test.local`, uid);

  const createdPaths: string[] = [];
  const samples: Array<[SupportedGenFormat, string | Array<Record<string, unknown>>]> = [
    ['py', 'print("hello moonpro")\n'],
    ['js', 'console.log("hello");\n'],
    ['ts', 'export const x: number = 42;\n'],
    ['html', '<!DOCTYPE html><html><body><h1>MoonPro</h1></body></html>'],
    ['css', 'body { margin: 0; }'],
    ['java', 'class Main { public static void main(String[] a) {} }'],
    ['kt', 'fun main() { println("hi") }'],
    ['c', '#include <stdio.h>\nint main(){return 0;}'],
    ['cpp', '#include <iostream>\nint main(){return 0;}'],
    ['php', '<?php echo "MoonPro"; ?>'],
    ['sql', 'SELECT 1;'],
    ['sh', '#!/bin/sh\necho ok\n'],
    ['cmd', '@echo off\r\necho MoonPro\r\n'],
    ['bat', '@echo off\r\necho MoonPro\r\n'],
    ['json', '{"ok":true}'],
    ['xml', '<root><item>1</item></root>'],
    ['yaml', 'name: moonpro\n'],
    ['yml', 'name: moonpro\n'],
    ['txt', 'Hello MoonPro\n'],
    ['md', '# Heading\n- bullet\n'],
    ['pdf', '# PDF Title\n\n- Fact 1\n- Fact 2\n'],
    ['docx', '# DOCX Title\n\nParagraph text.\n'],
    ['rtf', 'RTF document line'],
    ['csv', 'a,b\n1,2\n'],
    ['xlsx', [{ Name: 'Alpha', Value: 10 }, { Name: 'Beta', Value: 20 }]],
    ['zip', 'Plain content inside zip'],
  ];

  try {
    for (const [fmt, body] of samples) {
      const asset = await generateDownloadableFile({
        userId: uid,
        fileName: `unit-${fmt}`,
        format: fmt,
        content: body,
      });
      const row = db.prepare('SELECT * FROM generated_assets WHERE id = ?').get(asset.id) as {
        id: string;
        file_name: string;
        format: string;
        mime_type: string;
        size_bytes: number;
        storage_path: string;
        created_at: string;
      };
      assert.ok(row && fs.existsSync(row.storage_path), `Expected ${fmt} file to exist on disk`);
      createdPaths.push(row.storage_path);
      assert.ok(row.size_bytes > 0);
      const preview = await buildGeneratedFilePreview(row);
      assert.ok(preview.previewKind);
    }

    // Invalid Python syntax must fail validation
    await assert.rejects(
      () =>
        generateDownloadableFile({
          userId: uid,
          fileName: 'broken',
          format: 'py',
          content: 'def broken(:\n  pass\n',
        }),
      /syntax error/i
    );

    // Multi-file project bundle generates individual files + zip
    const bundle = await generateProjectBundle({
      userId: uid,
      projectName: 'sample-web',
      files: [
        { relativePath: 'index.html', format: 'html', content: '<!DOCTYPE html><html><body>Hi</body></html>' },
        { relativePath: 'style.css', format: 'css', content: 'body { color: #fff; }' },
        { relativePath: 'script.js', format: 'js', content: 'console.log(1);' },
        { relativePath: 'README.md', format: 'md', content: '# Web Project' },
      ],
    });
    assert.equal(bundle.files.length, 4);
    assert.equal(bundle.archive.format, 'zip');
    const archiveRow = db.prepare('SELECT * FROM generated_assets WHERE id = ?').get(bundle.archive.id) as {
      id: string;
      file_name: string;
      format: string;
      mime_type: string;
      size_bytes: number;
      storage_path: string;
      created_at: string;
    };
    createdPaths.push(archiveRow.storage_path);
    for (const f of bundle.files) {
      const r = db.prepare('SELECT storage_path FROM generated_assets WHERE id = ?').get(f.id) as { storage_path: string };
      createdPaths.push(r.storage_path);
    }
    const zipPreview = await buildGeneratedFilePreview(archiveRow);
    assert.equal(zipPreview.previewKind, 'archive');
    assert.ok(zipPreview.archiveEntries?.some((e) => e.path.endsWith('index.html')));
    assert.ok(zipPreview.archiveEntries?.some((e) => e.path.endsWith('README.md')));
  } finally {
    for (const p of createdPaths) fs.rmSync(p, { force: true });
    closeDatabase();
    for (const suffix of ['', '-wal', '-shm']) fs.rmSync(`${tmpDb}${suffix}`, { force: true });
  }
});

test('code-writing requests stay inline in chat while explicit file/project requests trigger file generation', () => {
  const inlineOnlyPrompts = [
    'Make Python code.',
    'Write a Python script for a calculator.',
    'Create a JavaScript snippet.',
    'Write HTML for a website.',
    'Write CMD commands.',
  ];
  for (const p of inlineOnlyPrompts) {
    assert.equal(detectFileGenerationIntent(p), null, `Expected "${p}" to stay inline code without file generation`);
  }

  const pyFile = detectFileGenerationIntent('Create a file named main.py.');
  assert.ok(pyFile);
  assert.equal(pyFile.kind, 'single');
  assert.equal(pyFile.format, 'py');
  assert.equal(pyFile.fileName, 'main.py');

  const dlPy = detectFileGenerationIntent('Give me a downloadable Python file.');
  assert.ok(dlPy);
  assert.equal(dlPy.kind, 'single');
  assert.equal(dlPy.format, 'py');

  const exportZip = detectFileGenerationIntent('Export this project as ZIP.');
  assert.ok(exportZip);
  assert.equal(exportZip.kind, 'project');
  assert.equal(exportZip.format, 'zip');

  const multiFile = detectFileGenerationIntent('Create a project containing multiple files.');
  assert.ok(multiFile);
  assert.equal(multiFile.kind, 'project');
  assert.equal(multiFile.format, 'zip');

  const pdfReport = detectFileGenerationIntent('Save this summary as PDF.');
  assert.ok(pdfReport);
  assert.equal(pdfReport.kind, 'single');
  assert.equal(pdfReport.format, 'pdf');

  const dual = detectFileGenerationIntent('Show me the code in chat and give me a downloadable app.py file.');
  assert.ok(dual);
  assert.equal(dual.kind, 'single');
  assert.equal(dual.format, 'py');
  assert.equal(dual.fileName, 'app.py');
  assert.equal(dual.wantsInlineCodeToo, true);
});

test('shouldUseWebSearch detects live/current queries accurately and skips self-contained code or math', () => {
  const live1 = shouldUseWebSearch('What is the latest stable Python version?');
  assert.equal(live1.needed, true);

  const live2 = shouldUseWebSearch('Search the web for Bitcoin price USD');
  assert.equal(live2.needed, true);

  const live3 = shouldUseWebSearch("What is today's React news?");
  assert.equal(live3.needed, true);

  const code1 = shouldUseWebSearch('Make Python code.');
  assert.equal(code1.needed, false);

  const math1 = shouldUseWebSearch('What is 15% of 240?');
  assert.equal(math1.needed, false);

  const url1 = shouldUseWebSearch('Read https://example.com');
  assert.equal(url1.needed, false);
});

test('createThinkTagStripper strips split <think> blocks cleanly without leaking reasoning tokens', () => {
  const stripper = createThinkTagStripper();
  const chunks = ['<th', 'ink>internal step 1\nstep 2</thi', 'nk>\n\nHello ', 'Moon', 'Pro!'];
  let visible = '';
  for (const ch of chunks) {
    visible += stripper.push(ch).visible;
  }
  visible += stripper.flush();
  assert.equal(visible, 'Hello MoonPro!');
  assert.equal(stripper.hadThinkBlock(), true);
});

test('public web search retrieves real results cleanly via DuckDuckGo Lite / Wikipedia without throwing on reachable network', async () => {
  const res = await searchPublicWebWithMeta('latest stable Python release python.org');
  if (!res.networkUnavailable) {
    assert.ok(res.hits.length > 0, 'Expected real search hits when internet is reachable');
    assert.ok(res.hits[0].url.startsWith('http'));
    assert.ok(res.providersUsed.length > 0);
  } else {
    assert.ok(typeof res.errorMessage === 'string' && res.errorMessage.length > 0);
  }
});

test('AI Version Registry contains all 34 entries in exact order with only 1.0.0 and 1.0.1 selectable', () => {
  assert.equal(AI_VERSION_REGISTRY.length, 34);
  const expectedIds = [
    'heading-moonpro',
    'moonpro-1.0.0', 'moonpro-1.0.1', 'moonpro-1.0.2', 'moonpro-1.0.3', 'moonpro-1.0.4',
    'moonpro-1.0.5', 'moonpro-1.0.6', 'moonpro-1.0.7', 'moonpro-1.0.8', 'moonpro-1.0.9', 'moonpro-1.1.0',
    'heading-moonpro-plus',
    'moonpro-1.1.1', 'moonpro-1.1.2', 'moonpro-1.1.3', 'moonpro-1.1.4', 'moonpro-1.1.5',
    'moonpro-1.1.6', 'moonpro-1.1.7', 'moonpro-1.1.8', 'moonpro-1.1.9', 'moonpro-1.2.0',
    'heading-moonpro-plusplus',
    'moonpro-1.2.1', 'moonpro-1.2.2', 'moonpro-1.2.3', 'moonpro-1.2.4', 'moonpro-1.2.5',
    'moonpro-1.2.6', 'moonpro-1.2.7', 'moonpro-1.2.8', 'moonpro-1.2.9', 'moonpro-1.3.0',
  ];
  assert.deepEqual(AI_VERSION_REGISTRY.map((e) => e.id), expectedIds);

  const selectable = AI_VERSION_REGISTRY.filter((e) => e.capabilities.selectable).map((e) => e.id);
  assert.deepEqual(selectable, ['moonpro-1.0.0', 'moonpro-1.0.1']);

  assert.equal(validateSelectableAiVersion('moonpro-1.0.0').valid, true);
  assert.equal(validateSelectableAiVersion('moonpro-1.0.1').valid, true);
  assert.equal(validateSelectableAiVersion('moonpro-1.0.2').valid, false);
  assert.equal(validateSelectableAiVersion('moonpro-1.1.5').valid, false);
  assert.equal(validateSelectableAiVersion('moonpro-1.3.0').valid, false);
  assert.equal(validateSelectableAiVersion('heading-moonpro').valid, false);
});

test('MoonPro 1.0.0 and MoonPro 1.0.1 load independent prompts and distinct configurations', () => {
  const p100 = loadSystemPrompt();
  const p101 = getSystemPromptForAiVersion('moonpro-1.0.1');
  assert.notEqual(p100.versionHash, p101.versionHash);
  assert.ok(p101.content.includes('MoonPro 1.0.1'));

  const e100 = getRegistryEntryWithPrompt('moonpro-1.0.0');
  const e101 = getRegistryEntryWithPrompt('moonpro-1.0.1');
  assert.equal(e100.system_prompt_id, 'default_1_0_0');
  assert.equal(e101.system_prompt_id, 'upgraded_1_0_1');
  assert.equal(e100.capabilities.output_validation, false);
  assert.equal(e101.capabilities.output_validation, true);
  assert.equal(e101.capabilities.mandatory_creative_research, true);
  assert.ok(e101.tool_permissions.length > e100.tool_permissions.length);
});

test('MoonPro 1.0.1 intent analyzer classifies HTML/SVG creative prompts, enables web search, and avoids file gen', () => {
  const prompt = 'Create a beautiful HTML fish illustration using SVG only. Do not use icons.';
  const analysis = analyzePromptFor101(prompt, {
    hasFileIntent: Boolean(detectFileGenerationIntent(prompt)),
  });
  assert.equal(analysis.taskCategory, 'creative_svg_html');
  assert.ok(analysis.restrictions.includes('svgOnly'));
  assert.ok(analysis.restrictions.includes('noIcons'));
  assert.ok(analysis.restrictions.includes('noEmoji'));
  assert.equal(analysis.needsWebSearch, true);
  assert.equal(detectFileGenerationIntent(prompt), null);
});

test('outputValidator verifies HTML/SVG structure, strips icons/emojis, and validates Python syntax', () => {
  const broken = 'Here is the fish:\n```html\n<link rel="stylesheet" href="https://cdn.example/font-awesome.css" />\n<svg><circle cx="50" cy="50" r="20" /><text>🐟</text>\n```';
  const sanitized = validateAndSanitizeOutput(broken, {
    taskCategory: 'creative_svg_html',
    restrictions: ['svgOnly', 'noIcons', 'noEmoji'],
  });
  assert.equal(sanitized.report.repaired, true);
  assert.equal(sanitized.report.valid, true);
  assert.ok(!sanitized.content.includes('font-awesome'));
  assert.ok(!sanitized.content.includes('🐟'));
  assert.ok(sanitized.content.includes('</svg>'));
  assert.ok(sanitized.content.includes('</html>'));

  const missingShapes = validateHtmlSvgBlock('<svg viewBox="0 0 100 100"></svg>', { svgOnly: true, noIcons: true });
  assert.ok(missingShapes.some((msg) => msg.includes('geometry primitives')));

  assert.equal(validatePythonCodeSyntax('x = 1 + 2\nprint(x)\n').length, 0);
  assert.ok(validatePythonCodeSyntax('def broken(:\n  pass\n').length > 0);
});

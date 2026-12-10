import fs from 'node:fs';
import { getConfig } from '../../backend/config/env.ts';
import { selectActiveTextModel } from '../text-engine/index.ts';
import {
  generateDownloadableFile,
  generateProjectBundle,
  inferFormatFromFileName,
  stripMarkdownCodeFence,
  validateGeneratedContent,
  type GeneratedAssetRecord,
  type ProjectBundleFileInput,
  type SupportedGenFormat,
} from './index.ts';
import os from 'node:os';
import path from 'node:path';

async function callLocalTextCompletion(options: {
  systemPrompt: string;
  userPrompt: string;
  modelId?: string | null;
  maxTokens?: number;
  temperature?: number;
}): Promise<string> {
  const model = await selectActiveTextModel(options.modelId);
  const cfg = getConfig();
  const messages = [
    { role: 'system', content: options.systemPrompt },
    { role: 'user', content: options.userPrompt },
  ];

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 90_000);

  try {
    if (model.provider === 'ollama') {
      const baseUrl = model.endpointUrl || cfg.ollamaUrl;
      const res = await fetch(`${baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          model: model.name,
          messages,
          stream: false,
          options: {
            temperature: options.temperature ?? 0.25,
            num_predict: options.maxTokens ?? 1800,
          },
        }),
      });
      if (!res.ok) {
        throw new Error(`Local Ollama server returned HTTP ${res.status}.`);
      }
      const data = (await res.json()) as { message?: { content?: string } };
      return (data.message?.content || '').trim();
    }

    const baseUrl = model.endpointUrl || cfg.llamacppUrl;
    const res = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        model: model.name,
        messages,
        stream: false,
        temperature: options.temperature ?? 0.25,
        top_p: 0.9,
        max_tokens: options.maxTokens ?? 1800,
        chat_template_kwargs: { enable_thinking: false },
      }),
    });
    if (!res.ok) {
      throw new Error(`Local llama.cpp server returned HTTP ${res.status}.`);
    }
    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string; reasoning_content?: string } }>;
    };
    const content = data.choices?.[0]?.message?.content || data.choices?.[0]?.message?.reasoning_content || '';
    return content.trim();
  } finally {
    clearTimeout(timer);
  }
}

function slugifyTopic(prompt: string, fallback: string): string {
  const words = prompt
    .toLowerCase()
    .replace(/https?:\/\/\S+/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 2 && !['create', 'generate', 'make', 'build', 'write', 'simple', 'file', 'script', 'program', 'report', 'that', 'with', 'about', 'for', 'the', 'and'].includes(w))
    .slice(0, 4);
  return words.length > 0 ? words.join('-') : fallback;
}

export interface DetectedFileIntent {
  kind: 'single' | 'project';
  format: SupportedGenFormat;
  fileName: string;
  projectName?: string;
  wantsWebResearchFirst: boolean;
  wantsInlineCodeToo: boolean;
  researchQuery?: string;
}

const EXTENSION_PATTERNS: Array<{
  regex: RegExp;
  fileNounRegex?: RegExp;
  format: SupportedGenFormat;
  defaultBase: string;
  binaryOrOfficeDocument?: boolean;
}> = [
  { regex: /\b[a-zA-Z0-9_-]+\.py\b/i, fileNounRegex: /\bpython\s+(file|module|download)\b/i, format: 'py', defaultBase: 'script' },
  { regex: /\b[a-zA-Z0-9_-]+\.ts\b/i, fileNounRegex: /\btypescript\s+file\b/i, format: 'ts', defaultBase: 'module' },
  { regex: /\b[a-zA-Z0-9_-]+\.js\b/i, fileNounRegex: /\bjavascript\s+file\b/i, format: 'js', defaultBase: 'script' },
  { regex: /\b[a-zA-Z0-9_-]+\.html?\b/i, fileNounRegex: /\bhtml\s+file\b/i, format: 'html', defaultBase: 'index' },
  { regex: /\b[a-zA-Z0-9_-]+\.css\b/i, fileNounRegex: /\b(css|stylesheet)\s+file\b/i, format: 'css', defaultBase: 'styles' },
  { regex: /\b[a-zA-Z0-9_-]+\.java\b/i, fileNounRegex: /\bjava\s+file\b/i, format: 'java', defaultBase: 'Main' },
  { regex: /\b[a-zA-Z0-9_-]+\.kt\b/i, fileNounRegex: /\bkotlin\s+file\b/i, format: 'kt', defaultBase: 'Main' },
  { regex: /\b[a-zA-Z0-9_-]+\.cpp\b/i, fileNounRegex: /\b(c\+\+|cpp)\s+file\b/i, format: 'cpp', defaultBase: 'main' },
  { regex: /\b[a-zA-Z0-9_-]+\.c\b/i, fileNounRegex: /\bc\s+file\b/i, format: 'c', defaultBase: 'main' },
  { regex: /\b[a-zA-Z0-9_-]+\.php\b/i, fileNounRegex: /\bphp\s+file\b/i, format: 'php', defaultBase: 'index' },
  { regex: /\b[a-zA-Z0-9_-]+\.sql\b/i, fileNounRegex: /\bsql\s+file\b/i, format: 'sql', defaultBase: 'schema' },
  { regex: /\b[a-zA-Z0-9_-]+\.sh\b/i, fileNounRegex: /\b(sh|bash|shell)\s+file\b/i, format: 'sh', defaultBase: 'run' },
  { regex: /\b[a-zA-Z0-9_-]+\.cmd\b/i, fileNounRegex: /\bcmd\s+file\b/i, format: 'cmd', defaultBase: 'system-info' },
  { regex: /\b[a-zA-Z0-9_-]+\.bat\b/i, fileNounRegex: /\bbat(ch)?\s+file\b/i, format: 'bat', defaultBase: 'script' },
  { regex: /\b[a-zA-Z0-9_-]+\.pdf\b|\bpdf\b/i, format: 'pdf', defaultBase: 'report', binaryOrOfficeDocument: true },
  { regex: /\b[a-zA-Z0-9_-]+\.docx\b|\bdocx\b|\bword\s+doc(ument)?\b/i, format: 'docx', defaultBase: 'document', binaryOrOfficeDocument: true },
  { regex: /\b[a-zA-Z0-9_-]+\.rtf\b|\brtf\b/i, format: 'rtf', defaultBase: 'document', binaryOrOfficeDocument: true },
  { regex: /\b[a-zA-Z0-9_-]+\.xlsx\b|\bxlsx\b|\bexcel(\s+file|\s+sheet)?\b|\bspreadsheet\b/i, format: 'xlsx', defaultBase: 'data', binaryOrOfficeDocument: true },
  { regex: /\b[a-zA-Z0-9_-]+\.csv\b/i, fileNounRegex: /\bcsv\s+(file|export|dataset)\b/i, format: 'csv', defaultBase: 'dataset' },
  { regex: /\b[a-zA-Z0-9_-]+\.json\b/i, fileNounRegex: /\bjson\s+file\b/i, format: 'json', defaultBase: 'data' },
  { regex: /\b[a-zA-Z0-9_-]+\.xml\b/i, fileNounRegex: /\bxml\s+file\b/i, format: 'xml', defaultBase: 'data' },
  { regex: /\b[a-zA-Z0-9_-]+\.ya?ml\b/i, fileNounRegex: /\bya?ml\s+file\b/i, format: 'yaml', defaultBase: 'config' },
  { regex: /\b[a-zA-Z0-9_-]+\.md\b/i, fileNounRegex: /\bmarkdown\s+file\b/i, format: 'md', defaultBase: 'notes' },
  { regex: /\b[a-zA-Z0-9_-]+\.txt\b/i, fileNounRegex: /\btext\s+file\b/i, format: 'txt', defaultBase: 'notes' },
  { regex: /\b[a-zA-Z0-9_-]+\.zip\b|\bzip\s+(archive|bundle|package|file)\b/i, format: 'zip', defaultBase: 'project', binaryOrOfficeDocument: true },
];

export function detectFileGenerationIntent(prompt: string): DetectedFileIntent | null {
  const clean = prompt.trim();
  if (!clean) return null;

  // Never treat raster image or video creation requests as text file generation
  if (
    !/\b(svg|html|css|python|javascript|json|csv|pdf|docx|xlsx|zip)\b/i.test(clean) &&
    /\b(generate|create|draw|make|render|paint|produce|animate)\b[\s\S]{0,40}\b(images?|pictures?|photos?|illustrations?|artworks?|portraits?|wallpapers?|videos?|clips?|animations?|movies?|reels?)\b/i.test(
      clean
    )
  ) {
    return null;
  }

  const explicitAction =
    /\b(create|generate|build|make|export|save|package|download|give\s+me|write)\b/i.test(clean);
  if (!explicitAction) return null;

  const hasExplicitFileRequest =
    /\b(downloadable|download\s+(as|file|the)|export\s+(this|the|as|to)|save\s+(this|it|as|to)\b|create\s+(a\s+)?file(\s+named)?|generate\s+(a\s+)?file(\s+named)?|make\s+(a\s+)?file(\s+named)?|write\s+(a\s+)?file(\s+named)?|file\s+named\s+[a-z0-9_.-]+|give\s+me\s+(a\s+)?(downloadable|file)|package\s+as\s+zip|multi-?file|project\s+(bundle|archive|containing\s+multiple\s+files))\b/i.test(
      clean
    );

  const hasExplicitFileName =
    /\b[a-zA-Z0-9_-]+\.(py|ts|js|html?|css|java|kt|cpp|c|php|sql|sh|cmd|bat|pdf|docx|rtf|xlsx|csv|json|xml|ya?ml|md|txt|zip)\b/i.test(
      clean
    );

  const wantsWebResearchFirst =
    /\b(search\s+(the\s+)?(internet|web)|look\s+up\s+online|web\s+search|research)\b/i.test(clean);

  const wantsInlineCodeToo =
    /\b(both|show\s+(me\s+)?(the\s+)?code|also\s+(show|display|print)\s+(the\s+)?code|code\s+and\s+(a\s+)?(downloadable\s+)?file)\b/i.test(
      clean
    );

  // Detect multi-file ZIP bundle ONLY when explicitly requested as project bundle/zip/multi-file
  const isExplicitProjectZip =
    /\b(export\s+(this\s+)?project\s+as\s+zip|package\s+(this\s+)?(project\s+)?as\s+zip|project\s+(bundle|archive)|create\s+(a\s+)?project\s+(containing|with)\s+multiple\s+files|multi-?file\s+(project|zip|archive|bundle)|downloadable\s+(website\s+)?project|\bzip\s+(archive|bundle|package|file))\b/i.test(
      clean
    );

  if (isExplicitProjectZip) {
    const isWebsiteProject = /\b(website|web\s*app|html)\b/i.test(clean);
    const isCsvChartPythonProject =
      /\bpython\b/i.test(clean) && /\bcsv\b/i.test(clean) && /\b(chart|plot|graph|visualiz)\b/i.test(clean);

    return {
      kind: 'project',
      format: 'zip',
      fileName: isWebsiteProject
        ? 'website-project.zip'
        : isCsvChartPythonProject
          ? 'csv-chart-python-project.zip'
          : `${slugifyTopic(clean, 'moonpro-project')}.zip`,
      projectName: isWebsiteProject
        ? 'moonpro-website'
        : isCsvChartPythonProject
          ? 'csv-chart-analyzer'
          : slugifyTopic(clean, 'moonpro-project'),
      wantsWebResearchFirst,
      wantsInlineCodeToo,
    };
  }

  // Detect single file generation format ONLY when explicit filename, explicit file-download phrasing, or office/binary doc export is requested
  for (const entry of EXTENSION_PATTERNS) {
    const matchedExplicitName = entry.regex.test(clean);
    const matchedFileNoun = entry.fileNounRegex ? entry.fileNounRegex.test(clean) : false;
    const isOfficeOrBinary = Boolean(entry.binaryOrOfficeDocument && matchedExplicitName);

    if (
      matchedExplicitName ||
      (matchedFileNoun && hasExplicitFileRequest) ||
      (isOfficeOrBinary && /\b(create|generate|export|save|make|give\s+me|convert)\b/i.test(clean))
    ) {
      // Guard against casual mentions like "compare main.py" or "explain app.js" without file creation intent
      if (
        !hasExplicitFileRequest &&
        !isOfficeOrBinary &&
        !/\b(create|generate|make|write|save|export)\b[^.?!\n]{0,45}\b[a-zA-Z0-9_-]+\.[a-z0-9]+\b/i.test(clean)
      ) {
        return null;
      }

      // If prompt is clearly asking ONLY to write/show code without asking for a file (e.g. "Write Python code to parse JSON"), do NOT intercept
      if (!hasExplicitFileName && !hasExplicitFileRequest && !isOfficeOrBinary) {
        return null;
      }

      const explicitNameMatch = clean.match(new RegExp(`([a-zA-Z0-9_-]+\\.${entry.format === 'html' ? 'html?' : entry.format})`, 'i'));
      const base = explicitNameMatch
        ? explicitNameMatch[1].replace(/\.[^.]+$/, '')
        : slugifyTopic(clean, entry.defaultBase);
      const researchQuery = wantsWebResearchFirst
        ? clean
            .replace(/\b(and\s+)?(create|generate|make|export|save)\s+(a|an|the)?\s*.*$/i, '')
            .replace(/\b(search\s+(the\s+)?(internet|web)\s*(for)?|research)\b/gi, '')
            .trim() || clean
        : undefined;

      return {
        kind: 'single',
        format: entry.format,
        fileName: `${base}.${entry.format}`,
        wantsWebResearchFirst,
        wantsInlineCodeToo,
        researchQuery,
      };
    }
  }

  // Handle "Give me a downloadable Python file" where language name precedes "file" without extension
  if (hasExplicitFileRequest) {
    const langDownloadMap: Array<{ regex: RegExp; format: SupportedGenFormat; defaultBase: string }> = [
      { regex: /\bpython\b/i, format: 'py', defaultBase: 'script' },
      { regex: /\btypescript\b/i, format: 'ts', defaultBase: 'module' },
      { regex: /\bjavascript\b/i, format: 'js', defaultBase: 'script' },
      { regex: /\bhtml\b/i, format: 'html', defaultBase: 'index' },
      { regex: /\bcss\b/i, format: 'css', defaultBase: 'styles' },
      { regex: /\bjava\b/i, format: 'java', defaultBase: 'Main' },
      { regex: /\bkotlin\b/i, format: 'kt', defaultBase: 'Main' },
      { regex: /\bc\+\+\b/i, format: 'cpp', defaultBase: 'main' },
      { regex: /\bphp\b/i, format: 'php', defaultBase: 'index' },
      { regex: /\bsql\b/i, format: 'sql', defaultBase: 'schema' },
      { regex: /\bbash|shell\b/i, format: 'sh', defaultBase: 'run' },
      { regex: /\bcmd\b/i, format: 'cmd', defaultBase: 'script' },
      { regex: /\bjson\b/i, format: 'json', defaultBase: 'data' },
      { regex: /\bcsv\b/i, format: 'csv', defaultBase: 'dataset' },
      { regex: /\bmarkdown\b/i, format: 'md', defaultBase: 'notes' },
    ];
    for (const item of langDownloadMap) {
      if (item.regex.test(clean)) {
        const base = slugifyTopic(clean, item.defaultBase);
        return {
          kind: 'single',
          format: item.format,
          fileName: `${base}.${item.format}`,
          wantsWebResearchFirst,
          wantsInlineCodeToo,
        };
      }
    }
  }

  return null;
}

function parseRowsForSpreadsheet(raw: string): Array<Record<string, unknown>> {
  const cleaned = stripMarkdownCodeFence(raw);
  try {
    const parsed = JSON.parse(cleaned);
    if (Array.isArray(parsed) && parsed.length > 0 && typeof parsed[0] === 'object') {
      return parsed as Array<Record<string, unknown>>;
    }
  } catch {
    // Fallback to line-based parsing
  }
  const lines = cleaned.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length >= 2 && lines[0].includes(',')) {
    const headers = lines[0].split(',').map((h) => h.trim().replace(/^"|"$/g, '') || 'Column');
    return lines.slice(1).map((line) => {
      const vals = line.split(',').map((v) => v.trim().replace(/^"|"$/g, ''));
      const row: Record<string, unknown> = {};
      headers.forEach((h, idx) => {
        const rawVal = vals[idx] ?? '';
        const num = Number(rawVal);
        row[h] = rawVal !== '' && Number.isFinite(num) ? num : rawVal;
      });
      return row;
    });
  }
  return lines.map((line, i) => ({ Item: i + 1, Content: line }));
}

async function generateVerifiedPythonCode(prompt: string, modelId?: string | null): Promise<string> {
  let code = await callLocalTextCompletion({
    modelId,
    temperature: 0.2,
    maxTokens: 1600,
    systemPrompt:
      'You are an expert Python engineer. Output ONLY complete, runnable Python 3 code with no markdown fences, no commentary, and clean docstrings. Never use unsafe eval() on untrusted arbitrary strings when building calculators or parsers if avoidable, or handle errors cleanly.',
    userPrompt: `Write a complete Python 3 script for this request:\n${prompt}`,
  });

  code = stripMarkdownCodeFence(code);
  const tmpFile = path.join(os.tmpdir(), `moonpro-pyverify-${Date.now()}.py`);
  fs.writeFileSync(tmpFile, code, 'utf8');
  try {
    validateGeneratedContent('py', tmpFile, code);
    return code;
  } catch (err) {
    // Attempt one syntax repair pass with the local model
    const repaired = await callLocalTextCompletion({
      modelId,
      temperature: 0.1,
      maxTokens: 1600,
      systemPrompt: 'Fix the Python syntax error and return ONLY valid runnable Python 3 code without markdown fences.',
      userPrompt: `Original code:\n${code}\n\nError:\n${err instanceof Error ? err.message : 'Syntax error'}`,
    });
    const cleanRepaired = stripMarkdownCodeFence(repaired);
    fs.writeFileSync(tmpFile, cleanRepaired, 'utf8');
    validateGeneratedContent('py', tmpFile, cleanRepaired);
    return cleanRepaired;
  } finally {
    fs.rmSync(tmpFile, { force: true });
  }
}

export async function generateSingleFileFromPrompt(options: {
  userId: string;
  conversationId?: string | null;
  prompt: string;
  intent: DetectedFileIntent;
  modelId?: string | null;
  researchContext?: string;
}): Promise<GeneratedAssetRecord> {
  const { intent } = options;
  const fmt = intent.format;

  let content: string | Array<Record<string, unknown>>;

  if (fmt === 'py') {
    content = await generateVerifiedPythonCode(options.prompt, options.modelId);
  } else if (fmt === 'xlsx') {
    const raw = await callLocalTextCompletion({
      modelId: options.modelId,
      temperature: 0.2,
      maxTokens: 1500,
      systemPrompt:
        'Output ONLY a valid JSON array of flat objects suitable for an Excel spreadsheet (no markdown, no explanation). Example: [{"Name":"Item A","Value":100}]',
      userPrompt: `${options.prompt}${options.researchContext ? `\n\nReference Data:\n${options.researchContext}` : ''}`,
    });
    content = parseRowsForSpreadsheet(raw);
  } else if (fmt === 'json') {
    const raw = await callLocalTextCompletion({
      modelId: options.modelId,
      temperature: 0.2,
      maxTokens: 1500,
      systemPrompt: 'Output ONLY valid JSON with no markdown fences and no surrounding commentary.',
      userPrompt: options.prompt,
    });
    content = stripMarkdownCodeFence(raw);
    JSON.parse(content);
  } else if (fmt === 'html') {
    const raw = await callLocalTextCompletion({
      modelId: options.modelId,
      temperature: 0.3,
      maxTokens: 2000,
      systemPrompt:
        'Output ONLY a complete, self-contained HTML5 document (starting with <!DOCTYPE html>) with embedded CSS styling inside <style> and interactive JS if useful. No markdown fences or explanation.',
      userPrompt: options.prompt,
    });
    content = stripMarkdownCodeFence(raw);
    if (!/<[a-z][\s\S]*>/i.test(content)) {
      throw new Error('Local model did not produce valid HTML markup.');
    }
  } else if (fmt === 'cmd' || fmt === 'bat') {
    const raw = await callLocalTextCompletion({
      modelId: options.modelId,
      temperature: 0.2,
      maxTokens: 1200,
      systemPrompt:
        'Output ONLY a complete Windows batch (.cmd/.bat) script starting with @echo off. Include helpful comments using REM and pause at the end. No markdown fences or commentary.',
      userPrompt: options.prompt,
    });
    content = stripMarkdownCodeFence(raw);
  } else if (fmt === 'pdf' || fmt === 'docx' || fmt === 'rtf' || fmt === 'md' || fmt === 'txt') {
    const raw = await callLocalTextCompletion({
      modelId: options.modelId,
      temperature: 0.3,
      maxTokens: 2000,
      systemPrompt:
        'Write a well-structured, comprehensive document using clean Markdown headings (#, ##, ###) and bullet lists (- ). Rely strictly on factual provided context when research excerpts are included, and include a Sources section with exact URLs when web sources were provided.',
      userPrompt: `${options.prompt}${options.researchContext ? `\n\nRetrieved Context & Sources:\n${options.researchContext}` : ''}`,
    });
    content = raw.trim();
  } else {
    const raw = await callLocalTextCompletion({
      modelId: options.modelId,
      temperature: 0.2,
      maxTokens: 1800,
      systemPrompt: `Output ONLY valid ${fmt.toUpperCase()} content with no markdown fences and no commentary.`,
      userPrompt: `${options.prompt}${options.researchContext ? `\n\nReference Context:\n${options.researchContext}` : ''}`,
    });
    content = stripMarkdownCodeFence(raw);
  }

  return generateDownloadableFile({
    userId: options.userId,
    conversationId: options.conversationId,
    fileName: intent.fileName,
    format: fmt,
    content,
  });
}

export async function generateProjectBundleFromPrompt(options: {
  userId: string;
  conversationId?: string | null;
  prompt: string;
  intent: DetectedFileIntent;
  modelId?: string | null;
}): Promise<{ files: GeneratedAssetRecord[]; archive: GeneratedAssetRecord }> {
  const lower = options.prompt.toLowerCase();
  const projectName = options.intent.projectName || 'moonpro-project';
  const bundleInputs: ProjectBundleFileInput[] = [];

  if (/\bwebsite\b|\bhtml\b/i.test(lower)) {
    const html = stripMarkdownCodeFence(
      await callLocalTextCompletion({
        modelId: options.modelId,
        temperature: 0.3,
        maxTokens: 1600,
        systemPrompt:
          'Output ONLY index.html linking to style.css and script.js. Use semantic HTML5. No markdown fences.',
        userPrompt: `Create index.html for: ${options.prompt}`,
      })
    );
    const css = stripMarkdownCodeFence(
      await callLocalTextCompletion({
        modelId: options.modelId,
        temperature: 0.3,
        maxTokens: 1000,
        systemPrompt: 'Output ONLY clean modern CSS for style.css matching a responsive website. No markdown fences.',
        userPrompt: `Create style.css for: ${options.prompt}`,
      })
    );
    const js = stripMarkdownCodeFence(
      await callLocalTextCompletion({
        modelId: options.modelId,
        temperature: 0.25,
        maxTokens: 900,
        systemPrompt: 'Output ONLY clean vanilla JavaScript for script.js. No markdown fences.',
        userPrompt: `Create script.js adding smooth interactive behavior for: ${options.prompt}`,
      })
    );
    const readme = `# ${projectName}\n\nGenerated by MoonPro (Moon Studio).\n\n## Included Files\n- \`index.html\` — Main semantic webpage structure\n- \`style.css\` — Responsive styling and layout\n- \`script.js\` — Client-side interactivity\n\n## Usage\nExtract this archive and open \`index.html\` in any modern web browser.\n`;

    bundleInputs.push(
      { relativePath: 'index.html', format: 'html', content: html },
      { relativePath: 'style.css', format: 'css', content: css },
      { relativePath: 'script.js', format: 'js', content: js },
      { relativePath: 'README.md', format: 'md', content: readme }
    );
  } else if (/\bpython\b/i.test(lower) && /\bcsv\b/i.test(lower)) {
    const pyCode = await generateVerifiedPythonCode(
      `${options.prompt}. Read a CSV file path (defaulting to sample_data.csv), summarize numeric columns, and save a matplotlib chart image (chart_output.png). Handle missing matplotlib cleanly with clear error instructions.`,
      options.modelId
    );
    const sampleCsv = 'Month,Revenue,Expenses,Customers\nJan,12400,7200,145\nFeb,14800,7900,172\nMar,16950,8100,198\nApr,19200,8850,224\n';
    const readme = `# ${projectName}\n\nGenerated by MoonPro (Moon Studio).\n\n## Files\n- \`csv_chart_analyzer.py\` — Python script to inspect CSV data and generate a chart image\n- \`sample_data.csv\` — Sample dataset ready for testing\n\n## Run Locally\n\`\`\`bash\npip install pandas matplotlib\npython csv_chart_analyzer.py\n\`\`\`\n`;

    bundleInputs.push(
      { relativePath: 'csv_chart_analyzer.py', format: 'py', content: pyCode },
      { relativePath: 'sample_data.csv', format: 'csv', content: sampleCsv },
      { relativePath: 'README.md', format: 'md', content: readme }
    );
  } else {
    // Generic multi-file project plan via delimiter format
    const raw = await callLocalTextCompletion({
      modelId: options.modelId,
      temperature: 0.25,
      maxTokens: 2000,
      systemPrompt:
        'Generate 2 to 4 project files separated strictly by lines formatted as ===FILE: filename.ext=== followed by file contents. Always include README.md. No markdown fences around the whole output.',
      userPrompt: options.prompt,
    });

    const regex = /===FILE:\s*([^\n=]+?)===\r?\n([\s\S]*?)(?=(?:===FILE:|$))/g;
    let m: RegExpExecArray | null;
    while ((m = regex.exec(raw)) !== null) {
      const relPath = m[1].trim();
      const body = stripMarkdownCodeFence(m[2].trim());
      if (relPath && body) {
        bundleInputs.push({
          relativePath: relPath,
          format: inferFormatFromFileName(relPath, 'txt'),
          content: body,
        });
      }
    }

    if (bundleInputs.length === 0) {
      bundleInputs.push(
        {
          relativePath: 'main.txt',
          format: 'txt',
          content: raw,
        },
        {
          relativePath: 'README.md',
          format: 'md',
          content: `# ${projectName}\n\nGenerated from prompt:\n> ${options.prompt}\n`,
        }
      );
    }
  }

  return generateProjectBundle({
    userId: options.userId,
    conversationId: options.conversationId,
    projectName,
    files: bundleInputs,
  });
}

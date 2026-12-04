import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface CodeBlockMatch {
  language: string;
  code: string;
  fullMatch: string;
  startIndex: number;
  endIndex: number;
}

export interface ValidationReport {
  valid: boolean;
  blocksFound: number;
  detectedLanguages: string[];
  issues: string[];
  repaired: boolean;
  sanitizerNotes: string[];
}

const ICON_LIBRARY_PATTERNS: Array<{ pattern: RegExp; label: string }> = [
  { pattern: /font-?awesome/i, label: 'FontAwesome reference' },
  { pattern: /\blucide\b/i, label: 'Lucide icon library reference' },
  { pattern: /\bheroicons\b/i, label: 'Heroicons library reference' },
  { pattern: /bootstrap-icons/i, label: 'Bootstrap Icons reference' },
  { pattern: /material-icons|material-symbols/i, label: 'Material Icons reference' },
  { pattern: /feather-icons/i, label: 'Feather Icons reference' },
  { pattern: /\bionicons\b/i, label: 'Ionicons reference' },
  { pattern: /<i\s+[^>]*class\s*=\s*["'][^"']*\b(fa|fas|far|fab|bi|material-icons)\b/i, label: 'Icon font <i> tag' },
];

const EMOJI_REGEX = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu;
const SVG_SHAPE_TAG_REGEX = /<(path|circle|ellipse|polygon|polyline|rect|line)\b/i;

export function extractCodeBlocks(markdown: string): CodeBlockMatch[] {
  const blocks: CodeBlockMatch[] = [];
  const fenceRegex = /```([a-zA-Z0-9_-]*)\r?\n([\s\S]*?)```/g;
  let match: RegExpExecArray | null;
  while ((match = fenceRegex.exec(markdown)) !== null) {
    blocks.push({
      language: (match[1] || 'text').trim().toLowerCase(),
      code: match[2],
      fullMatch: match[0],
      startIndex: match.index,
      endIndex: match.index + match[0].length,
    });
  }
  return blocks;
}

export function validateHtmlSvgBlock(
  code: string,
  options: { svgOnly?: boolean; noIcons?: boolean; noEmoji?: boolean } = {}
): string[] {
  const issues: string[] = [];
  const trimmed = code.trim();
  if (!trimmed) {
    return ['HTML/SVG block is empty.'];
  }

  const hasSvgOpen = /<svg\b/i.test(trimmed);
  const hasSvgClose = /<\/svg>/i.test(trimmed);
  const hasHtmlShell = /<html\b|<!doctype\s+html/i.test(trimmed);

  if (options.svgOnly || hasSvgOpen) {
    if (!hasSvgOpen) {
      issues.push('Missing <svg> root element.');
    }
    if (hasSvgOpen && !hasSvgClose) {
      issues.push('Missing closing </svg> tag.');
    }
    const openCount = (trimmed.match(/<svg\b/gi) || []).length;
    const closeCount = (trimmed.match(/<\/svg>/gi) || []).length;
    if (openCount > 0 && openCount !== closeCount) {
      issues.push(`Unbalanced <svg> tags (${openCount} open vs ${closeCount} closed).`);
    }
    if (hasSvgOpen && !SVG_SHAPE_TAG_REGEX.test(trimmed)) {
      issues.push('SVG contains no vector geometry primitives (<path>, <circle>, <ellipse>, <polygon>, <rect>, etc.).');
    }
    if (hasSvgOpen && !/\bviewBox\s*=\s*["'][^"']+["']/i.test(trimmed)) {
      issues.push('SVG element is missing a viewBox attribute.');
    }
  }

  if (hasHtmlShell) {
    if (!/<\/html>/i.test(trimmed)) {
      issues.push('Missing closing </html> tag.');
    }
    if (/<body\b/i.test(trimmed) && !/<\/body>/i.test(trimmed)) {
      issues.push('Missing closing </body> tag.');
    }
  }

  if (options.noIcons || options.svgOnly) {
    for (const rule of ICON_LIBRARY_PATTERNS) {
      if (rule.pattern.test(trimmed)) {
        issues.push(`Disallowed external icon asset (${rule.label}).`);
      }
    }
  }

  if (options.noEmoji || options.noIcons || options.svgOnly) {
    const emojis = trimmed.match(EMOJI_REGEX);
    if (emojis && emojis.length > 0) {
      issues.push(`Disallowed emoji glyph (${emojis[0]}) inside SVG/HTML code.`);
    }
  }

  return issues;
}

export function validatePythonCodeSyntax(code: string): string[] {
  const clean = code.trim();
  if (!clean) return ['Python code block is empty.'];
  const tmpFile = path.join(os.tmpdir(), `moonpro-val-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.py`);
  fs.writeFileSync(tmpFile, clean, 'utf8');
  try {
    execFileSync('python3', ['-m', 'py_compile', tmpFile], { stdio: 'pipe', timeout: 5000 });
    return [];
  } catch (err) {
    const stderr = (err as { stderr?: Buffer })?.stderr?.toString('utf8') || '';
    const detail = stderr.split('\n').slice(-2).join(' ').trim() || 'Python syntax error';
    return [`Python syntax check failed: ${detail}`];
  } finally {
    fs.rmSync(tmpFile, { force: true });
  }
}

export function validateJsonBlock(code: string): string[] {
  try {
    JSON.parse(code.trim());
    return [];
  } catch (err) {
    return [`Invalid JSON syntax: ${err instanceof Error ? err.message : 'parse error'}`];
  }
}

function sanitizeHtmlSvgCode(
  code: string,
  options: { svgOnly?: boolean; noIcons?: boolean; noEmoji?: boolean; expectHtmlDoc?: boolean }
): { code: string; notes: string[] } {
  let out = code.trim();
  const notes: string[] = [];

  // Strip external icon CDN <link> or <script> tags if present
  if (options.noIcons || options.svgOnly) {
    const beforeIconStrip = out;
    out = out
      .replace(/<link\b[^>]*(font-?awesome|lucide|heroicons|bootstrap-icons|material-icons|feather-icons|ionicons)[^>]*>/gi, '')
      .replace(/<script\b[^>]*(font-?awesome|lucide|heroicons|bootstrap-icons|feather-icons|ionicons)[^>]*>[\s\S]*?<\/script>/gi, '')
      .replace(/<i\s+[^>]*class\s*=\s*["'][^"']*\b(fa|fas|far|fab|bi|material-icons)\b[^"']*["'][^>]*>[\s\S]*?<\/i>/gi, '');
    if (out !== beforeIconStrip) {
      notes.push('Removed disallowed external icon tags/links.');
    }
  }

  // Remove emojis if requested
  if (options.noEmoji || options.noIcons || options.svgOnly) {
    const beforeEmoji = out;
    out = out.replace(EMOJI_REGEX, '');
    if (out !== beforeEmoji) {
      notes.push('Removed emoji glyphs from illustration markup.');
    }
  }

  // Inject viewBox if <svg ...> lacks one
  if (/<svg\b/i.test(out) && !/\bviewBox\s*=/i.test(out)) {
    out = out.replace(/<svg\b/i, '<svg viewBox="0 0 800 500"');
    notes.push('Added responsive viewBox="0 0 800 500" to <svg>.');
  }

  // Close truncated <svg>, </body>, </html> tags cleanly
  const openSvg = (out.match(/<svg\b/gi) || []).length;
  const closeSvg = (out.match(/<\/svg>/gi) || []).length;
  if (openSvg > closeSvg) {
    out = `${out}\n${'</svg>'.repeat(openSvg - closeSvg)}`;
    notes.push('Closed dangling </svg> tag.');
  }

  if (/<body\b/i.test(out) && !/<\/body>/i.test(out)) {
    out = `${out}\n</body>`;
    notes.push('Closed dangling </body> tag.');
  }
  if (/<html\b/i.test(out) && !/<\/html>/i.test(out)) {
    out = `${out}\n</html>`;
    notes.push('Closed dangling </html> tag.');
  }

  // If creative_svg_html produced raw <svg>...</svg> without an HTML wrapper, wrap in clean HTML5 document
  if (options.expectHtmlDoc && /<svg\b/i.test(out) && !/<html\b/i.test(out)) {
    out = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>SVG Illustration</title>
  <style>
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #071426; }
    svg { max-width: 92vw; height: auto; }
  </style>
</head>
<body>
${out}
</body>
</html>`;
    notes.push('Wrapped SVG inside complete HTML5 document.');
  }

  return { code: out, notes };
}

export function validateAndSanitizeOutput(
  rawContent: string,
  options: {
    taskCategory?: string;
    restrictions?: string[];
  } = {}
): { content: string; report: ValidationReport } {
  const restrictions = new Set(options.restrictions || []);
  const svgOnly = restrictions.has('svgOnly') || options.taskCategory === 'creative_svg_html';
  const noIcons = restrictions.has('noIcons') || svgOnly;
  const noEmoji = restrictions.has('noEmoji') || noIcons;
  const expectHtmlDoc = options.taskCategory === 'creative_svg_html';

  let content = rawContent.trim();
  const sanitizerNotes: string[] = [];

  // Handle unclosed trailing markdown code fence cleanly
  const fenceOpenCount = (content.match(/```/g) || []).length;
  if (fenceOpenCount % 2 === 1) {
    content += '\n```';
    sanitizerNotes.push('Closed unclosed Markdown code fence.');
  }

  // If the model emitted raw HTML/SVG inline without fencing during creative_svg_html, wrap the markup cleanly
  let blocks = extractCodeBlocks(content);
  if (expectHtmlDoc && blocks.length === 0) {
    const htmlMatch = content.match(/(<!doctype\s+html[\s\S]*|<html\b[\s\S]*|<svg\b[\s\S]*)/i);
    if (htmlMatch) {
      const idx = content.indexOf(htmlMatch[1]);
      const prefix = content.slice(0, idx).trim();
      const markup = htmlMatch[1].trim();
      content = `${prefix ? `${prefix}\n\n` : ''}\`\`\`html\n${markup}\n\`\`\``;
      sanitizerNotes.push('Fenced inline HTML/SVG output inside a ```html block.');
      blocks = extractCodeBlocks(content);
    }
  }

  const allIssues: string[] = [];
  const detectedLanguages: string[] = [];

  if (expectHtmlDoc && blocks.length === 0) {
    allIssues.push('Missing fenced HTML/SVG code block for creative SVG HTML request.');
  }

  // Sanitize and validate each block
  for (const block of blocks) {
    const lang = block.language || 'text';
    detectedLanguages.push(lang);

    const isHtmlOrSvg =
      lang === 'html' ||
      lang === 'htm' ||
      lang === 'svg' ||
      lang === 'xml' ||
      expectHtmlDoc ||
      /<svg\b|<html\b/i.test(block.code);

    if (isHtmlOrSvg) {
      const sanitized = sanitizeHtmlSvgCode(block.code, {
        svgOnly,
        noIcons,
        noEmoji,
        expectHtmlDoc,
      });
      if (sanitized.notes.length > 0) {
        sanitizerNotes.push(...sanitized.notes);
        const fenceLang = expectHtmlDoc && lang !== 'svg' ? 'html' : lang || 'html';
        content = content.replace(block.fullMatch, `\`\`\`${fenceLang}\n${sanitized.code}\n\`\`\``);
      }
      const htmlIssues = validateHtmlSvgBlock(sanitized.code, { svgOnly, noIcons, noEmoji });
      allIssues.push(...htmlIssues);
    } else if (lang === 'python' || lang === 'py') {
      allIssues.push(...validatePythonCodeSyntax(block.code));
    } else if (lang === 'json') {
      allIssues.push(...validateJsonBlock(block.code));
    } else if (!block.code.trim()) {
      allIssues.push(`Empty ${lang} code block.`);
    }
  }

  return {
    content,
    report: {
      valid: allIssues.length === 0,
      blocksFound: blocks.length,
      detectedLanguages,
      issues: allIssues,
      repaired: sanitizerNotes.length > 0,
      sanitizerNotes,
    },
  };
}

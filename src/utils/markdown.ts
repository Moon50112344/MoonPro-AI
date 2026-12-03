import DOMPurify from 'dompurify';
import hljs from 'highlight.js';
import katex from 'katex';
import { marked } from 'marked';

const renderer = new marked.Renderer();

function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeHtmlText(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

renderer.code = ({ text, lang }) => {
  const normalizedLang = (lang || '').trim().toLowerCase();
  const aliasMap: Record<string, string> = {
    cmd: 'dos',
    bat: 'dos',
    shell: 'bash',
    sh: 'bash',
    py: 'python',
    js: 'javascript',
    ts: 'typescript',
    yml: 'yaml',
  };
  const hlLang = aliasMap[normalizedLang] || normalizedLang;
  const supportedLang = hlLang && hljs.getLanguage(hlLang) ? hlLang : '';
  let highlighted = '';
  try {
    highlighted = supportedLang
      ? hljs.highlight(text, { language: supportedLang }).value
      : text.length > 8
        ? hljs.highlightAuto(text).value
        : escapeHtmlText(text);
  } catch {
    highlighted = escapeHtmlText(text);
  }
  const displayLabel = normalizedLang || supportedLang || 'text';
  return `<div class="mp-code-block relative group my-3 rounded-lg border border-slate-800 bg-[#090e1a] overflow-hidden"><div class="flex items-center justify-between px-3 py-1.5 text-xs text-slate-300 bg-[#0d1526] border-b border-slate-800"><span class="font-mono lowercase tracking-tight text-slate-400">${escapeHtmlText(displayLabel)}</span><button type="button" class="mp-copy-code text-xs text-slate-300 hover:text-white px-2.5 py-0.5 rounded bg-slate-800/90 hover:bg-slate-700 transition-colors" aria-label="Copy code block" data-code="${encodeURIComponent(text)}">Copy</button></div><pre class="!my-0 !border-0 !rounded-none"><code>${highlighted}</code></pre></div>`;
};

renderer.link = ({ href, title, text }) => {
  const safeHref = href && /^https?:\/\//i.test(href) ? escapeHtmlAttr(href) : '#';
  const safeTitle = title ? ` title="${escapeHtmlAttr(title)}"` : '';
  return `<a href="${safeHref}"${safeTitle} target="_blank" rel="noopener noreferrer">${text}</a>`;
};

marked.setOptions({
  renderer,
  gfm: true,
  breaks: true,
});

function renderMathExpressions(input: string): string {
  // Block math $$...$$
  let out = input.replace(/\$\$([\s\S]+?)\$\$/g, (_match, expr: string) => {
    try {
      return `<div class="my-2 overflow-x-auto">${katex.renderToString(expr.trim(), {
        displayMode: true,
        throwOnError: false,
      })}</div>`;
    } catch {
      return expr;
    }
  });
  // Inline math $...$
  out = out.replace(/(?<!\$)\$([^$\n]+?)\$(?!\$)/g, (_match, expr: string) => {
    try {
      return katex.renderToString(expr.trim(), {
        displayMode: false,
        throwOnError: false,
      });
    } catch {
      return expr;
    }
  });
  return out;
}

export function renderSafeMarkdown(markdown: string): string {
  const withMath = renderMathExpressions(markdown || '');
  const rawHtml = marked.parse(withMath) as string;
  return DOMPurify.sanitize(rawHtml, {
    ADD_ATTR: ['target', 'rel', 'data-code', 'aria-label'],
    FORBID_TAGS: ['script', 'style', 'iframe', 'object', 'embed', 'form'],
    FORBID_ATTR: ['onerror', 'onload', 'onclick', 'onmouseover'],
  });
}

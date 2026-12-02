import DOMPurify from 'dompurify';
import hljs from 'highlight.js';
import katex from 'katex';
import { marked } from 'marked';

const renderer = new marked.Renderer();

renderer.code = ({ text, lang }) => {
  const language = lang && hljs.getLanguage(lang) ? lang : '';
  const highlighted = language
    ? hljs.highlight(text, { language }).value
    : hljs.highlightAuto(text).value;
  const label = language || 'code';
  return `<div class="mp-code-block relative group my-3"><div class="flex items-center justify-between px-3 py-1.5 text-xs text-slate-400 bg-[#0d1526] border border-b-0 border-slate-800 rounded-t-lg"><span class="font-mono">${label}</span><button type="button" class="mp-copy-code text-xs text-slate-300 hover:text-white px-2 py-0.5 rounded bg-slate-800/80" data-code="${encodeURIComponent(text)}">Copy</button></div><pre class="!mt-0 !rounded-t-none"><code>${highlighted}</code></pre></div>`;
};

renderer.link = ({ href, title, text }) => {
  const safeHref = href && /^https?:\/\//i.test(href) ? href : '#';
  const safeTitle = title ? ` title="${title.replace(/"/g, '&quot;')}"` : '';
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
    ADD_ATTR: ['target', 'rel', 'data-code'],
    FORBID_TAGS: ['script', 'style', 'iframe', 'object', 'embed', 'form'],
    FORBID_ATTR: ['onerror', 'onload', 'onclick', 'onmouseover'],
  });
}

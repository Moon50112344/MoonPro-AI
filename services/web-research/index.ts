import * as cheerio from 'cheerio';
import { validatePublicWebUrl } from '../../backend/security/auth.ts';

export interface WebSourceResult {
  url: string;
  title: string;
  excerpt: string;
  textContent: string;
  retrievedAt: string;
  links: Array<{ text: string; url: string }>;
}

export async function fetchAndExtractWebpage(rawUrl: string): Promise<WebSourceResult> {
  const safeUrl = await validatePublicWebUrl(rawUrl);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);

  try {
    const res = await fetch(safeUrl.toString(), {
      method: 'GET',
      signal: controller.signal,
      redirect: 'manual',
      headers: {
        'User-Agent': 'MoonPro-Research-Bot/1.0 (+self-hosted)',
        Accept: 'text/html, text/plain, application/xhtml+xml',
      },
    });

    if (res.status >= 300 && res.status < 400) {
      throw new Error('Redirect blocked for SSRF safety; please open the final public destination URL directly.');
    }
    if (!res.ok) {
      throw new Error(`Target site returned HTTP ${res.status}.`);
    }

    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('text/') && !contentType.includes('html') && !contentType.includes('xml')) {
      throw new Error(`Unsupported content type for webpage extraction: ${contentType}`);
    }

    const html = (await res.text()).slice(0, 1_500_000);
    const $ = cheerio.load(html);
    $('script, style, noscript, iframe, svg').remove();

    const title = ($('title').first().text() || safeUrl.hostname).trim();
    const rawText = $('body').text().replace(/\s+/g, ' ').trim();
    const textContent = rawText.slice(0, 15000);
    const excerpt = textContent.slice(0, 500);

    const links: Array<{ text: string; url: string }> = [];
    $('a[href]').each((_, el) => {
      if (links.length >= 15) return;
      const href = $(el).attr('href');
      const label = $(el).text().replace(/\s+/g, ' ').trim();
      if (!href || !label) return;
      try {
        const resolved = new URL(href, safeUrl).toString();
        if (resolved.startsWith('http://') || resolved.startsWith('https://')) {
          links.push({ text: label.slice(0, 100), url: resolved });
        }
      } catch {
        // ignore invalid href
      }
    });

    return {
      url: safeUrl.toString(),
      title,
      excerpt,
      textContent,
      retrievedAt: new Date().toISOString(),
      links,
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function searchPublicWeb(query: string): Promise<Array<{ title: string; url: string; snippet: string }>> {
  const clean = query.trim();
  if (!clean) throw new Error('Search query cannot be empty.');

  const endpoint = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(clean)}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);

  try {
    const res = await fetch(endpoint, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'MoonPro-Research-Bot/1.0',
      },
    });
    if (!res.ok) {
      throw new Error(`Public search engine returned HTTP ${res.status}.`);
    }
    const html = await res.text();
    const $ = cheerio.load(html);
    const results: Array<{ title: string; url: string; snippet: string }> = [];

    $('.result').each((_, el) => {
      if (results.length >= 8) return;
      const anchor = $(el).find('.result__a').first();
      const title = anchor.text().trim();
      const href = anchor.attr('href') || '';
      const snippet = $(el).find('.result__snippet').first().text().trim();
      if (title && href) {
        let finalUrl = href;
        try {
          if (href.includes('uddg=')) {
            const parsed = new URL(href, 'https://duckduckgo.com');
            finalUrl = parsed.searchParams.get('uddg') || href;
          }
        } catch {
          finalUrl = href;
        }
        if (finalUrl.startsWith('http://') || finalUrl.startsWith('https://')) {
          results.push({ title, url: finalUrl, snippet });
        }
      }
    });

    return results;
  } finally {
    clearTimeout(timer);
  }
}

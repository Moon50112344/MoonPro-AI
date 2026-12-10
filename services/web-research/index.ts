import * as cheerio from 'cheerio';
import { validatePublicWebUrl } from '../../backend/security/auth.ts';

export type WebAccessStatus =
  | 'ok'
  | 'partial'
  | 'blocked_paywall'
  | 'blocked_captcha'
  | 'blocked_auth'
  | 'js_required'
  | 'error';

export interface WebSourceResult {
  url: string;
  finalUrl: string;
  title: string;
  excerpt: string;
  textContent: string;
  wordCount: number;
  retrievedAt: string;
  accessStatus: WebAccessStatus;
  statusNote?: string;
  links: Array<{ text: string; url: string }>;
}

export interface WebSearchHit {
  title: string;
  url: string;
  snippet: string;
  domain: string;
  provider?: string;
}

export interface WebCitationSource {
  title: string;
  url: string;
  domain: string;
  snippet?: string;
  accessStatus?: WebAccessStatus;
  statusNote?: string;
}

export interface MultiSourceResearchBundle {
  query: string;
  hits: WebSearchHit[];
  sources: WebSourceResult[];
  citations: WebCitationSource[];
  retrievedAt: string;
  providersUsed: string[];
  networkUnavailable?: boolean;
  note?: string;
}

export interface WebSearchDecision {
  needed: boolean;
  reason: string;
  query: string;
}

const DESKTOP_USER_AGENT =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36';
const WIKI_USER_AGENT = 'MoonProAssistant/1.1 (+https://moonstudio.local; self-hosted-research)';

export function shouldUseWebSearch(prompt: string): WebSearchDecision {
  const clean = prompt.trim();
  if (!clean) return { needed: false, reason: 'Empty prompt', query: '' };

  // Do not auto-search if the user provided an explicit URL (handled directly by Website Reader)
  if (/https?:\/\/[^\s<>"')]+/i.test(clean)) {
    return { needed: false, reason: 'Explicit URL handled by webpage reader', query: '' };
  }

  // Never trigger auto web search for pure local workspace/math/code writing unless user asks for live lookup/docs/versions
  const explicitSearchAsk =
    /\b(search\s+(the\s+)?(web|internet|online)|look\s+(it\s+)?up(\s+online)?|web\s+search|find\s+(online\s+)?sources|check\s+online|browse\s+the\s+web|google\s+for|search\s+for\s+(latest|recent|current|today|news|prices?))\b/i.test(
      clean
    );

  const temporalOrLiveCue =
    /\b(latest|newest|current(ly)?|today'?s?|right\s+now|recent(ly)?|this\s+(week|month|year)|up[-\s]?to[-\s]?date|real[-\s]?time|live\s+(price|score|data|update)|202[5-9]|203\d)\b/i.test(
      clean
    );

  const changingFactDomain =
    /\b(news|headline|headlines|breaking|price|prices|pricing|cost|worth|exchange\s+rate|stock|bitcoin|btc|ethereum|crypto|weather|forecast|temperature\s+in|release\s+(date|notes)|changelog|stable\s+version|latest\s+version|new\s+version|current\s+version|ceo|president|prime\s+minister|governor|election|winner|won\s+the|score|standings|schedule|availability|outage|downtime)\b/i.test(
      clean
    );

  const isPureCodeOrRefactor =
    /^\s*(write|make|create|generate|code|build|debug|fix|refactor|explain|convert|optimize)\s+(a\s+|an\s+|the\s+|some\s+)?(python|javascript|typescript|html|css|java|kotlin|c\+\+|cpp|php|sql|bash|shell|cmd|bat|code|script|function|class|snippet|regex|algorithm|website|calculator|loop)\b/i.test(
      clean
    ) && !explicitSearchAsk && !temporalOrLiveCue;

  if (isPureCodeOrRefactor) {
    return { needed: false, reason: 'Self-contained coding request', query: '' };
  }

  if (explicitSearchAsk || (temporalOrLiveCue && (changingFactDomain || /\b(version|release|news|price|what\s+is|who\s+is|when|how\s+much|compare)\b/i.test(clean))) || (changingFactDomain && /\b(what|who|which|when|how\s+much|is|are|tell\s+me|compare|check|find)\b/i.test(clean))) {
    const cleanedQuery = clean
      .replace(
        /\b(please\s+)?(can\s+you\s+|could\s+you\s+)?(search\s+(the\s+)?(web|internet|online)\s*(for)?|look\s+up\s+online\s*(for)?|web\s+search\s*(for)?|find\s+sources\s*(for|about|on)?|check\s+online\s*(for)?)\b/gi,
        ''
      )
      .replace(/\s+/g, ' ')
      .trim();

    return {
      needed: true,
      reason: explicitSearchAsk
        ? 'Explicit internet lookup requested'
        : 'Query involves live, current, or time-sensitive public facts',
      query: cleanedQuery || clean,
    };
  }

  return { needed: false, reason: 'General knowledge or local workspace request', query: '' };
}

function detectBlockedOrLimitedPage($: cheerio.CheerioAPI, status: number, textContent: string): {
  accessStatus: WebAccessStatus;
  statusNote?: string;
} {
  const lowerHtml = $.html().toLowerCase();
  const lowerText = textContent.toLowerCase();
  const words = textContent ? textContent.split(/\s+/).filter(Boolean).length : 0;

  if (status === 401) {
    return { accessStatus: 'blocked_auth', statusNote: 'Target website requires sign-in (HTTP 401).' };
  }
  if (status === 402 || (status === 403 && /subscribe|paywall|membership/i.test(lowerText))) {
    return { accessStatus: 'blocked_paywall', statusNote: 'Target website appears behind a paywall or subscription.' };
  }
  if (
    /cf-chl|verify you are human|captcha|recaptcha|hcaptcha|checking your browser before accessing/i.test(lowerHtml) ||
    /verify you are human|complete the captcha/i.test(lowerText)
  ) {
    return {
      accessStatus: 'blocked_captcha',
      statusNote: 'Target website presented a bot verification or CAPTCHA challenge.',
    };
  }
  if (status === 403) {
    return { accessStatus: 'blocked_auth', statusNote: 'Target website denied automated read access (HTTP 403).' };
  }
  if (words < 25 && (lowerHtml.includes('enable javascript') || lowerHtml.includes('id="__next"') || lowerHtml.includes('id="root"'))) {
    return {
      accessStatus: 'js_required',
      statusNote: 'Page appears to rely primarily on client-side JavaScript rendering with minimal static HTML text.',
    };
  }
  if (words < 20) {
    return { accessStatus: 'partial', statusNote: 'Limited readable text was extracted from this page.' };
  }
  return { accessStatus: 'ok' };
}

export async function fetchAndExtractWebpage(rawUrl: string): Promise<WebSourceResult> {
  let currentUrl = await validatePublicWebUrl(rawUrl);
  const maxRedirects = 3;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 14000);

  try {
    let res: Response | null = null;
    for (let hop = 0; hop <= maxRedirects; hop++) {
      res = await fetch(currentUrl.toString(), {
        method: 'GET',
        signal: controller.signal,
        redirect: 'manual',
        headers: {
          'User-Agent': DESKTOP_USER_AGENT,
          Accept: 'text/html, text/plain, application/xhtml+xml, application/json',
          'Accept-Language': 'en-US,en;q=0.9',
        },
      });

      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get('location');
        if (!location) {
          throw new Error(`Redirect (${res.status}) did not include a destination URL.`);
        }
        if (hop === maxRedirects) {
          throw new Error('Too many redirects while loading target URL.');
        }
        const resolvedNext = new URL(location, currentUrl).toString();
        currentUrl = await validatePublicWebUrl(resolvedNext);
        continue;
      }
      break;
    }

    if (!res) {
      throw new Error('No response received from target website.');
    }

    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    const rawBody = (await res.text()).slice(0, 1_500_000);

    if (res.status === 401 || res.status === 402 || res.status === 403) {
      const $err = cheerio.load(rawBody);
      $err('script, style, noscript, iframe, svg').remove();
      const errText = $err('body').text().replace(/\s+/g, ' ').trim();
      const statusCheck = detectBlockedOrLimitedPage($err, res.status, errText);
      throw new Error(statusCheck.statusNote || `Target site returned HTTP ${res.status}.`);
    }

    if (!res.ok) {
      throw new Error(`Target site returned HTTP ${res.status}.`);
    }

    if (
      contentType &&
      !contentType.includes('text/') &&
      !contentType.includes('html') &&
      !contentType.includes('xml') &&
      !contentType.includes('json')
    ) {
      throw new Error(`Unsupported content type for webpage extraction: ${contentType}`);
    }

    if (contentType.includes('application/json') || contentType.startsWith('text/plain')) {
      const cleanPlain = rawBody.replace(/\s+/g, ' ').trim().slice(0, 15000);
      return {
        url: rawUrl,
        finalUrl: currentUrl.toString(),
        title: currentUrl.hostname,
        excerpt: cleanPlain.slice(0, 500),
        textContent: cleanPlain,
        wordCount: cleanPlain ? cleanPlain.split(/\s+/).filter(Boolean).length : 0,
        retrievedAt: new Date().toISOString(),
        accessStatus: cleanPlain ? 'ok' : 'partial',
        links: [],
      };
    }

    const $ = cheerio.load(rawBody);
    $('script, style, noscript, iframe, svg, nav, footer, header, aside, [role="navigation"], [role="banner"], .navbar, .nav, .cookie-banner, #cookie-banner').remove();

    const title = (
      $('title').first().text() ||
      $('meta[property="og:title"]').attr('content') ||
      $('h1').first().text() ||
      currentUrl.hostname
    ).trim();

    const mainNode = $('main, article, [role="main"]').first();
    const textSource = mainNode.length > 0 && mainNode.text().trim().length > 120 ? mainNode : $('body');
    const rawText = textSource.text().replace(/\s+/g, ' ').trim();
    const textContent = rawText.slice(0, 15000);
    const wordCount = textContent ? textContent.split(/\s+/).filter(Boolean).length : 0;
    const excerpt = textContent.slice(0, 500);
    const statusCheck = detectBlockedOrLimitedPage($, res.status, textContent);

    const links: Array<{ text: string; url: string }> = [];
    $('a[href]').each((_, el) => {
      if (links.length >= 15) return;
      const href = $(el).attr('href');
      const label = $(el).text().replace(/\s+/g, ' ').trim();
      if (!href || !label) return;
      try {
        const resolved = new URL(href, currentUrl).toString();
        if (resolved.startsWith('http://') || resolved.startsWith('https://')) {
          links.push({ text: label.slice(0, 100), url: resolved });
        }
      } catch {
        // ignore invalid href
      }
    });

    return {
      url: rawUrl,
      finalUrl: currentUrl.toString(),
      title,
      excerpt,
      textContent,
      wordCount,
      retrievedAt: new Date().toISOString(),
      accessStatus: statusCheck.accessStatus,
      statusNote: statusCheck.statusNote,
      links,
    };
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error('Request timed out while waiting for the public website.');
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function unwrapDuckDuckGoHref(href: string): string {
  if (!href) return '';
  if (href.includes('uddg=')) {
    try {
      const parsed = new URL(href, 'https://duckduckgo.com');
      return parsed.searchParams.get('uddg') || href;
    } catch {
      return href;
    }
  }
  return href;
}

export async function searchPublicWebWithMeta(query: string): Promise<{
  hits: WebSearchHit[];
  providersUsed: string[];
  networkUnavailable: boolean;
  errorMessage?: string;
}> {
  const clean = query.trim();
  if (!clean) throw new Error('Search query cannot be empty.');

  const results: WebSearchHit[] = [];
  const seenUrls = new Set<string>();
  const providersUsed: string[] = [];
  let successfulProviderResponses = 0;
  let lastNetworkError = '';

  const addHit = (title: string, url: string, snippet: string, provider: string) => {
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return;
      // Skip sponsored DuckDuckGo tracking redirects
      if (parsed.hostname.endsWith('duckduckgo.com') && parsed.pathname.startsWith('/y.js')) return;
      const normalized = parsed.toString();
      if (seenUrls.has(normalized)) return;
      seenUrls.add(normalized);
      results.push({
        title: title.replace(/\s+/g, ' ').trim().slice(0, 200),
        url: normalized,
        snippet: snippet.replace(/\s+/g, ' ').trim().slice(0, 420),
        domain: parsed.hostname.replace(/^www\./, ''),
        provider,
      });
    } catch {
      // ignore invalid URL
    }
  };

  // 1. Primary: DuckDuckGo Lite Search (fast HTML without JS/CAPTCHA requirement)
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 10_000);
    try {
      const res = await fetch(`https://lite.duckduckgo.com/lite/?q=${encodeURIComponent(clean)}`, {
        signal: ctrl.signal,
        headers: {
          'User-Agent': DESKTOP_USER_AGENT,
          Accept: 'text/html,application/xhtml+xml',
          'Accept-Language': 'en-US,en;q=0.9',
        },
      });
      if (res.status === 200) {
        successfulProviderResponses++;
        const html = await res.text();
        const $ = cheerio.load(html);
        let foundFromLite = 0;
        $('.result-link').each((_, el) => {
          if (results.length >= 8) return;
          const anchor = $(el);
          const title = anchor.text().trim();
          const rawHref = anchor.attr('href') || '';
          const finalUrl = unwrapDuckDuckGoHref(rawHref);
          const row = anchor.closest('tr');
          const snippet = row.next('tr').find('.result-snippet').text().trim();
          if (title && finalUrl) {
            const before = results.length;
            addHit(title, finalUrl, snippet, 'DuckDuckGo Lite');
            if (results.length > before) foundFromLite++;
          }
        });
        if (foundFromLite > 0) providersUsed.push('DuckDuckGo Lite');
      }
    } finally {
      clearTimeout(timer);
    }
  } catch (err) {
    lastNetworkError = err instanceof Error ? err.message : 'DuckDuckGo Lite unreachable';
  }

  // 2. Secondary: DuckDuckGo HTML Search if Lite returned fewer than 4 results
  if (results.length < 4) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 10_000);
    try {
      const res = await fetch(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(clean)}`, {
        signal: ctrl.signal,
        headers: {
          'User-Agent': DESKTOP_USER_AGENT,
          Accept: 'text/html,application/xhtml+xml',
          'Accept-Language': 'en-US,en;q=0.9',
        },
      });
      if (res.status === 200) {
        successfulProviderResponses++;
        const html = await res.text();
        const $ = cheerio.load(html);
        let foundFromHtml = 0;
        $('.result').each((_, el) => {
          if (results.length >= 8) return;
          const anchor = $(el).find('.result__a').first();
          const title = anchor.text().trim();
          const href = anchor.attr('href') || '';
          const snippet = $(el).find('.result__snippet').first().text().trim();
          const finalUrl = unwrapDuckDuckGoHref(href);
          if (title && finalUrl) {
            const before = results.length;
            addHit(title, finalUrl, snippet, 'DuckDuckGo HTML');
            if (results.length > before) foundFromHtml++;
          }
        });
        if (foundFromHtml > 0) providersUsed.push('DuckDuckGo HTML');
      }
    } catch (err) {
      lastNetworkError = err instanceof Error ? err.message : lastNetworkError;
    } finally {
      clearTimeout(timer);
    }
  }

  // 3. Tertiary Fallback: DuckDuckGo Instant Answer JSON + Wikipedia API
  if (results.length < 3) {
    const wikiCtrl = new AbortController();
    const wikiTimer = setTimeout(() => wikiCtrl.abort(), 8000);
    try {
      const wikiUrl = `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(clean)}&srlimit=5&utf8=&format=json`;
      const res = await fetch(wikiUrl, {
        signal: wikiCtrl.signal,
        headers: { 'User-Agent': WIKI_USER_AGENT },
      });
      if (res.ok) {
        successfulProviderResponses++;
        const data = (await res.json()) as {
          query?: { search?: Array<{ title: string; snippet: string }> };
        };
        let foundWiki = 0;
        for (const item of data.query?.search || []) {
          const slug = encodeURIComponent(item.title.replace(/ /g, '_'));
          const cleanSnippet = item.snippet.replace(/<[^>]+>/g, '');
          const before = results.length;
          addHit(item.title, `https://en.wikipedia.org/wiki/${slug}`, cleanSnippet, 'Wikipedia');
          if (results.length > before) foundWiki++;
        }
        if (foundWiki > 0) providersUsed.push('Wikipedia');
      }
    } catch (err) {
      lastNetworkError = err instanceof Error ? err.message : lastNetworkError;
    } finally {
      clearTimeout(wikiTimer);
    }
  }

  return {
    hits: results.slice(0, 8),
    providersUsed,
    networkUnavailable: successfulProviderResponses === 0,
    errorMessage: successfulProviderResponses === 0 ? lastNetworkError || 'Public search providers unreachable.' : undefined,
  };
}

export async function searchPublicWeb(query: string): Promise<WebSearchHit[]> {
  const { hits } = await searchPublicWebWithMeta(query);
  return hits;
}

export async function researchAndCompareSources(
  query: string,
  options?: {
    maxSourcesToOpen?: number;
    onStep?: (label: string, detail?: string) => void;
  }
): Promise<MultiSourceResearchBundle> {
  const maxOpen = Math.min(4, Math.max(1, options?.maxSourcesToOpen ?? 2));
  options?.onStep?.('Searching the web...', query);

  const searchRes = await searchPublicWebWithMeta(query);
  const { hits, providersUsed, networkUnavailable, errorMessage } = searchRes;

  if (hits.length === 0) {
    return {
      query,
      hits: [],
      sources: [],
      citations: [],
      retrievedAt: new Date().toISOString(),
      providersUsed,
      networkUnavailable,
      note: networkUnavailable
        ? `Internet search is currently unreachable in this environment (${errorMessage || 'network error'}).`
        : 'No public search results matched this query.',
    };
  }

  options?.onStep?.('Reading sources...', `Reading top ${Math.min(maxOpen, hits.length)} sources`);
  const sources: WebSourceResult[] = [];
  const citationMap = new Map<string, WebCitationSource>();

  for (const hit of hits.slice(0, maxOpen)) {
    try {
      const extracted = await fetchAndExtractWebpage(hit.url);
      sources.push(extracted);
      citationMap.set(extracted.finalUrl, {
        title: extracted.title || hit.title,
        url: extracted.finalUrl,
        domain: hit.domain,
        snippet: extracted.excerpt || hit.snippet,
        accessStatus: extracted.accessStatus,
        statusNote: extracted.statusNote,
      });
    } catch (err) {
      const note = err instanceof Error ? err.message : 'Unable to open source URL.';
      sources.push({
        url: hit.url,
        finalUrl: hit.url,
        title: hit.title,
        excerpt: hit.snippet,
        textContent: hit.snippet,
        wordCount: hit.snippet.split(/\s+/).filter(Boolean).length,
        retrievedAt: new Date().toISOString(),
        accessStatus: 'error',
        statusNote: note,
        links: [],
      });
      citationMap.set(hit.url, {
        title: hit.title,
        url: hit.url,
        domain: hit.domain,
        snippet: hit.snippet,
        accessStatus: 'error',
        statusNote: note,
      });
    }
  }

  // Include remaining top hits as supplementary citations if available
  for (const hit of hits.slice(maxOpen, 5)) {
    if (!citationMap.has(hit.url)) {
      citationMap.set(hit.url, {
        title: hit.title,
        url: hit.url,
        domain: hit.domain,
        snippet: hit.snippet,
        accessStatus: 'partial',
      });
    }
  }

  options?.onStep?.('Analyzing information...', `Comparing ${sources.length} opened source(s)`);

  return {
    query,
    hits,
    sources,
    citations: Array.from(citationMap.values()).slice(0, 6),
    retrievedAt: new Date().toISOString(),
    providersUsed,
  };
}

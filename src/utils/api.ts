import type {
  ActiveMediaJobInfo,
  AiMode,
  GeneratedAssetRecord,
  ToolProgressEvent,
  WebSourceCitation,
} from '../types/moonpro';

export class ApiError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly remediation?: string;

  constructor(status: number, code: string, message: string, remediation?: string) {
    super(message);
    this.status = status;
    this.code = code;
    this.remediation = remediation;
  }
}

// Keep paired bearer token strictly in JavaScript runtime memory (never localStorage/sessionStorage).
let inMemorySessionToken: string | null = null;
let unauthorizedHandler: ((info: { code: string; message: string }) => void) | null = null;

export function setSessionToken(token: string | null | undefined): void {
  inMemorySessionToken = token && token.trim() ? token.trim() : null;
}

export function getSessionToken(): string | null {
  return inMemorySessionToken;
}

export function clearSessionToken(): void {
  inMemorySessionToken = null;
}

export function setUnauthorizedHandler(
  handler: ((info: { code: string; message: string }) => void) | null
): void {
  unauthorizedHandler = handler;
}

function isAuthBootstrapEndpoint(path: string): boolean {
  return (
    path.startsWith('/api/auth/login') ||
    path.startsWith('/api/auth/register') ||
    path.startsWith('/api/auth/setup-admin') ||
    path.startsWith('/api/auth/status') ||
    path.startsWith('/api/auth/logout')
  );
}

function buildAuthHeaders(extra?: HeadersInit): Headers {
  const headers = new Headers(extra || {});
  headers.set('X-Requested-With', 'MoonPro');
  if (inMemorySessionToken && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${inMemorySessionToken}`);
  }
  return headers;
}

export async function apiRequest<T>(path: string, options: RequestInit = {}): Promise<T> {
  const headers = buildAuthHeaders(options.headers);
  if (options.body && !(options.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  let res: Response;
  try {
    res = await fetch(path, {
      ...options,
      headers,
      credentials: 'include',
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw err;
    }
    throw new ApiError(
      0,
      'NETWORK_ERROR',
      'Unable to reach the MoonPro server. Please check your connection and try again.',
      'Confirm the MoonPro server is running and reachable over the network.'
    );
  }

  const contentType = res.headers.get('content-type') || '';
  const data = contentType.includes('application/json') ? await res.json().catch(() => ({})) : {};

  if (!res.ok) {
    const code = String((data as { code?: string }).code || 'API_ERROR');
    const message = String((data as { error?: string }).error || `Request failed (${res.status})`);
    const remediation = (data as { remediation?: string }).remediation;

    if (res.status === 401 && !isAuthBootstrapEndpoint(path)) {
      inMemorySessionToken = null;
      unauthorizedHandler?.({ code, message });
    }

    throw new ApiError(res.status, code, message, remediation);
  }

  return data as T;
}

export async function downloadAuthenticatedFile(url: string, fallbackFileName: string): Promise<void> {
  const headers = buildAuthHeaders();
  let res: Response;
  try {
    res = await fetch(url, {
      method: 'GET',
      headers,
      credentials: 'include',
    });
  } catch {
    throw new ApiError(0, 'NETWORK_ERROR', 'Network error while downloading file.');
  }

  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    const code = String((data as { code?: string }).code || 'DOWNLOAD_ERROR');
    const message = String((data as { error?: string }).error || `Download failed (${res.status})`);
    if (res.status === 401) {
      inMemorySessionToken = null;
      unauthorizedHandler?.({ code, message });
    }
    throw new ApiError(res.status, code, message);
  }

  const blob = await res.blob();
  const disposition = res.headers.get('content-disposition') || '';
  const match = disposition.match(/filename\*?=(?:UTF-8'')?"?([^";\n]+)"?/i);
  const fileName = match ? decodeURIComponent(match[1]) : fallbackFileName;

  const objectUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = objectUrl;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(objectUrl);
}

export async function fetchAuthenticatedBlobUrl(url: string, signal?: AbortSignal): Promise<string> {
  const headers = buildAuthHeaders();
  const res = await fetch(url, {
    method: 'GET',
    headers,
    credentials: 'include',
    signal,
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    const code = String((data as { code?: string }).code || 'MEDIA_LOAD_ERROR');
    const message = String((data as { error?: string }).error || `Failed to load media (${res.status})`);
    if (res.status === 401) {
      inMemorySessionToken = null;
      unauthorizedHandler?.({ code, message });
    }
    throw new ApiError(res.status, code, message);
  }
  const blob = await res.blob();
  return URL.createObjectURL(blob);
}

export async function stopChatStream(
  streamId: string
): Promise<{ ok: boolean; stopped: boolean; messageId?: string | null }> {
  try {
    return await apiRequest<{ ok: boolean; stopped: boolean; messageId?: string | null }>('/api/chat/stop', {
      method: 'POST',
      body: JSON.stringify({ streamId }),
    });
  } catch {
    return { ok: false, stopped: false, messageId: null };
  }
}

export async function streamSseRequest(
  path: string,
  body: Record<string, unknown>,
  handlers: {
    signal?: AbortSignal;
    onMeta?: (data: {
      conversationId: string;
      userMessageId?: string | null;
      streamId?: string;
      aiMode?: AiMode;
      aiVersion?: string;
    }) => void;
    onTool?: (data: ToolProgressEvent) => void;
    onToken?: (token: string) => void;
    onDone?: (data: {
      conversationId: string;
      messageId: string;
      modelId: string;
      aiMode?: AiMode;
      aiVersion?: string;
      generatedFiles?: GeneratedAssetRecord[];
      webSources?: WebSourceCitation[];
      mediaJob?: ActiveMediaJobInfo;
      finalContent?: string;
      stopped?: boolean;
    }) => void;
    onError?: (err: { code: string; error: string; remediation?: string; conversationId?: string }) => void;
  }
): Promise<void> {
  const headers = buildAuthHeaders({
    'Content-Type': 'application/json',
    Accept: 'text/event-stream',
  });

  let res: Response;
  try {
    res = await fetch(path, {
      method: 'POST',
      credentials: 'include',
      signal: handlers.signal,
      headers,
      body: JSON.stringify(body),
    });
  } catch (err) {
    if (handlers.signal?.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
      throw err;
    }
    handlers.onError?.({
      code: 'NETWORK_ERROR',
      error: 'Unable to reach MoonPro chat service due to a network connection error.',
      remediation: 'Check your internet connection and verify the MoonPro server is running.',
    });
    return;
  }

  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    const code = String((data as { code?: string }).code || (res.status === 401 ? 'AUTHENTICATION_REQUIRED' : 'HTTP_ERROR'));
    const error = String(
      (data as { error?: string }).error ||
        (res.status === 401 ? 'Your session has expired. Please sign in again.' : `Server error (${res.status})`)
    );
    const remediation =
      (data as { remediation?: string }).remediation ||
      (res.status === 401 ? 'Sign in again to restore your MoonPro chat session.' : undefined);

    if (res.status === 401) {
      inMemorySessionToken = null;
      unauthorizedHandler?.({ code, message: error });
    }

    handlers.onError?.({ code, error, remediation });
    return;
  }

  if (!res.body) {
    handlers.onError?.({ code: 'EMPTY_STREAM', error: 'Server returned an empty stream.' });
    return;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let currentEvent = 'message';

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() || '';

    for (const line of lines) {
      if (line.startsWith('event:')) {
        currentEvent = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        const raw = line.slice(5).trim();
        if (!raw) continue;
        try {
          const parsed = JSON.parse(raw);
          if (currentEvent === 'meta') handlers.onMeta?.(parsed);
          else if (currentEvent === 'tool') handlers.onTool?.(parsed as ToolProgressEvent);
          else if (currentEvent === 'token') handlers.onToken?.(String(parsed.token || ''));
          else if (currentEvent === 'done') handlers.onDone?.(parsed);
          else if (currentEvent === 'error') handlers.onError?.(parsed);
        } catch {
          // ignore malformed SSE chunk
        }
      } else if (line.trim() === '') {
        currentEvent = 'message';
      }
    }
  }
}

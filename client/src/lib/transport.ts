// client/src/lib/transport.ts
// The only door to the network in the client. Every request, every event
// stream and every "open or download this API address" goes through this
// module; the ESLint config forbids fetch/EventSource/WebSocket and API links
// everywhere else in client/src.
//
// A demo can be plugged in once, before the first render, with installDemo().
// With a demo installed nothing falls through to the network, whatever the
// address is: apiFetch/apiFetchRaw answer from the demo, openEventStream
// returns the demo's stream and openOrDownloadApiUrl downloads the demo's
// answer as a file.

// Runtime base: allow server to set window.__CY_API_BASE__
const runtimeBase =
  typeof window !== 'undefined' && window.__CY_API_BASE__
    ? window.__CY_API_BASE__
    : '';

// `env?.`: import.meta.env only exists under Vite (not in node unit tests).
const envBase = import.meta.env?.VITE_API_BASE;
const API_BASE_RAW = (envBase?.trim() || runtimeBase || '/api').replace(/\/+$/, '');

export const API_BASE = API_BASE_RAW;

// Build a fully-qualified API path: accepts '/x', 'x', or 'http(s)://...'
function buildApiUrl(path: string): string {
  if (!path) return API_BASE;
  if (/^https?:\/\//i.test(path)) return path;
  const p = ('/' + path).replace(/\/{2,}/g, '/');
  // If API_BASE already includes /api, don't duplicate it
  return API_BASE + (p.startsWith('/api/') ? p.slice(4) : p);
}

// `env?.`: import.meta.env only exists under Vite (not in node unit tests).
const AUTH_DISABLED = import.meta.env?.VITE_AUTH_DISABLED === 'true';

export class ApiError extends Error {
  constructor(
    public status: number | string,
    public body: string,
    message?: string
  ) {
    super(message || `API Error ${status}`);
    this.name = 'ApiError';
  }
}

/**
 * A plugged-in demo answers every transport call from memory. It must never
 * touch the network, cookies or the storage of the real app.
 */
export interface DemoTransport {
  /** Answer an API request for the given fully-qualified URL. */
  fetch(url: string, init?: RequestInit): Promise<Response>;
  /** Open an event stream for the given fully-qualified URL. */
  openStream(url: string, init?: { withCredentials?: boolean }): EventSource;
  /** Open or download an API address (window.open or an anchor download). */
  openOrDownload(url: string, opts?: { downloadName?: string }): void;
}

let demoTransport: DemoTransport | null = null;

/**
 * Plug a demo in. May be called once, before the first render; every later
 * call throws, so a demo can never be forgotten half-installed or replaced.
 */
export function installDemo(transport: DemoTransport): void {
  if (demoTransport) {
    throw new Error('installDemo: a demo is already installed for this page load');
  }
  demoTransport = transport;
}

/** True when a demo transport is installed (all network calls are answered locally). */
export function demoInstalled(): boolean {
  return demoTransport !== null;
}

/**
 * Raw transport call: the only place `fetch` is called. With a demo installed
 * the demo answers; otherwise the request goes to the network.
 */
export async function apiFetchRaw(
  path: string,
  options?: RequestInit
): Promise<Response> {
  const url = buildApiUrl(path);
  if (demoTransport) {
    return demoTransport.fetch(url, options);
  }
  return fetch(url, options ?? {});
}

/**
 * Centralized fetch wrapper that:
 * - Respects VITE_AUTH_DISABLED for auth endpoints
 * - Validates JSON responses (rejects HTML 502 bodies)
 * - Provides consistent error handling
 * - Supports cache control for auth endpoints
 */
export async function apiFetch(
  path: string,
  options?: RequestInit
): Promise<Response> {
  // Skip auth requests when auth is disabled
  if (AUTH_DISABLED && path.startsWith('/auth')) {
    throw new ApiError('disabled', '', 'Authentication is disabled in this environment');
  }

  const url = buildApiUrl(path);

  const headers: HeadersInit = {
    'Accept': 'application/json',
    ...(options?.headers as Record<string, string> || {}),
  };

  // Force no-store cache for auth endpoints to avoid stale sessions
  const isAuthEndpoint = path.includes('/auth/');
  const fetchOptions: RequestInit = {
    ...options,
    headers,
    credentials: options?.credentials || 'include',
    ...(isAuthEndpoint && { cache: 'no-store' }),
  };

  let res: Response;
  try {
    res = demoTransport
      ? await demoTransport.fetch(url, fetchOptions)
      : await fetch(url, fetchOptions);

    // Check if response is JSON
    const contentType = res.headers.get('content-type') || '';
    const isJson = contentType.includes('application/json');

    if (!res.ok) {
      const body = await res.text();

      // If we got HTML/text instead of JSON, it's likely a proxy error (502, etc.)
      if (!isJson && (body.includes('<!DOCTYPE') || body.includes('<html'))) {
        throw new ApiError(
          res.status,
          body.slice(0, 500),
          `API unavailable (${res.status}). The server may be offline.`
        );
      }

      throw new ApiError(res.status, body, `API Error ${res.status}: ${body.slice(0, 200)}`);
    }

    // Validate that successful responses are JSON when expected
    if (!isJson) {
      const body = await res.text().catch(() => '');
      throw new ApiError(
        'not-json',
        body.slice(0, 500),
        `Expected JSON response but got ${contentType.split(';')[0]} @ ${url}. Snippet: ${body.slice(0, 120)}...`
      );
    }

    return res;
  } catch (err) {
    if (err instanceof ApiError) {
      throw err;
    }
    // Network errors, CORS, etc.
    throw new ApiError('network', '', err instanceof Error ? err.message : 'Network error');
  }
}

/**
 * The only place `EventSource` is constructed. With a demo installed the
 * demo's stream is returned instead; it offers the small part of the
 * EventSource interface the app uses (addEventListener/close).
 */
export function openEventStream(
  url: string,
  init?: { withCredentials?: boolean }
): EventSource {
  if (demoTransport) {
    return demoTransport.openStream(url, init);
  }
  return new EventSource(url, init);
}

/**
 * Open or download an API address: a new tab when no file name is given, an
 * anchor download otherwise. With a demo installed the demo's answer is
 * downloaded as a blob file, so no request and no new tab ever leave the page.
 */
export function openOrDownloadApiUrl(
  url: string,
  opts?: { downloadName?: string }
): void {
  if (demoTransport) {
    demoTransport.openOrDownload(url, opts);
    return;
  }
  if (opts?.downloadName) {
    const a = document.createElement('a');
    a.href = url;
    a.download = opts.downloadName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    return;
  }
  window.open(url, '_blank');
}

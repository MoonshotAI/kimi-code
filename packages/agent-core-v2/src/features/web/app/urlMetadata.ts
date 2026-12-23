import { parseHTML as rawParseHTML } from 'linkedom';

import { Error2 } from '#/errors';

import { WebErrors } from './errors';

interface DomElementLike {
  textContent: string | null;
  querySelector(selector: string): DomElementLike | null;
  getAttribute(name: string): string | null;
}

const parseHTML = rawParseHTML as unknown as (html: string) => { document: DomElementLike };

export interface UrlMetadata {
  url: string;
  title: string | null;
  siteName: string | null;
}

export interface FetchUrlMetadataOptions {
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  maxBytes?: number;
}

const DEFAULT_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const DEFAULT_TIMEOUT_MS = 5_000;
const DEFAULT_MAX_BYTES = 256 * 1024;
const MAX_REDIRECT_HOPS = 5;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const LOGIN_PATH_PATTERN = /log-?in|sign-?in|sign_in|logon|sso|oauth|authorize/i;

function parseHttpUrl(raw: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error2(WebErrors.codes.WEB_INVALID_URL, `Invalid URL: "${raw}"`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error2(WebErrors.codes.WEB_INVALID_URL, `Unsupported URL scheme "${parsed.protocol}"`);
  }
  return parsed;
}

function normalizeText(value: string | null | undefined): string | null {
  const trimmed = value?.replace(/\s+/g, ' ').trim() ?? '';
  return trimmed.length > 0 ? trimmed : null;
}

export function extractHtmlMetadata(html: string): { title: string | null; siteName: string | null } {
  const { document } = parseHTML(html);
  const metaContent = (selector: string): string | null =>
    normalizeText(document.querySelector(selector)?.getAttribute('content'));
  const title =
    metaContent('meta[property="og:title"]') ??
    normalizeText(document.querySelector('title')?.textContent) ??
    metaContent('meta[name="twitter:title"]');
  const siteName = metaContent('meta[property="og:site_name"]') ?? metaContent('meta[name="application-name"]');
  return { title, siteName };
}

interface ByteStreamReader {
  read(): Promise<{ done: boolean; value?: Uint8Array }>;
  cancel(): Promise<void>;
}

function isLoginRedirect(original: URL, final: URL): boolean {
  if (LOGIN_PATH_PATTERN.test(final.pathname)) return true;
  const target = `${original.host}${original.pathname}`;
  for (const value of final.searchParams.values()) {
    if (value.includes(target)) return true;
  }
  return false;
}

async function readHeadPrefix(response: Response, maxBytes: number): Promise<string> {
  const decoder = new TextDecoder('utf-8');
  const body = response.body as unknown as { getReader(): ByteStreamReader } | null;
  if (body === null) return '';
  const reader = body.getReader();
  let received = 0;
  let out = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done || value === undefined) break;
      received += value.byteLength;
      const chunk = received > maxBytes ? value.subarray(0, value.byteLength - (received - maxBytes)) : value;
      out += decoder.decode(chunk, { stream: true });
      if (received >= maxBytes || /<\/head\s*>/i.test(out)) break;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return out + decoder.decode();
}

export async function fetchUrlMetadata(rawUrl: string, options: FetchUrlMetadataOptions = {}): Promise<UrlMetadata> {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  const timeout = AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const signal = options.signal === undefined ? timeout : AbortSignal.any([options.signal, timeout]);
  const original = parseHttpUrl(rawUrl);
  let current = original.toString();
  for (let redirects = 0; ; redirects += 1) {
    const response = await fetchImpl(current, {
      method: 'GET',
      headers: {
        'User-Agent': DEFAULT_USER_AGENT,
        Accept: 'text/html,application/xhtml+xml',
      },
      redirect: 'manual',
      signal,
    });
    if (REDIRECT_STATUSES.has(response.status)) {
      const location = response.headers.get('location');
      await response.body?.cancel().catch(() => {});
      if (location === null || redirects >= MAX_REDIRECT_HOPS) return { url: current, title: null, siteName: null };
      current = parseHttpUrl(new URL(location, current).toString()).toString();
      continue;
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      return { url: current, title: null, siteName: null };
    }
    const contentType = (response.headers.get('content-type') ?? '').toLowerCase();
    if (contentType !== '' && !contentType.includes('text/html') && !contentType.includes('application/xhtml+xml')) {
      await response.body?.cancel().catch(() => {});
      return { url: current, title: null, siteName: null };
    }
    if (redirects > 0 && isLoginRedirect(original, new URL(current))) {
      await response.body?.cancel().catch(() => {});
      return { url: current, title: null, siteName: null };
    }
    const html = await readHeadPrefix(response, maxBytes);
    return { url: current, ...extractHtmlMetadata(html) };
  }
}

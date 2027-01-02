import { basename } from 'node:path';

import { MEDIA_SNIFF_BYTES, sniffMediaFromMagic } from './file-type';
import { normalizeImageMime } from './image-format-policy';
import { mediaExtensionForMime } from './mediaRef';

export const REMOTE_IMAGE_MAX_BYTES = 20 * 1024 * 1024;
export const REMOTE_IMAGE_TIMEOUT_MS = 15_000;

const REMOTE_IMAGE_MAX_REDIRECTS = 5;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const REMOTE_IMAGE_USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const REMOTE_IMAGE_ACCEPT = 'image/avif,image/webp,image/png,image/jpeg,image/*,*/*;q=0.8';

export interface RemoteImageDownload {
  readonly bytes: Buffer;
  readonly mimeType: string;
  readonly filename: string;
}

export interface FetchRemoteImageOptions {
  readonly signal?: AbortSignal;
  readonly maxBytes?: number;
  readonly timeoutMs?: number;
  readonly fetchImpl?: typeof fetch;
}

export class RemoteImageFetchError extends Error {
  constructor(
    message: string,
    readonly invalidContent: boolean = false,
  ) {
    super(message);
    this.name = 'RemoteImageFetchError';
  }
}

export function isHttpUrl(url: string): boolean {
  return /^https?:\/\//i.test(url);
}

export async function fetchRemoteImage(
  url: string,
  options: FetchRemoteImageOptions = {},
): Promise<RemoteImageDownload> {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const maxBytes = options.maxBytes ?? REMOTE_IMAGE_MAX_BYTES;
  const timeoutMs = options.timeoutMs ?? REMOTE_IMAGE_TIMEOUT_MS;
  const timeout = AbortSignal.timeout(timeoutMs);
  const signal = options.signal === undefined ? timeout : AbortSignal.any([options.signal, timeout]);
  try {
    let currentUrl = url;
    for (let redirects = 0; ; redirects += 1) {
      assertHttpUrl(currentUrl);
      const response = await fetchImpl(currentUrl, {
        method: 'GET',
        headers: { 'User-Agent': REMOTE_IMAGE_USER_AGENT, Accept: REMOTE_IMAGE_ACCEPT },
        redirect: 'manual',
        signal,
      });
      if (REDIRECT_STATUSES.has(response.status)) {
        const location = response.headers.get('location');
        await response.body?.cancel().catch(() => undefined);
        if (location === null) {
          throw new RemoteImageFetchError(`HTTP ${String(response.status)} redirect missing Location`);
        }
        if (redirects >= REMOTE_IMAGE_MAX_REDIRECTS) {
          throw new RemoteImageFetchError(`too many redirects (limit ${String(REMOTE_IMAGE_MAX_REDIRECTS)})`);
        }
        currentUrl = new URL(location, currentUrl).toString();
        continue;
      }
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        throw new RemoteImageFetchError(`HTTP ${String(response.status)}`);
      }
      const bytes = await readBoundedBody(response, maxBytes);
      const sniffed = sniffMediaFromMagic(bytes.subarray(0, MEDIA_SNIFF_BYTES));
      if (sniffed?.kind !== 'image') {
        throw new RemoteImageFetchError('response body is not an image', true);
      }
      const mimeType = normalizeImageMime(sniffed.mimeType);
      return { bytes, mimeType, filename: remoteImageFilename(currentUrl, mimeType) };
    }
  } catch (error) {
    options.signal?.throwIfAborted();
    if (error instanceof RemoteImageFetchError) throw error;
    if (timeout.aborted) {
      throw new RemoteImageFetchError(`download timed out after ${String(timeoutMs)}ms`);
    }
    throw new RemoteImageFetchError(error instanceof Error ? error.message : String(error));
  }
}

function assertHttpUrl(raw: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new RemoteImageFetchError('invalid URL');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new RemoteImageFetchError(`unsupported URL scheme "${parsed.protocol}"`);
  }
  return parsed;
}

async function readBoundedBody(response: Response, maxBytes: number): Promise<Buffer> {
  const limitText = formatByteLimit(maxBytes);
  const contentLength = response.headers.get('content-length');
  if (contentLength !== null) {
    const declared = Number(contentLength);
    if (Number.isFinite(declared) && declared > maxBytes) {
      await response.body?.cancel().catch(() => undefined);
      throw new RemoteImageFetchError(`image exceeds the ${limitText} limit`);
    }
  }
  if (response.body === null) {
    throw new RemoteImageFetchError('empty response body', true);
  }
  const reader = (response.body as ReadableStream<Uint8Array>).getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value === undefined || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new RemoteImageFetchError(`image exceeds the ${limitText} limit`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  if (total === 0) {
    throw new RemoteImageFetchError('empty response body', true);
  }
  return Buffer.concat(chunks, total);
}

function formatByteLimit(maxBytes: number): string {
  if (maxBytes >= 1024 * 1024 && maxBytes % (1024 * 1024) === 0) {
    return `${String(maxBytes / (1024 * 1024))} MB`;
  }
  return `${String(maxBytes)} bytes`;
}

function remoteImageFilename(rawUrl: string, mimeType: string): string {
  const ext = mediaExtensionForMime(mimeType) ?? '.png';
  try {
    const name = basename(new URL(rawUrl).pathname);
    if (name.length > 0 && name.length <= 128 && name.toLowerCase().endsWith(ext)) return name;
  } catch {
  }
  return `remote-image${ext}`;
}

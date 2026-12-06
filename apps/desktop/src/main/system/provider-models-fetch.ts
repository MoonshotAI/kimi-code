import { readFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { homedir } from 'node:os';
import { resolve as resolvePath } from 'node:path';
import { rootCertificates } from 'node:tls';
import { net } from 'electron';

export interface ProviderModelsFetchRequest {
  url: string;
  headers: Record<string, string>;
  timeoutMs: number;
  caCert?: string;
}

export type ProviderModelsFetchResult =
  | { ok: true; status: number; body: string }
  | { ok: false; kind: 'timeout' | 'network'; detail?: string };

const MAX_TIMEOUT_MS = 30_000;
const MAX_HEADERS = 64;
const MAX_HEADER_NAME_LENGTH = 256;
const MAX_HEADER_VALUE_LENGTH = 16_384;
const MAX_BODY_LENGTH = 1_048_576;
const MAX_CA_CERT_PATH_LENGTH = 4_096;

const TLS_ERR_CODE_RE =
  /^(CERT_|DEPTH_ZERO_SELF_SIGNED_CERT$|ERR_TLS_CERT_ALTNAME_INVALID$|SELF_SIGNED_CERT_IN_CHAIN$|UNABLE_TO_GET_ISSUER_CERT|UNABLE_TO_VERIFY_LEAF_SIGNATURE$|ERR_OSSL_X509)/;

export function asProviderModelsFetchRequest(value: unknown): ProviderModelsFetchRequest | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const url = raw['url'];
  if (typeof url !== 'string' || url === '') return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  const headers: Record<string, string> = {};
  const rawHeaders = raw['headers'];
  if (rawHeaders !== undefined) {
    if (rawHeaders === null || typeof rawHeaders !== 'object' || Array.isArray(rawHeaders)) {
      return null;
    }
    const entries = Object.entries(rawHeaders as Record<string, unknown>);
    if (entries.length > MAX_HEADERS) return null;
    for (const [name, headerValue] of entries) {
      if (
        typeof headerValue !== 'string' ||
        name.length > MAX_HEADER_NAME_LENGTH ||
        headerValue.length > MAX_HEADER_VALUE_LENGTH
      ) {
        return null;
      }
      headers[name] = headerValue;
    }
  }
  const rawTimeout = raw['timeoutMs'];
  const timeoutMs =
    typeof rawTimeout === 'number' && Number.isFinite(rawTimeout)
      ? Math.min(Math.max(Math.floor(rawTimeout), 1), MAX_TIMEOUT_MS)
      : MAX_TIMEOUT_MS;
  const rawCaCert = raw['caCert'];
  if (rawCaCert !== undefined && typeof rawCaCert !== 'string') return null;
  const trimmedCaCert = typeof rawCaCert === 'string' ? rawCaCert.trim() : '';
  if (trimmedCaCert.length > MAX_CA_CERT_PATH_LENGTH) return null;
  return {
    url: parsed.toString(),
    headers,
    timeoutMs,
    ...(trimmedCaCert !== '' ? { caCert: trimmedCaCert } : {}),
  };
}

function resolveCaCertPath(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (trimmed === '~') return homedir();
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return resolvePath(homedir(), trimmed.slice(2));
  }
  return resolvePath(trimmed);
}

function isTimeoutError(err: unknown): boolean {
  return (
    err instanceof Error &&
    (err.name === 'TimeoutError' || err.name === 'AbortError')
  );
}

function formatTlsErrorDetail(err: unknown): string | undefined {
  let current: unknown = err;
  for (let depth = 0; depth < 6 && current !== null && typeof current === 'object'; depth += 1) {
    const record = current as { code?: unknown; message?: unknown; cause?: unknown };
    if (typeof record.code === 'string' && TLS_ERR_CODE_RE.test(record.code)) {
      return `TLS certificate verification failed (${record.code}). Configure CA Certificate Path or NODE_EXTRA_CA_CERTS.`;
    }
    if (typeof record.message === 'string' && /ERR_CERT_|CERT_/.test(record.message)) {
      return `TLS certificate verification failed (${record.message}). Configure CA Certificate Path or NODE_EXTRA_CA_CERTS.`;
    }
    current = record.cause;
  }
  return undefined;
}

async function fetchWithCustomCa(
  request: ProviderModelsFetchRequest,
  caCertPath: string,
): Promise<{ status: number; body: string }> {
  const resolved = resolveCaCertPath(caCertPath);
  const pem = readFileSync(resolved, 'utf8');
  if (pem.trim() === '') {
    throw new Error(`CA certificate file "${resolved}" is empty.`);
  }
  const ca = [...rootCertificates, pem];
  const parsed = new URL(request.url);
  const signal = AbortSignal.timeout(request.timeoutMs);

  return new Promise<{ status: number; body: string }>((resolvePromise, rejectPromise) => {
    const req =
      parsed.protocol === 'https:'
        ? httpsRequest(parsed, { method: 'GET', headers: request.headers, ca, signal })
        : httpRequest(parsed, { method: 'GET', headers: request.headers, signal });

    req.on('response', (res) => {
      const chunks: Buffer[] = [];
      let byteLen = 0;
      res.on('data', (chunk: Buffer) => {
        if (byteLen < MAX_BODY_LENGTH) {
          chunks.push(chunk);
          byteLen += chunk.length;
        }
      });
      res.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8').slice(0, MAX_BODY_LENGTH);
        resolvePromise({ status: res.statusCode ?? 0, body });
      });
      res.on('error', rejectPromise);
    });
    req.on('error', rejectPromise);
    req.end();
  });
}

export async function fetchProviderModelsViaNet(
  request: ProviderModelsFetchRequest,
): Promise<ProviderModelsFetchResult> {
  try {
    if (request.caCert !== undefined && request.caCert !== '') {
      const res = await fetchWithCustomCa(request, request.caCert);
      return { ok: true, status: res.status, body: res.body };
    }
    const response = await net.fetch(request.url, {
      method: 'GET',
      headers: request.headers,
      signal: AbortSignal.timeout(request.timeoutMs),
    });
    const body = (await response.text()).slice(0, MAX_BODY_LENGTH);
    return { ok: true, status: response.status, body };
  } catch (err) {
    if (isTimeoutError(err)) return { ok: false, kind: 'timeout' };
    const tlsDetail = formatTlsErrorDetail(err);
    if (tlsDetail !== undefined) return { ok: false, kind: 'network', detail: tlsDetail };
    if (request.caCert !== undefined && request.caCert !== '' && err instanceof Error) {
      return { ok: false, kind: 'network', detail: err.message };
    }
    return { ok: false, kind: 'network' };
  }
}
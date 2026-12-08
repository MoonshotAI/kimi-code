import type { FetchedProviderModel, FetchProviderModelsResult } from './types';

export const NEXT_MODELS_CANDIDATE = 'nextCandidate';

function modelIdFromEntry(entry: unknown): FetchedProviderModel | null {
  if (entry === null || typeof entry !== 'object') return null;
  const record = entry as Record<string, unknown>;
  const raw = record['slug'] ?? record['id'] ?? record['name'];
  if (typeof raw !== 'string') return null;
  const stripped = raw.startsWith('models/') ? raw.slice('models/'.length) : raw;
  const id = stripped.trim();
  if (id === '') return null;
  const ownedBy = record['owned_by'];
  return ownedBy === undefined ? { id } : { id, ...(typeof ownedBy === 'string' ? { ownedBy } : {}) };
}

export function parseModelsResponseBody(body: string): FetchedProviderModel[] | null {
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    return null;
  }
  if (json === null || typeof json !== 'object') return null;
  const record = json as Record<string, unknown>;
  const entries = Array.isArray(record['data'])
    ? record['data']
    : Array.isArray(record['models'])
      ? record['models']
      : null;
  if (entries === null) return null;
  const models: FetchedProviderModel[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    const parsed = modelIdFromEntry(entry);
    if (parsed === null || seen.has(parsed.id)) continue;
    seen.add(parsed.id);
    models.push(parsed);
  }
  return models.toSorted((a, b) => a.id.localeCompare(b.id));
}

export function redactApiKey(
  text: string,
  apiKey?: string,
  headerSecrets: Iterable<string> = [],
): string {
  const secrets = new Set<string>();
  const key = apiKey?.trim();
  if (key !== undefined && key !== '') secrets.add(key);
  for (const secret of headerSecrets) {
    const trimmed = secret.trim();
    if (trimmed !== '') secrets.add(trimmed);
  }
  let out = text;
  for (const secret of [...secrets].toSorted((a, b) => b.length - a.length)) {
    out = out.replaceAll(secret, '[REDACTED]');
    const encoded = encodeURIComponent(secret);
    if (encoded !== secret) out = out.replaceAll(encoded, '[REDACTED]');
  }
  return out;
}

export function isModelsTimeoutError(err: unknown, depth = 0): boolean {
  if (depth > 4 || err === null || typeof err !== 'object') return false;
  const record = err as { name?: unknown; code?: unknown; cause?: unknown; errors?: unknown };
  if (record.name === 'TimeoutError' || record.name === 'AbortError') return true;
  if (
    record.code === 'UND_ERR_HEADERS_TIMEOUT' ||
    record.code === 'UND_ERR_CONNECT_TIMEOUT' ||
    record.code === 'ETIMEDOUT'
  ) {
    return true;
  }
  if (Array.isArray(record.errors) && record.errors.some((item) => isModelsTimeoutError(item, depth + 1))) {
    return true;
  }
  return record.cause !== undefined && record.cause !== err && isModelsTimeoutError(record.cause, depth + 1);
}

function collectErrorMessages(err: unknown, depth: number): string[] {
  if (depth > 3 || err === null || typeof err !== 'object') return [];
  const record = err as { message?: unknown; code?: unknown; cause?: unknown; errors?: unknown };
  const code = typeof record.code === 'string' && record.code !== '' ? record.code : undefined;
  const rawMessage =
    typeof record.message === 'string' && record.message !== '' && record.message !== 'fetch failed'
      ? record.message
      : undefined;
  const own =
    rawMessage !== undefined
      ? code !== undefined && !rawMessage.includes(code)
        ? `${code}: ${rawMessage}`
        : rawMessage
      : code;
  const nested = Array.isArray(record.errors)
    ? record.errors.flatMap((item) => collectErrorMessages(item, depth + 1))
    : collectErrorMessages(record.cause, depth + 1);
  return own === undefined ? nested : [own, ...nested];
}

export function describeModelsNetworkError(
  err: unknown,
  apiKey?: string,
  headerSecrets: Iterable<string> = [],
): string {
  const parts = collectErrorMessages(err, 0);
  if (parts.length === 0 && err instanceof Error && err.message !== '') parts.push(err.message);
  if (parts.length === 0 && typeof err === 'string' && err !== '') parts.push(err);
  const detail = parts.length > 0 ? [...new Set(parts)].slice(0, 2).join('; ') : 'Network request failed';
  return redactApiKey(detail, apiKey, headerSecrets).slice(0, 512);
}

export function classifyModelsResponse(
  status: number,
  body: string,
  apiKey?: string,
  headerSecrets: Iterable<string> = [],
): FetchProviderModelsResult | typeof NEXT_MODELS_CANDIDATE {
  if (status === 401 || status === 403) {
    return {
      ok: false,
      kind: 'auth',
      status,
      detail: `Upstream returned HTTP ${status} (${status === 401 ? 'Unauthorized' : 'Forbidden'})`,
    };
  }
  if (status === 404 || status === 405) return NEXT_MODELS_CANDIDATE;
  if (status < 200 || status >= 300) {
    const detail = redactApiKey(body, apiKey, headerSecrets).slice(0, 512);
    return { ok: false, kind: 'http', status, ...(detail !== '' ? { detail } : {}) };
  }
  const models = parseModelsResponseBody(body);
  if (models === null) {
    return {
      ok: false,
      kind: 'parse',
      detail: 'Expected a JSON object with a data or models array',
    };
  }
  return { ok: true, models };
}

export const TOWER_OVERLOAD_BASE_BACKOFF_MS = 60_000;
export const TOWER_OVERLOAD_MAX_BACKOFF_MS = 15 * 60_000;
export const TOWER_QUOTA_BASE_BACKOFF_MS = 15 * 60_000;
export const TOWER_QUOTA_MAX_BACKOFF_MS = 2 * 60 * 60_000;
export const TOWER_RETRY_AFTER_BUFFER_MS = 5_000;

const MAX_ERROR_CAUSE_DEPTH = 8;
const QUOTA_PROVIDER_ERROR_CODES = new Set([
  'exceeded_current_quota_error',
  'insufficient_quota',
]);
const OVERLOAD_PROVIDER_ERROR_CODES = new Set([
  'overloaded_error',
  'engine_overloaded_error',
]);
const TRANSIENT_PROVIDER_STATUS_CODES = new Set([408, 429, 500, 502, 503, 504, 529]);

export type TowerWakeFailureKind = 'overloaded' | 'quota_exhausted';

export interface TowerWakeFailure {
  readonly kind: TowerWakeFailureKind;
  readonly retryAfterMs?: number;
}

export function readTowerWakeFailure(error: unknown): TowerWakeFailure | undefined {
  for (let current = error, depth = 0; current !== undefined && depth < MAX_ERROR_CAUSE_DEPTH; depth += 1) {
    if (typeof current !== 'object' || current === null) return undefined;
    const record = current as Record<string, unknown>;
    const kind = classifyRecord(record);
    if (kind !== undefined) {
      const details =
        typeof record['details'] === 'object' && record['details'] !== null
          ? (record['details'] as Record<string, unknown>)
          : undefined;
      const retryAfterMs =
        readRetryAfterMs(record) ?? (details === undefined ? undefined : readRetryAfterMs(details));
      return retryAfterMs === undefined ? { kind } : { kind, retryAfterMs };
    }
    current = record['cause'];
  }
  return undefined;
}

export function towerOverloadBackoffMs(failures: number, retryAfterMs?: number): number {
  return backoffMs(failures, TOWER_OVERLOAD_BASE_BACKOFF_MS, TOWER_OVERLOAD_MAX_BACKOFF_MS, retryAfterMs);
}

export function towerQuotaBackoffMs(failures: number, retryAfterMs?: number): number {
  return backoffMs(failures, TOWER_QUOTA_BASE_BACKOFF_MS, TOWER_QUOTA_MAX_BACKOFF_MS, retryAfterMs);
}

function classifyRecord(record: Record<string, unknown>): TowerWakeFailureKind | undefined {
  const details =
    typeof record['details'] === 'object' && record['details'] !== null
      ? (record['details'] as Record<string, unknown>)
      : undefined;
  const providerErrorCode =
    typeof record['code'] === 'string' ? record['code'] : undefined;
  const detailProviderCode =
    typeof details?.['providerErrorCode'] === 'string' ? details['providerErrorCode'] : undefined;

  if (
    record['kind'] === 'quota_exhausted' ||
    record['code'] === 'quota_exhausted' ||
    record['name'] === 'APIProviderQuotaExhaustedError' ||
    (providerErrorCode !== undefined && QUOTA_PROVIDER_ERROR_CODES.has(providerErrorCode)) ||
    (detailProviderCode !== undefined && QUOTA_PROVIDER_ERROR_CODES.has(detailProviderCode))
  ) {
    return 'quota_exhausted';
  }

  const statusCode = readStatusCode(record) ?? readStatusCode(details);
  if (
    record['kind'] === 'overloaded' ||
    record['kind'] === 'rate_limit' ||
    record['kind'] === 'connection' ||
    record['kind'] === 'timeout' ||
    record['code'] === 'provider.overloaded' ||
    record['code'] === 'provider.rate_limit' ||
    record['code'] === 'provider.connection_error' ||
    record['name'] === 'APIProviderOverloadedError' ||
    record['name'] === 'APIProviderRateLimitError' ||
    record['name'] === 'APIConnectionError' ||
    record['name'] === 'APITimeoutError' ||
    (providerErrorCode !== undefined && OVERLOAD_PROVIDER_ERROR_CODES.has(providerErrorCode)) ||
    (detailProviderCode !== undefined && OVERLOAD_PROVIDER_ERROR_CODES.has(detailProviderCode)) ||
    (statusCode !== undefined && TRANSIENT_PROVIDER_STATUS_CODES.has(statusCode))
  ) {
    return 'overloaded';
  }
  return undefined;
}

function readStatusCode(source: Record<string, unknown> | undefined): number | undefined {
  if (source === undefined) return undefined;
  const value = source['statusCode'] ?? source['status'];
  return typeof value === 'number' ? value : undefined;
}

function backoffMs(
  failures: number,
  baseMs: number,
  maxMs: number,
  retryAfterMs?: number,
): number {
  const exponent = Math.min(Math.max(0, failures - 1), 16);
  const exponential = Math.min(baseMs * 2 ** exponent, maxMs);
  if (retryAfterMs === undefined || !Number.isFinite(retryAfterMs) || retryAfterMs <= 0) {
    return exponential;
  }
  return Math.max(exponential, retryAfterMs + TOWER_RETRY_AFTER_BUFFER_MS);
}

function readRetryAfterMs(source: Record<string, unknown>): number | undefined {
  const direct = positiveMs(source['retryAfterMs']);
  if (direct !== undefined) return direct;
  const headers = source['headers'];
  if (typeof headers !== 'object' || headers === null) return undefined;
  const entries = Object.entries(headers as Record<string, unknown>);
  for (const [name, value] of entries) {
    if (typeof value !== 'string') continue;
    const lower = name.toLowerCase();
    if (lower === 'retry-after-ms') {
      const ms = positiveMs(Number(value.trim()));
      if (ms !== undefined) return ms;
    } else if (lower === 'retry-after') {
      const seconds = positiveMs(Number(value.trim()));
      if (seconds !== undefined) return seconds * 1000;
    }
  }
  return undefined;
}

function positiveMs(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
}

import { parseRetryAfterMs } from '@moonshot-ai/core/llm/protocol/kit/http';

export const TOWER_OVERLOAD_BASE_BACKOFF_MS = 60_000;
export const TOWER_OVERLOAD_MAX_BACKOFF_MS = 15 * 60_000;
export const TOWER_QUOTA_BASE_BACKOFF_MS = 15 * 60_000;
export const TOWER_QUOTA_MAX_BACKOFF_MS = 2 * 60 * 60_000;
export const TOWER_RETRY_AFTER_BUFFER_MS = 5_000;

const MAX_ERROR_CAUSE_DEPTH = 8;
const QUOTA_CODES = new Set(['quota_exhausted', 'exceeded_current_quota_error', 'insufficient_quota']);
const OVERLOAD_KINDS = new Set(['overloaded', 'rate_limit', 'connection', 'timeout']);
const OVERLOAD_CODES = new Set([
  'provider.overloaded',
  'provider.rate_limit',
  'provider.connection_error',
  'overloaded_error',
  'engine_overloaded_error',
]);
const OVERLOAD_NAMES = new Set([
  'APIProviderOverloadedError',
  'APIProviderRateLimitError',
  'APIConnectionError',
  'APITimeoutError',
]);
const TRANSIENT_STATUS_CODES = new Set([408, 429, 500, 502, 503, 504, 529]);

export type TowerWakeFailureKind = 'overloaded' | 'quota_exhausted';

export interface TowerWakeFailure {
  readonly kind: TowerWakeFailureKind;
  readonly retryAfterMs?: number;
}

export function readTowerWakeFailure(error: unknown): TowerWakeFailure | undefined {
  let current = asRecord(error);
  for (let depth = 0; current !== undefined && depth < MAX_ERROR_CAUSE_DEPTH; depth += 1) {
    const kind = classifyRecord(current);
    if (kind !== undefined) {
      const details = asRecord(current['details']);
      const retryAfterMs = readRetryAfterMs(current) ?? (details && readRetryAfterMs(details));
      return retryAfterMs === undefined ? { kind } : { kind, retryAfterMs };
    }
    current = asRecord(current['cause']);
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
  const details = asRecord(record['details']);
  const codes = [asString(record['code']), asString(details?.['providerErrorCode'])];
  if (
    record['kind'] === 'quota_exhausted' ||
    record['name'] === 'APIProviderQuotaExhaustedError' ||
    codes.some((code) => code !== undefined && QUOTA_CODES.has(code))
  ) {
    return 'quota_exhausted';
  }
  const kind = asString(record['kind']);
  const name = asString(record['name']);
  const statusCode = readStatusCode(record) ?? readStatusCode(details);
  if (
    (kind !== undefined && OVERLOAD_KINDS.has(kind)) ||
    (name !== undefined && OVERLOAD_NAMES.has(name)) ||
    codes.some((code) => code !== undefined && OVERLOAD_CODES.has(code)) ||
    (statusCode !== undefined && TRANSIENT_STATUS_CODES.has(statusCode))
  ) {
    return 'overloaded';
  }
  return undefined;
}

function backoffMs(failures: number, baseMs: number, maxMs: number, retryAfterMs?: number): number {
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
  const headers = asRecord(source['headers']);
  if (headers === undefined) return undefined;
  for (const [name, value] of Object.entries(headers)) {
    if (typeof value !== 'string') continue;
    const lower = name.toLowerCase();
    if (lower === 'retry-after-ms') {
      const parsed = positiveMs(Number(value.trim()));
      if (parsed !== undefined) return parsed;
    } else if (lower === 'retry-after') {
      const ms = parseRetryAfterMs({ 'retry-after': value });
      const parsed = ms === null ? undefined : positiveMs(ms);
      if (parsed !== undefined) return parsed;
    }
  }
  return undefined;
}

function readStatusCode(source: Record<string, unknown> | undefined): number | undefined {
  const value = source?.['statusCode'] ?? source?.['status'];
  return typeof value === 'number' ? value : undefined;
}

function positiveMs(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : undefined;
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

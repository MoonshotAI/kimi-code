import { describe, expect, it } from 'vitest';

import {
  TOWER_OVERLOAD_BASE_BACKOFF_MS,
  TOWER_OVERLOAD_MAX_BACKOFF_MS,
  TOWER_QUOTA_BASE_BACKOFF_MS,
  TOWER_QUOTA_MAX_BACKOFF_MS,
  TOWER_RETRY_AFTER_BUFFER_MS,
  readTowerWakeFailure,
  towerOverloadBackoffMs,
  towerQuotaBackoffMs,
} from '#/features/tower/wakeBackoff';

describe('readTowerWakeFailure — user quota exhaustion', () => {
  it.each([
    [
      'llm quota_exhausted',
      { kind: 'quota_exhausted', message: 'quota used', retryAfterMs: null, headers: null, retryable: false },
      { kind: 'quota_exhausted' },
    ],
    [
      'llm quota_exhausted with retryAfterMs',
      { kind: 'quota_exhausted', message: '5h quota reached', retryAfterMs: 3_600_000, headers: null, retryable: false },
      { kind: 'quota_exhausted', retryAfterMs: 3_600_000 },
    ],
    [
      'serialized quota_exhausted code',
      { code: 'quota_exhausted', message: 'exceeded your current quota', retryable: false },
      { kind: 'quota_exhausted' },
    ],
    [
      'serialized APIProviderQuotaExhaustedError name',
      { code: 'provider.api_error', name: 'APIProviderQuotaExhaustedError', message: 'insufficient balance', retryable: false },
      { kind: 'quota_exhausted' },
    ],
    [
      'exceeded_current_quota_error provider code in details even with 429 status',
      { code: 'provider.api_error', message: 'quota used', details: { statusCode: 429, providerErrorCode: 'exceeded_current_quota_error' }, retryable: false },
      { kind: 'quota_exhausted' },
    ],
    [
      'insufficient_quota provider code on llm error',
      { kind: 'status', code: 'insufficient_quota', message: 'check your plan and billing', statusCode: 429, retryable: false },
      { kind: 'quota_exhausted' },
    ],
    [
      'quota failure in nested cause',
      { code: 'internal', message: 'turn failed', cause: { name: 'APIProviderQuotaExhaustedError', message: 'quota', retryAfterMs: 2_000 } },
      { kind: 'quota_exhausted', retryAfterMs: 2_000 },
    ],
  ])('detects %s as quota_exhausted', (_label, error, expected) => {
    expect(readTowerWakeFailure(error)).toEqual(expected);
  });
});

describe('readTowerWakeFailure — provider overload and transient failures', () => {
  it.each([
    [
      'llm overloaded (529)',
      { kind: 'overloaded', message: 'Overloaded', statusCode: 529, retryAfterMs: null, headers: null, retryable: true },
      { kind: 'overloaded' },
    ],
    [
      'llm non-quota rate_limit (HTTP 429)',
      { kind: 'rate_limit', message: '429 Too Many Requests', statusCode: 429, retryAfterMs: 3_000, headers: null, retryable: true },
      { kind: 'overloaded', retryAfterMs: 3_000 },
    ],
    [
      'retry-after header in seconds',
      { kind: 'rate_limit', message: 'slow down', retryAfterMs: null, headers: { 'Retry-After': '45' }, retryable: true },
      { kind: 'overloaded', retryAfterMs: 45_000 },
    ],
    [
      'retry-after header in fractional seconds',
      { kind: 'rate_limit', message: 'slow down', retryAfterMs: null, headers: { 'Retry-After': '1.9' }, retryable: true },
      { kind: 'overloaded', retryAfterMs: 1_900 },
    ],
    [
      'retry-after-ms header',
      { kind: 'rate_limit', message: 'slow down', retryAfterMs: null, headers: { 'retry-after-ms': '1500' }, retryable: true },
      { kind: 'overloaded', retryAfterMs: 1_500 },
    ],
    [
      'serialized provider.overloaded',
      { code: 'provider.overloaded', message: 'overloaded', retryable: true },
      { kind: 'overloaded' },
    ],
    [
      'overloaded_error provider code',
      { kind: 'status', code: 'overloaded_error', message: 'backend busy', statusCode: 503, retryable: true },
      { kind: 'overloaded' },
    ],
    [
      'transient 503 status error',
      { kind: 'status', message: 'Service Unavailable', statusCode: 503, retryable: true },
      { kind: 'overloaded' },
    ],
    [
      'connection error',
      { kind: 'connection', message: 'fetch failed', retryable: true },
      { kind: 'overloaded' },
    ],
    [
      'timeout error',
      { code: 'provider.connection_error', name: 'APITimeoutError', message: 'timed out', retryable: true },
      { kind: 'overloaded' },
    ],
  ])('detects %s as overloaded', (_label, error, expected) => {
    expect(readTowerWakeFailure(error)).toEqual(expected);
  });

  it.each([
    ['undefined', undefined],
    ['null', null],
    ['string', '429 Too Many Requests'],
    ['auth 401', { kind: 'auth', message: 'unauthorized', statusCode: 401, retryable: false }],
    ['auth 403', { kind: 'auth', message: 'forbidden', statusCode: 403, retryable: false }],
    ['client 400', { kind: 'request_structure', message: 'bad request', statusCode: 400, retryable: false }],
    ['context overflow', { kind: 'context_overflow', message: 'too long', statusCode: 400, retryable: false }],
    ['filtered response', { code: 'provider.filtered', message: 'filtered', retryable: false }],
    ['non-provider payload with non-matching cause', { code: 'internal', message: 'boom', cause: null }],
  ])('ignores %s', (_label, error) => {
    expect(readTowerWakeFailure(error)).toBeUndefined();
  });

  it('reads an HTTP-date retry-after header from tower failures', () => {
    const futureDate = new Date(Date.now() + 90_000).toUTCString();
    const failure = readTowerWakeFailure({
      kind: 'rate_limit',
      message: 'slow down',
      retryAfterMs: null,
      headers: { 'Retry-After': futureDate },
      retryable: true,
    });
    expect(failure?.kind).toBe('overloaded');
    expect(failure?.retryAfterMs).toBeGreaterThan(80_000);
  });
});

describe('towerOverloadBackoffMs', () => {
  it('grows exponentially from one minute and caps at fifteen minutes', () => {
    expect([1, 2, 3, 4, 5, 6].map((failures) => towerOverloadBackoffMs(failures))).toEqual([
      60_000,
      120_000,
      240_000,
      480_000,
      900_000,
      900_000,
    ]);
    expect(towerOverloadBackoffMs(1)).toBe(TOWER_OVERLOAD_BASE_BACKOFF_MS);
    expect(towerOverloadBackoffMs(100)).toBe(TOWER_OVERLOAD_MAX_BACKOFF_MS);
  });

  it('honors Retry-After above the exponential floor with a small buffer', () => {
    expect(towerOverloadBackoffMs(1, 120_000)).toBe(120_000 + TOWER_RETRY_AFTER_BUFFER_MS);
    expect(towerOverloadBackoffMs(3, 1_000)).toBe(240_000);
    expect(towerOverloadBackoffMs(1, 0)).toBe(60_000);
    expect(towerOverloadBackoffMs(1, Number.NaN)).toBe(60_000);
  });
});

describe('towerQuotaBackoffMs', () => {
  it('grows exponentially from fifteen minutes and caps at two hours', () => {
    expect([1, 2, 3, 4, 5, 6].map((failures) => towerQuotaBackoffMs(failures))).toEqual([
      900_000,
      1_800_000,
      3_600_000,
      7_200_000,
      7_200_000,
      7_200_000,
    ]);
    expect(towerQuotaBackoffMs(1)).toBe(TOWER_QUOTA_BASE_BACKOFF_MS);
    expect(towerQuotaBackoffMs(100)).toBe(TOWER_QUOTA_MAX_BACKOFF_MS);
  });

  it('honors Retry-After above the exponential floor with a small buffer', () => {
    expect(towerQuotaBackoffMs(1, 5 * 3_600_000)).toBe(5 * 3_600_000 + TOWER_RETRY_AFTER_BUFFER_MS);
    expect(towerQuotaBackoffMs(2, 60_000)).toBe(1_800_000);
    expect(towerQuotaBackoffMs(1, -5)).toBe(900_000);
  });
});

import { isProviderRateLimitError } from '#/features/providerCatalog/catalog/errors';
import { readTowerWakeFailure } from '#/features/tower/wakeBackoff';

export const USAGE_LIMIT_FIRST_RETRY_MS = 15 * 60_000;
export const USAGE_LIMIT_MAX_RETRY_MS = 2 * 60 * 60_000;

const MAX_CAUSE_DEPTH = 8;

export function readUsageLimit(error: unknown): { readonly retryAfterMs?: number } | undefined {
  const failure = readTowerWakeFailure(error);
  if (failure?.kind !== 'quota_exhausted' && !isRateLimit(error)) return undefined;
  return failure?.retryAfterMs === undefined ? {} : { retryAfterMs: failure.retryAfterMs };
}

export function usageLimitBackoffMs(hits: number): number {
  return Math.min(USAGE_LIMIT_FIRST_RETRY_MS * 2 ** Math.max(0, hits - 1), USAGE_LIMIT_MAX_RETRY_MS);
}

/** The least time to wait when the limit still held at the reset time that the provider had named. */
export function usageLimitFloorMs(hits: number): number {
  return hits < 2 ? 0 : Math.min(60_000 * 2 ** (hits - 2), USAGE_LIMIT_MAX_RETRY_MS);
}

function isRateLimit(error: unknown): boolean {
  let current = error;
  for (let depth = 0; depth < MAX_CAUSE_DEPTH && typeof current === 'object' && current !== null; depth += 1) {
    const record = current as Record<string, unknown>;
    const details = record['details'] as Record<string, unknown> | undefined;
    if (
      record['kind'] === 'rate_limit' ||
      record['code'] === 'provider.rate_limit' ||
      details?.['statusCode'] === 429 ||
      isProviderRateLimitError(current)
    ) {
      return true;
    }
    current = record['cause'];
  }
  return false;
}

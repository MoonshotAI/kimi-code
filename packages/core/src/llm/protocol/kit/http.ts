import { headerValue } from '#/llm/endpoint';

export function headersToRecord(headers: unknown): Record<string, string> | null {
  if (
    headers === null ||
    typeof headers !== 'object' ||
    typeof (headers as { forEach?: unknown }).forEach !== 'function'
  ) {
    return null;
  }
  const record: Record<string, string> = {};
  (headers as { forEach(callback: (value: string, key: string) => void): void }).forEach(
    (value, key) => {
      record[key] = value;
    },
  );
  return record;
}

export function requestIdFromHeader(
  name: string,
): (headers: Readonly<Record<string, string>>) => string | undefined {
  return (headers) => headerValue(headers, name);
}

export function parseRetryAfterMs(headers: unknown): number | null {
  const raw =
    headers !== null && typeof headers === 'object'
      ? typeof (headers as { get?: unknown }).get === 'function'
        ? (headers as { get(name: string): string | null }).get('retry-after')
        : headerValue(headers as Readonly<Record<string, string>>, 'retry-after')
      : null;
  if (raw === null || raw === undefined) return null;
  const seconds = Number.parseInt(raw, 10);
  if (!Number.isFinite(seconds) || seconds < 0) return null;
  return seconds * 1000;
}

const RETRY_IN_SECONDS_PATTERN = /\bretry in\s+(\d+(?:\.\d+)?)s\b/i;

function secondsToMs(secondsText: string): number | null {
  const seconds = Number.parseFloat(secondsText);
  if (!Number.isFinite(seconds) || seconds < 0) return null;
  return Math.round(seconds * 1000);
}

export function parseRetryInfoDelayMs(details: unknown): number | null {
  if (!Array.isArray(details)) return null;
  for (const detail of details) {
    if (typeof detail !== 'object' || detail === null) continue;
    const type = (detail as { '@type'?: unknown })['@type'];
    if (typeof type !== 'string' || !type.endsWith('google.rpc.RetryInfo')) continue;
    const retryDelay = (detail as { retryDelay?: unknown }).retryDelay;
    if (typeof retryDelay !== 'string') continue;
    const match = /^(\d+(?:\.\d+)?)s$/.exec(retryDelay.trim());
    if (match?.[1] === undefined) continue;
    const delayMs = secondsToMs(match[1]);
    if (delayMs !== null) return delayMs;
  }
  return null;
}

export function parseRetryInMessageMs(message: string): number | null {
  const match = RETRY_IN_SECONDS_PATTERN.exec(message);
  if (match?.[1] === undefined) return null;
  return secondsToMs(match[1]);
}

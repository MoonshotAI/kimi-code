import { isValid, ulid } from 'ulid';

const REQUEST_ID_HEADER = 'x-request-id';

export function parseOrGenerateRequestId(headerValue: string | undefined): string {
  if (typeof headerValue === 'string' && isValid(headerValue)) {
    return headerValue;
  }
  return ulid();
}

export function resolveRequestId(
  headers: Record<string, string | string[] | undefined>,
): string {
  const raw = headers[REQUEST_ID_HEADER];
  const supplied = Array.isArray(raw) ? raw[0] : raw;
  return parseOrGenerateRequestId(supplied);
}

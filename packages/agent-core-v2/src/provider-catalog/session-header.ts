import { randomUUID } from 'node:crypto';

export const SESSION_HEADER = 'x-opencode-session';

let processSessionId: string | undefined;

function fallbackSessionId(): string {
  processSessionId ??= `ses_${randomUUID().replaceAll('-', '')}`;
  return processSessionId;
}

export function hasSessionHeader(
  headers: Readonly<Record<string, string>> | undefined,
): boolean {
  if (headers === undefined) return false;
  const target = SESSION_HEADER.toLowerCase();
  return Object.entries(headers).some(
    ([key, value]) => key.toLowerCase() === target && value.trim().length > 0,
  );
}

export function sessionHeaderEntries(
  headers: Readonly<Record<string, string>> | undefined,
  sessionId: string | undefined,
): Record<string, string> {
  if (hasSessionHeader(headers)) return {};
  const declared = sessionId?.trim();
  return {
    [SESSION_HEADER]:
      declared === undefined || declared.length === 0 ? fallbackSessionId() : declared,
  };
}

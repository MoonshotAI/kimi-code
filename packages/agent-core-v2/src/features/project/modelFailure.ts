const MAX_CAUSE_DEPTH = 8;

/** The model gave no answer because there was no connection, for whatever reason: the clients do not all keep it. */
export function isConnectionFailure(error: unknown): boolean {
  let current = asRecord(error);
  for (let depth = 0; current !== undefined && depth < MAX_CAUSE_DEPTH; depth += 1) {
    if (current['kind'] === 'connection' || current['code'] === 'provider.connection_error') return true;
    current = asRecord(current['cause']);
  }
  return false;
}

/**
 * What is known of a lost connection, for the log: no keys, tokens, headers or query strings, and addresses only as
 * their host. The cause is the deepest one that has a code or a name, as the clients wrap what Node reported.
 */
export function describeConnectionFailure(error: unknown): Record<string, string> {
  const top = asRecord(error);
  const fields: Record<string, string> = {};
  const put = (key: string, value: unknown): void => {
    if (typeof value === 'string' && value !== '') fields[key] = safeLogText(value);
    else if (typeof value === 'number') fields[key] = String(value);
  };
  if (top === undefined) {
    put('message', typeof error === 'string' ? error : undefined);
    return fields;
  }
  put('kind', top['kind']);
  put('name', top['name']);
  put('code', top['code']);
  let cause: Readonly<Record<string, unknown>> | undefined;
  let current = asRecord(top['cause']);
  for (let depth = 0; current !== undefined && depth < MAX_CAUSE_DEPTH; depth += 1) {
    if (current['code'] !== undefined || current['name'] !== undefined) cause = current;
    current = asRecord(current['cause']);
  }
  put('causeCode', cause?.['code']);
  put('causeName', cause?.['name']);
  put('host', cause?.['hostname'] ?? cause?.['host'] ?? cause?.['address']);
  put('message', top['message']);
  return fields;
}

const MAX_LOG_TEXT = 300;

function safeLogText(text: string): string {
  return text
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s'"<>)]+/gi, (url) => {
      try {
        return new URL(url).hostname;
      } catch {
        return '[address]';
      }
    })
    .replace(/\b(bearer|basic)\s+\S+/gi, '$1 [redacted]')
    .replace(/\b(authorization|api[-_]?key|token|secret|password|key)(["']?\s*[:=]\s*["']?)[^\s"',;&]+/gi, '$1$2[redacted]')
    .replace(/\b(sk|pk|rk)-[A-Za-z0-9_-]{8,}/g, '[redacted]')
    .slice(0, MAX_LOG_TEXT);
}

function asRecord(value: unknown): Readonly<Record<string, unknown>> | undefined {
  return typeof value === 'object' && value !== null ? (value as Readonly<Record<string, unknown>>) : undefined;
}

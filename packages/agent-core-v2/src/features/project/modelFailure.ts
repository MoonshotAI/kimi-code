import type { ThreadModelSwitch } from './projectTypes';
import { readUsageLimit } from './threadUsageLimit';

export type ModelFailure = Exclude<ThreadModelSwitch['reason'], 'restored'>;

const MAX_CAUSE_DEPTH = 8;

const FAILURE_BY_KIND: Readonly<Record<string, ModelFailure>> = {
  auth: 'unavailable',
  connection: 'failed',
  timeout: 'failed',
  overloaded: 'failed',
};

const FAILURE_BY_CODE: Readonly<Record<string, ModelFailure>> = {
  'provider.auth_error': 'unavailable',
  'auth.login_required': 'unavailable',
  'config.invalid': 'unavailable',
  'model.not_configured': 'unavailable',
  'provider.connection_error': 'failed',
  'provider.overloaded': 'failed',
};

/** Why another model may succeed where this one did not; undefined when the request or the app is at fault. */
export function readModelFailure(error: unknown): ModelFailure | undefined {
  if (readUsageLimit(error) !== undefined) return 'quota';
  let current = asRecord(error);
  for (let depth = 0; current !== undefined && depth < MAX_CAUSE_DEPTH; depth += 1) {
    const failure = classify(current);
    if (failure !== undefined) return failure === 'request' ? undefined : failure;
    current = asRecord(current['cause']);
  }
  return undefined;
}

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

function classify(error: Readonly<Record<string, unknown>>): ModelFailure | 'request' | undefined {
  const details = asRecord(error['details']);
  const finish = error['finishReason'] ?? details?.['finishReason'];
  if (error['code'] === 'provider.filtered' || finish === 'filtered') return 'request';
  if (error['kind'] === 'empty_response' || error['name'] === 'APIEmptyResponseError') return 'failed';
  const byName = FAILURE_BY_KIND[String(error['kind'])] ?? FAILURE_BY_CODE[String(error['code'])];
  if (byName !== undefined) return byName;
  const status = error['statusCode'] ?? details?.['statusCode'];
  return typeof status === 'number' ? classifyStatus(status) : undefined;
}

function classifyStatus(status: number): ModelFailure | 'request' {
  if (status === 402) return 'quota';
  if (status === 401 || status === 403 || status === 404) return 'unavailable';
  return status === 408 || status >= 500 ? 'failed' : 'request';
}

function asRecord(value: unknown): Readonly<Record<string, unknown>> | undefined {
  return typeof value === 'object' && value !== null ? (value as Readonly<Record<string, unknown>>) : undefined;
}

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

/** What the system says when it has no network; a provider that is down refuses or drops the connection instead. */
const NO_NETWORK = /\b(?:ENOTFOUND|EAI_AGAIN|ENETUNREACH|ENETDOWN|EHOSTUNREACH|EHOSTDOWN|EADDRNOTAVAIL)\b/;

/** The model gave no answer at all because there was no connection. `noNetwork`: no provider can be reached. */
export function readUnreachable(error: unknown): { readonly noNetwork: boolean } | undefined {
  let current = asRecord(error);
  let unreachable = false;
  let noNetwork = false;
  for (let depth = 0; current !== undefined && depth < MAX_CAUSE_DEPTH; depth += 1) {
    unreachable ||= current['kind'] === 'connection' || current['code'] === 'provider.connection_error';
    noNetwork ||= NO_NETWORK.test(`${String(current['code'])} ${String(current['message'])}`);
    current = asRecord(current['cause']);
  }
  return unreachable ? { noNetwork } : undefined;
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

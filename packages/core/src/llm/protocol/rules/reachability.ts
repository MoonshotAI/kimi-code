import { errorCode, errorStatusCode } from '#/llm/protocol/errors';
import type { LlmEndpoint } from '#/llm/request';
import type { LlmRemoteErrorMessage } from '#/llm/response';

/** Failures that a wrong address causes just as well as an outage. */
const NOBODY_THERE = ['ECONNREFUSED', 'ENOTFOUND'] as const;
/** Failures that only an outage causes. */
const NO_CONNECTION = ['EAI_AGAIN', 'EHOSTDOWN', 'EHOSTUNREACH', 'ENETDOWN', 'ENETUNREACH'] as const;

const NOBODY_THERE_CODES: ReadonlySet<string> = new Set(NOBODY_THERE);
const UNREACHABLE_CODES: ReadonlySet<string> = new Set([...NOBODY_THERE, ...NO_CONNECTION]);
const UNREACHABLE_RE = new RegExp(`\\b(?:${[...UNREACHABLE_CODES].join('|')})\\b`);

interface Unreachable {
  readonly code: string;
  readonly reason: string;
  readonly host?: string;
}

/** The innermost error of the chain that says so: the outer ones only repeat it. */
function unreachableOf(error: unknown): Unreachable | undefined {
  const seen = new Set<unknown>();
  let found: Unreachable | undefined;
  let current = error;
  while (typeof current === 'object' && current !== null && !seen.has(current)) {
    seen.add(current);
    const { message, hostname, cause } = current as { message?: unknown; hostname?: unknown; cause?: unknown };
    const text = typeof message === 'string' ? message : '';
    const own = errorCode(current);
    const code = own !== undefined && UNREACHABLE_CODES.has(own) ? own : UNREACHABLE_RE.exec(text)?.[0];
    if (code !== undefined) {
      found = {
        code,
        reason: text.length > 0 ? text : code,
        host: typeof hostname === 'string' ? hostname : undefined,
      };
    }
    current = cause;
  }
  return found;
}

function hostOf(endpoint: LlmEndpoint | undefined): string | undefined {
  const address = endpoint?.baseUrl ?? endpoint?.defaultBaseUrl;
  return address === undefined ? undefined : URL.parse(address)?.host;
}

/**
 * The error of a request that could not connect, or undefined when it failed for another reason.
 *
 * Finding nobody at an address has two causes that need opposite treatment. A wrong address never works, so
 * waiting only hides the mistake. An address known to be right is out of reach for a while, for example until
 * a laptop that woke up is back on Wi-Fi, and trying again keeps the work going.
 */
export function toLlmUnreachableErrorMessage(
  error: unknown,
  endpoint: LlmEndpoint | undefined,
  phase: 'credentials' | 'request',
): LlmRemoteErrorMessage | undefined {
  if (errorStatusCode(error) !== undefined) return undefined;
  const unreachable = unreachableOf(error);
  if (unreachable === undefined) return undefined;
  const { code, reason } = unreachable;
  const addressIsRight = phase === 'credentials' || endpoint?.reachability?.confirmed() === true;
  const host = unreachable.host ?? (phase === 'credentials' ? 'the login service' : (hostOf(endpoint) ?? 'the model provider'));
  const advice = addressIsRight
    ? 'Check your network connection.'
    : 'Check the address of the model provider and your network connection.';
  return {
    kind: 'connection',
    message: `Cannot connect to ${host} (${reason}). ${advice}`,
    code,
    retryable: addressIsRight || !NOBODY_THERE_CODES.has(code),
  };
}

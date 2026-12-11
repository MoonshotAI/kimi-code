import { headersToRecord, parseRetryAfterMs } from '#/llm/protocol/kit/http';
import {
  llmStatusErrorMessage,
  type LlmRemoteErrorMessage,
  type LlmStatusErrorInfo,
} from '#/llm/response';

const KIMI_QUOTA_EXHAUSTED_CODES = new Set(['exceeded_current_quota_error']);
const KIMI_OVERLOADED_CODES = new Set(['engine_overloaded_error']);

const KIMI_QUOTA_EXHAUSTED_MESSAGE_PATTERNS = [
  /exceeded your current (?:token )?quota/,
  /reached (?:your )?(?:5-hour|weekly(?: \(7-day\))?|monthly|kimi monthly) usage limit/,
  /reached your usage limit for this billing cycle/,
  /credit balance is insufficient/,
  /extra usage balance has run out/,
  /reached the extra usage limit/,
] as const;

const KIMI_OVERLOADED_MESSAGE_PATTERNS = [
  /overload/,
  /queue timeout/,
  /service concurrency exceeded/,
] as const;

const KIMI_CONCURRENCY_LIMIT_PATTERN = /concurrent request limit/;

function readStringProp(value: object, key: string): string | undefined {
  const raw = (value as Record<string, unknown>)[key];
  return typeof raw === 'string' ? raw : undefined;
}

function collectErrorCodes(error: object): string[] {
  const codes: string[] = [];
  let current: object | undefined = error;
  for (let depth = 0; current !== undefined && depth < 3; depth += 1) {
    const code = readStringProp(current, 'code');
    if (code !== undefined) codes.push(code);
    const type = readStringProp(current, 'type');
    if (type !== undefined) codes.push(type);
    const nested: unknown = (current as Record<string, unknown>)['error'];
    current = typeof nested === 'object' && nested !== null ? nested : undefined;
  }
  return codes;
}

function matchesAny(message: string, patterns: readonly RegExp[]): boolean {
  return patterns.some((pattern) => pattern.test(message));
}

function hasCode(codes: readonly string[], expected: ReadonlySet<string>): boolean {
  return codes.some((code) => expected.has(code));
}

function rawErrorInfo(rawError: unknown): LlmStatusErrorInfo {
  if (typeof rawError !== 'object' || rawError === null) {
    return { requestId: null, retryAfterMs: null, headers: null, retryable: false };
  }
  const headers = (rawError as Record<string, unknown>)['headers'];
  return {
    requestId: readStringProp(rawError, 'requestID') ?? null,
    retryAfterMs: parseRetryAfterMs(headers),
    headers: headersToRecord(headers),
    retryable: false,
  };
}

export function refineKimiError(
  rawError: unknown,
  decoded: LlmRemoteErrorMessage,
): LlmRemoteErrorMessage {
  const status = llmStatusErrorMessage(decoded);
  if (status === null && decoded.kind !== 'provider') return decoded;

  const codes =
    typeof rawError === 'object' && rawError !== null ? collectErrorCodes(rawError) : [];
  const message = decoded.message;
  const lowerMessage = message.toLowerCase();
  const statusCode = status?.statusCode;

  if (statusCode === 429 || statusCode === undefined) {
    const info = status ?? { statusCode: 429, ...rawErrorInfo(rawError) };
    if (
      hasCode(codes, KIMI_QUOTA_EXHAUSTED_CODES) ||
      matchesAny(lowerMessage, KIMI_QUOTA_EXHAUSTED_MESSAGE_PATTERNS)
    ) {
      return { ...info, kind: 'quota_exhausted', message, retryable: false };
    }
    if (
      hasCode(codes, KIMI_OVERLOADED_CODES) ||
      matchesAny(lowerMessage, KIMI_OVERLOADED_MESSAGE_PATTERNS)
    ) {
      return { ...info, kind: 'overloaded', message, retryable: true };
    }
  }

  if (status === null) return decoded;
  if (hasCode(codes, KIMI_OVERLOADED_CODES)) {
    return { ...status, kind: 'overloaded', message, retryable: true };
  }
  if (status.statusCode === 403 && KIMI_CONCURRENCY_LIMIT_PATTERN.test(lowerMessage)) {
    return { ...status, kind: 'rate_limit', message, retryable: true };
  }
  return decoded;
}

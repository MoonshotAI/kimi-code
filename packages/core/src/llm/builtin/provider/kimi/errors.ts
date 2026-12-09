import { errorRulesPatch, type ErrorRule } from '#/llm/protocol/rules/error-rules';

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

const KIMI_ERROR_RULES = [
  {
    when: { kinds: ['rate_limit'], message: KIMI_QUOTA_EXHAUSTED_MESSAGE_PATTERNS },
    to: { kind: 'quota_exhausted', retryable: false },
  },
  {
    when: { kinds: ['rate_limit'], message: KIMI_OVERLOADED_MESSAGE_PATTERNS },
    to: { kind: 'overloaded', retryable: true },
  },
  {
    when: { statusCode: [403], message: [/concurrent request limit/] },
    to: { kind: 'rate_limit', retryable: true },
  },
] as const satisfies readonly ErrorRule[];

function readStringProp(value: object, key: string): string | undefined {
  const raw = (value as Record<string, unknown>)[key];
  return typeof raw === 'string' ? raw : undefined;
}

function collectKimiErrorCodes(error: unknown): string[] {
  if (typeof error !== 'object' || error === null) return [];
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

export const kimiErrorRulesPatch = errorRulesPatch(KIMI_ERROR_RULES, collectKimiErrorCodes);

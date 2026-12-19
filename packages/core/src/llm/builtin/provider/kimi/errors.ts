import type { ErrorWording } from '#/llm/protocol/protocol';

export const KIMI_ERROR_WORDING: ErrorWording = {
  quota_exhausted: [
    /exceeded your current (?:token )?quota/,
    /reached (?:your )?(?:5-hour|weekly(?: \(7-day\))?|monthly|kimi monthly) usage limit/,
    /reached your usage limit for this billing cycle/,
    /credit balance is insufficient/,
    /extra usage balance has run out/,
    /reached the extra usage limit/,
  ],
  overloaded: [/overload/, /queue timeout/, /service concurrency exceeded/],
  rate_limit: [/concurrent request limit/],
};

import { describe, expect, it } from 'vitest';

import { parseSessionIdOrLink } from '../src/lib/sessionRoute';

describe('parseSessionIdOrLink', () => {
  it('parses raw session ids, kimi-code links, paths, and HTTP session URLs', () => {
    expect(parseSessionIdOrLink('session_1234-abcd')).toBe('session_1234-abcd');
    expect(parseSessionIdOrLink('  session_1234-abcd  ')).toBe('session_1234-abcd');
    expect(parseSessionIdOrLink('kimi-code://sessions/session_1234-abcd')).toBe('session_1234-abcd');
    expect(parseSessionIdOrLink('kimi-code://sessions/session%5Fabc')).toBe('session_abc');
    expect(parseSessionIdOrLink('/sessions/session_1234-abcd')).toBe('session_1234-abcd');
    expect(parseSessionIdOrLink('https://example.com/sessions/session_1234-abcd?from=rc')).toBe(
      'session_1234-abcd',
    );
  });

  it('returns undefined for empty input, multi-word searches, and non-session links', () => {
    expect(parseSessionIdOrLink('')).toBeUndefined();
    expect(parseSessionIdOrLink('fix windows enter')).toBeUndefined();
    expect(parseSessionIdOrLink('kimi-code://sessions/')).toBeUndefined();
    expect(parseSessionIdOrLink('/admin/sessions')).toBeUndefined();
    expect(parseSessionIdOrLink('https://example.com/settings')).toBeUndefined();
  });
});

import { describe, expect, it } from 'vitest';

import { mainViewFromLocation, mainViewPath, parseSessionIdOrLink } from '../../../src/renderer/core/lib/sessionRoute';

describe('mainView location table', () => {
  it.each([
    ['/admin/sessions', 'sessionAdmin'],
    ['/', 'chat'],
    ['/sessions/session_123', 'chat'],
    ['/extensions', 'extensions'],
  ] as const)('maps %s to %s', (pathname, view) => {
    expect(mainViewFromLocation({ pathname })).toBe(view);
  });

  it('maps standalone views to their paths and chat to no standalone path', () => {
    expect(mainViewPath('sessionAdmin')).toBe('/admin/sessions');
    expect(mainViewPath('extensions')).toBe('/extensions');
    expect(mainViewPath('chat')).toBeUndefined();
  });
});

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

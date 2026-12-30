import { describe, expect, it } from 'vitest';

import {
  mainViewFromLocation,
  mainViewPath,
  parseSessionIdOrLink,
  pluginPageUrl,
  readPluginPageFromLocation,
  withRouteQuery,
} from '../../../src/renderer/core/lib/sessionRoute';

describe('mainView location table', () => {
  it.each([
    ['/admin/sessions', 'sessionAdmin'],
    ['/', 'chat'],
    ['/sessions/session_123', 'chat'],
    ['/extensions', 'extensions'],
    ['/projects', 'projects'],
    ['/projects/p1', 'chat'],
  ] as const)('maps %s to %s', (pathname, view) => {
    expect(mainViewFromLocation({ pathname })).toBe(view);
  });

  it('maps standalone views to their paths and chat to no standalone path', () => {
    expect(mainViewPath('sessionAdmin')).toBe('/admin/sessions');
    expect(mainViewPath('extensions')).toBe('/extensions');
    expect(mainViewPath('projects')).toBe('/projects');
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

describe('plugin page route helpers', () => {
  it('builds and parses /plugins/:pluginId/:pageId paths with URI encoding', () => {
    expect(pluginPageUrl('usage-board:overview')).toBe('/plugins/usage-board/overview');
    expect(pluginPageUrl('my-plugin:tab:main')).toBe('/plugins/my-plugin/tab%3Amain');
    expect(pluginPageUrl('invalid')).toBeUndefined();
    expect(pluginPageUrl(':missing-plugin')).toBeUndefined();
    expect(pluginPageUrl('missing-page:')).toBeUndefined();

    expect(readPluginPageFromLocation({ pathname: '/plugins/usage-board/overview' })).toEqual({
      pluginId: 'usage-board',
      pageId: 'overview',
      key: 'usage-board:overview',
    });
    expect(readPluginPageFromLocation({ pathname: '/plugins/my-plugin/tab%3Amain' })).toEqual({
      pluginId: 'my-plugin',
      pageId: 'tab:main',
      key: 'my-plugin:tab:main',
    });
  });

  it('rejects malformed plugin page paths', () => {
    expect(readPluginPageFromLocation({ pathname: '/plugins' })).toBeUndefined();
    expect(readPluginPageFromLocation({ pathname: '/plugins/' })).toBeUndefined();
    expect(readPluginPageFromLocation({ pathname: '/plugins/only-one' })).toBeUndefined();
    expect(readPluginPageFromLocation({ pathname: '/plugins/only-one/' })).toBeUndefined();
    expect(readPluginPageFromLocation({ pathname: '/plugins/a/b/c' })).toBeUndefined();
    expect(readPluginPageFromLocation({ pathname: '/plugins/bad%3Aid/page' })).toBeUndefined();
    expect(readPluginPageFromLocation({ pathname: '/sessions/s1' })).toBeUndefined();
  });

  it('preserves rc, from, and pluginDebug query parameters via withRouteQuery', () => {
    expect(withRouteQuery('/plugins/usage-board/overview', '')).toBe(
      '/plugins/usage-board/overview',
    );
    expect(withRouteQuery('/plugins/usage-board/overview', '?pluginDebug=usage-board')).toBe(
      '/plugins/usage-board/overview?pluginDebug=usage-board',
    );
    expect(
      withRouteQuery(
        '/plugins/usage-board/overview',
        '?rc=1&from=kimi_code_desktop&pluginDebug=usage-board&unrelated=1',
      ),
    ).toBe('/plugins/usage-board/overview?rc=1&from=kimi_code_desktop&pluginDebug=usage-board');
  });
});

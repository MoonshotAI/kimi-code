import { describe, expect, it } from 'vitest';
import {
  CANARY_PLUGIN_LINK_PREFIX,
  encodePluginItemUrl,
  hasDeclaredPluginUiPermissions,
  isOriginAllowedByPluginNetwork,
  isUrlAllowedByPluginNetwork,
  mayContainPluginLink,
  normalizePluginOriginPattern,
  parsePluginDeepLink,
  parseWebPluginCallbackLocation,
  resolveWebPluginCallbackReplaceUrl,
} from '../../../src/renderer/core/lib/pluginLinks';

describe('pluginLinks helpers', () => {
  it('encodes and parses kimi-code://plugins/<pluginId>/<itemId> deep links', () => {
    const encoded = encodePluginItemUrl('acme-board', 'sprint-1/task-42');
    expect(encoded).toBe('kimi-code://plugins/acme-board/sprint-1/task-42');

    const parsed = parsePluginDeepLink(`${encoded}?code=abc123&state=xyz`);
    expect(parsed).toEqual({
      pluginId: 'acme-board',
      path: '/sprint-1/task-42',
      itemId: 'sprint-1/task-42',
      query: { code: 'abc123', state: 'xyz' },
      rawUrl: 'kimi-code://plugins/acme-board/sprint-1/task-42?code=abc123&state=xyz',
    });

    const canaryEncoded = encodePluginItemUrl('acme-board', 'oauth/cb', 'kimi-code-canary');
    expect(canaryEncoded).toBe(`${CANARY_PLUGIN_LINK_PREFIX}acme-board/oauth/cb`);
    expect(mayContainPluginLink(canaryEncoded)).toBe(true);
    expect(parsePluginDeepLink(`${canaryEncoded}?code=c1`)).toEqual({
      pluginId: 'acme-board',
      path: '/oauth/cb',
      itemId: 'oauth/cb',
      query: { code: 'c1' },
      rawUrl: 'kimi-code-canary://plugins/acme-board/oauth/cb?code=c1',
    });
  });

  it('rejects traversal segments, bad schemes, and null bytes', () => {
    expect(parsePluginDeepLink('kimi-code://plugins/')).toBeNull();
    expect(parsePluginDeepLink('kimi-code://plugins/../secret')).toBeNull();
    expect(parsePluginDeepLink('kimi-code://plugins/acme-board/../secret')).toBeNull();
    expect(parsePluginDeepLink('https://plugins/acme-board/task-1')).toBeNull();
    expect(parsePluginDeepLink('kimi-code://plugins/acme-board/task\0bad')).toBeNull();
  });

  it('parses /plugin-callback/<pluginId> and RC /devices/<deviceId>/plugin-callback/<pluginId> URLs', () => {
    const parsed = parseWebPluginCallbackLocation({
      pathname: '/plugin-callback/acme-board/oauth/callback',
      search: '?code=auth_code&state=s1',
    });
    expect(parsed).toEqual({
      pluginId: 'acme-board',
      path: '/oauth/callback',
      itemId: 'oauth/callback',
      query: { code: 'auth_code', state: 's1' },
      rawUrl: 'kimi-code://plugins/acme-board/oauth/callback?code=auth_code&state=s1',
    });
    expect(resolveWebPluginCallbackReplaceUrl({ pathname: '/plugin-callback/acme-board', search: '?code=1' })).toBe('/');

    const rcLoc = { pathname: '/devices/dev_abc/plugin-callback/team.sample/oauth', search: '?code=1&state=s' };
    expect(parseWebPluginCallbackLocation(rcLoc)).toEqual({
      pluginId: 'team.sample',
      path: '/oauth',
      itemId: 'oauth',
      query: { code: '1', state: 's' },
      rawUrl: 'kimi-code://plugins/team.sample/oauth?code=1&state=s',
    });
    expect(resolveWebPluginCallbackReplaceUrl(rcLoc)).toBe('/devices/dev_abc/');
    expect(
      resolveWebPluginCallbackReplaceUrl({ ...rcLoc, search: '?rc=1&from=web&code=1&state=s' }),
    ).toBe('/devices/dev_abc/?rc=1&from=web');
  });

  it('validates network origin allowlists including wildcard subdomains and websocket schemes', () => {
    const allowlist = ['https://api.example.com', 'https://*.studio.example.test:8443'];

    expect(isOriginAllowedByPluginNetwork('https://api.example.com', allowlist)).toBe(true);
    expect(isUrlAllowedByPluginNetwork('wss://api.example.com/realtime', allowlist)).toBe(true);
    expect(
      isUrlAllowedByPluginNetwork('https://room-1.studio.example.test:8443/board', allowlist),
    ).toBe(true);
    expect(
      isUrlAllowedByPluginNetwork('https://room-1.studio.example.test/board', allowlist),
    ).toBe(false);
    expect(isUrlAllowedByPluginNetwork('https://evil.example.org', allowlist)).toBe(false);
  });

  it('rejects TLD wildcards, zero ports, whitespace, control characters, and CSP injection delimiters', () => {
    expect(normalizePluginOriginPattern('https://*.com')).toBeNull();
    expect(normalizePluginOriginPattern('http://*.example.com')).toBeNull();
    expect(normalizePluginOriginPattern('https://api.example.com:0')).toBeNull();
    expect(normalizePluginOriginPattern('https://*.example.com:0')).toBeNull();
    expect(normalizePluginOriginPattern('https://api.example.com; script-src *')).toBeNull();
    expect(normalizePluginOriginPattern('https://api.example.com,https://evil.com')).toBeNull();
    expect(normalizePluginOriginPattern("https://api.example.com'")).toBeNull();
    expect(normalizePluginOriginPattern('https://api.example.com"')).toBeNull();
    expect(normalizePluginOriginPattern('https://api.example.com\\foo')).toBeNull();
    expect(normalizePluginOriginPattern(' https://api.example.com')).toBeNull();
    expect(normalizePluginOriginPattern('https://api.example.com/path')).toBeNull();

    expect(isOriginAllowedByPluginNetwork('https://*.com', ['https://*.com'])).toBe(false);
    expect(isOriginAllowedByPluginNetwork('https://evil.com', ['https://*.com'])).toBe(false);
    expect(isOriginAllowedByPluginNetwork('https://api.example.com:0', ['https://api.example.com:0'])).toBe(false);
  });

  it('supports loopback dynamic port wildcards (127.0.0.1:* and localhost:*) while rejecting public port wildcards', () => {
    expect(normalizePluginOriginPattern('http://127.0.0.1:*')).toBe('http://127.0.0.1:*');
    expect(normalizePluginOriginPattern('http://localhost:*')).toBe('http://localhost:*');
    expect(normalizePluginOriginPattern('http://127.0.0.1:*/*')).toBe('http://127.0.0.1:*');
    expect(normalizePluginOriginPattern('https://127.0.0.1:*')).toBe('https://127.0.0.1:*');
    expect(normalizePluginOriginPattern('https://localhost:*')).toBe('https://localhost:*');

    expect(normalizePluginOriginPattern('https://example.com:*')).toBeNull();
    expect(normalizePluginOriginPattern('http://example.com:*')).toBeNull();
    expect(normalizePluginOriginPattern('https://*.example.com:*')).toBeNull();
    expect(normalizePluginOriginPattern('http://0.0.0.0:*')).toBeNull();
    expect(normalizePluginOriginPattern('http://192.168.1.1:*')).toBeNull();

    const allowlist = ['http://127.0.0.1:*', 'http://localhost:*'];
    expect(isUrlAllowedByPluginNetwork('http://127.0.0.1:49750/projects/demo', allowlist)).toBe(true);
    expect(isUrlAllowedByPluginNetwork('ws://127.0.0.1:49750/live', allowlist)).toBe(true);
    expect(isUrlAllowedByPluginNetwork('http://localhost:51200/s/tok/preview/1', allowlist)).toBe(true);
    expect(isUrlAllowedByPluginNetwork('https://127.0.0.1:49750/projects/demo', allowlist)).toBe(false);
    expect(isUrlAllowedByPluginNetwork('http://127.0.0.1:0/projects/demo', allowlist)).toBe(false);
    expect(isUrlAllowedByPluginNetwork('https://example.com:49750/', allowlist)).toBe(false);
  });

  it('detects declared UI permissions accurately', () => {
    expect(hasDeclaredPluginUiPermissions(undefined)).toBe(false);
    expect(hasDeclaredPluginUiPermissions({})).toBe(false);
    expect(hasDeclaredPluginUiPermissions({ scopes: ['session:read'] })).toBe(true);
    expect(hasDeclaredPluginUiPermissions({ sandbox: ['openExternal'] })).toBe(true);
    expect(hasDeclaredPluginUiPermissions({ network: ['https://api.example.com'] })).toBe(true);
  });
});

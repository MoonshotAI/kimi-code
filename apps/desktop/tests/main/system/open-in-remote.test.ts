import { describe, expect, it, vi } from 'vitest';

import { buildRemoteOpenInUrl, openRemoteInApp } from '../../../src/main/system/open-in';

function hexJson(value: Record<string, unknown>): string {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('hex');
}

describe('buildRemoteOpenInUrl', () => {
  it.each([
    [
      'vscode default line',
      { appId: 'vscode', host: 'sample-remote-box', path: '/srv/sample-notes-app/notes.md' },
      'vscode://vscode-remote/ssh-remote+sample-remote-box/srv/sample-notes-app/notes.md:1:1',
    ],
    [
      'vscode explicit line and user@host',
      { appId: 'vscode', host: 'alice@dev.example.com', path: '/srv/sample-notes-app/notes.md', line: 12 },
      'vscode://vscode-remote/ssh-remote+alice%40dev.example.com/srv/sample-notes-app/notes.md:12:1',
    ],
    [
      'vscode-insiders',
      { appId: 'vscode-insiders', host: 'sample-remote-box', path: '/srv/notes.md', line: 3 },
      'vscode-insiders://vscode-remote/ssh-remote+sample-remote-box/srv/notes.md:3:1',
    ],
    [
      'cursor with spaces and non-ASCII path segments',
      { appId: 'cursor', host: 'alice@dev.example.com', path: '/home/alice/示例 目录/季度 规划 notes.md', line: 12 },
      'cursor://vscode-remote/ssh-remote+alice%40dev.example.com/home/alice/%E7%A4%BA%E4%BE%8B%20%E7%9B%AE%E5%BD%95/%E5%AD%A3%E5%BA%A6%20%E8%A7%84%E5%88%92%20notes.md:12:1',
    ],
    [
      'ssh:// address with user and port uses hex JSON authority',
      { appId: 'vscode', host: 'ssh://alice@example.com:2222', path: '/srv/a.md', line: 5 },
      `vscode://vscode-remote/ssh-remote+${hexJson({ hostName: 'example.com', user: 'alice', port: 2222 })}/srv/a.md:5:1`,
    ],
    [
      'ssh:// address with trailing slash and surrounding whitespace',
      { appId: 'cursor', host: '  ssh://example.com/  ', path: '/srv/a.md' },
      'cursor://vscode-remote/ssh-remote+example.com/srv/a.md:1:1',
    ],
    [
      'bare user@host:port uses hex JSON authority',
      { appId: 'vscode', host: 'alice@example.com:2222', path: '/srv/a.md' },
      `vscode://vscode-remote/ssh-remote+${hexJson({ hostName: 'example.com', user: 'alice', port: 2222 })}/srv/a.md:1:1`,
    ],
    [
      'plus in user uses hex JSON authority',
      { appId: 'vscode', host: 'alice+dev@example.com', path: '/srv/a.md' },
      `vscode://vscode-remote/ssh-remote+${hexJson({ hostName: 'example.com', user: 'alice+dev' })}/srv/a.md:1:1`,
    ],
    [
      'plus in host uses hex JSON authority',
      { appId: 'vscode', host: 'alice@dev+box', path: '/srv/a b.md' },
      'vscode://vscode-remote/ssh-remote+7b22686f73744e616d65223a226465762b626f78222c2275736572223a22616c696365227d/srv/a%20b.md:1:1',
    ],
    [
      'plus in bare alias without user uses hex JSON authority',
      { appId: 'vscode', host: 'dev+box', path: '/srv/a.md', line: 2 },
      'vscode://vscode-remote/ssh-remote+7b22686f73744e616d65223a226465762b626f78227d/srv/a.md:2:1',
    ],
    [
      'plus in ssh:// host with port includes port in hex JSON authority',
      { appId: 'vscode', host: 'ssh://alice@dev+box:2222', path: '/srv/a.md' },
      'vscode://vscode-remote/ssh-remote+7b22686f73744e616d65223a226465762b626f78222c2275736572223a22616c696365222c22706f7274223a323232327d/srv/a.md:1:1',
    ],
    [
      'bracketed IPv6 ssh:// host with port strips brackets in hex JSON authority',
      { appId: 'vscode', host: 'ssh://alice@[::1]:2222', path: '/srv/a.md', line: 3 },
      `vscode://vscode-remote/ssh-remote+${hexJson({ hostName: '::1', user: 'alice', port: 2222 })}/srv/a.md:3:1`,
    ],
    [
      'zed alias with space in path',
      { appId: 'zed', host: 'sample-remote-box', path: '/srv/my notes/notes.md', line: 9 },
      'zed://ssh/sample-remote-box/srv/my%20notes/notes.md',
    ],
    [
      'zed user@host keeps literal userinfo @',
      { appId: 'zed', host: 'alice@dev.example.com', path: '/work/project/a b.ts' },
      'zed://ssh/alice@dev.example.com/work/project/a%20b.ts',
    ],
    [
      'zed percent-encodes plus in host segment',
      { appId: 'zed', host: 'alice@dev+box', path: '/work/a.md' },
      'zed://ssh/alice@dev%2Bbox/work/a.md',
    ],
    [
      'zed ssh:// address keeps literal port colon',
      { appId: 'zed', host: 'ssh://alice@example.com:2222/', path: '/srv/a.md' },
      'zed://ssh/alice@example.com:2222/srv/a.md',
    ],
    [
      'zed bracketed IPv6 host keeps literal brackets',
      { appId: 'zed', host: 'ssh://alice@[::1]:2222', path: '/srv/a.md' },
      'zed://ssh/alice@[::1]:2222/srv/a.md',
    ],
    [
      'zed bare IPv6 host wraps literal brackets',
      { appId: 'zed', host: 'alice@2001:db8::1', path: '/srv/a.md' },
      'zed://ssh/alice@[2001:db8::1]/srv/a.md',
    ],
    [
      'linux path keeps backslash in file name',
      { appId: 'vscode', host: 'sample-remote-box', path: '/srv/foo\\bar.md' },
      'vscode://vscode-remote/ssh-remote+sample-remote-box/srv/foo%5Cbar.md:1:1',
    ],
    [
      'vscode remote workspace directory opens in new window without line suffix',
      { appId: 'vscode', host: 'alice@dev.example.com', path: '/srv/sample-notes-app', isDirectory: true },
      'vscode://vscode-remote/ssh-remote+alice%40dev.example.com/srv/sample-notes-app?windowId=_blank',
    ],
    [
      'cursor remote workspace directory with custom port uses hex JSON authority and windowId=_blank',
      { appId: 'cursor', host: 'ssh://alice@example.com:2222', path: '/home/alice/my project', isDirectory: true },
      `cursor://vscode-remote/ssh-remote+${hexJson({ hostName: 'example.com', user: 'alice', port: 2222 })}/home/alice/my%20project?windowId=_blank`,
    ],
    [
      'zed remote workspace directory uses zed://ssh folder URL',
      { appId: 'zed', host: 'alice@dev.example.com', path: '/srv/sample-notes-app', isDirectory: true },
      'zed://ssh/alice@dev.example.com/srv/sample-notes-app',
    ],
  ])('builds exact URL for %s', (_name, input, expected) => {
    expect(buildRemoteOpenInUrl(input)).toEqual({ ok: true, url: expected });
  });

  it.each([
    ['unknown file manager appId', { appId: 'finder', host: 'sol', path: '/work/a.md' }],
    ['unknown terminal appId', { appId: 'terminal', host: 'sol', path: '/work/a.md' }],
    ['prototype key appId', { appId: 'toString', host: 'sol', path: '/work/a.md' }],
    ['empty host', { appId: 'vscode', host: '', path: '/work/a.md' }],
    ['blank host', { appId: 'vscode', host: '   ', path: '/work/a.md' }],
    ['host starting with dash', { appId: 'vscode', host: '-oProxyCommand=touch /tmp/pwn', path: '/work/a.md' }],
    ['padded host starting with dash', { appId: 'vscode', host: '  -oProxyCommand=touch /tmp/pwn', path: '/work/a.md' }],
    ['host with LF', { appId: 'vscode', host: 'alice@dev\nbox', path: '/work/a.md' }],
    ['host with CR', { appId: 'vscode', host: 'alice@dev\rbox', path: '/work/a.md' }],
    ['host with NUL', { appId: 'vscode', host: 'dev\0box', path: '/work/a.md' }],
    ['host over 512 chars', { appId: 'vscode', host: 'a'.repeat(513), path: '/work/a.md' }],
    ['host with space', { appId: 'vscode', host: 'alice@dev box', path: '/work/a.md' }],
    ['empty user', { appId: 'vscode', host: '@example.com', path: '/work/a.md' }],
    ['ssh:// with empty host', { appId: 'vscode', host: 'ssh://', path: '/work/a.md' }],
    ['ssh:// with root slash only', { appId: 'vscode', host: 'ssh:///', path: '/work/a.md' }],
    ['ssh:// host starting with dash', { appId: 'vscode', host: 'ssh://-oProxyCommand=evil', path: '/work/a.md' }],
    ['ssh:// host with path', { appId: 'vscode', host: 'ssh://example.com/etc', path: '/work/a.md' }],
    ['bare host with trailing slash', { appId: 'vscode', host: 'example.com/', path: '/work/a.md' }],
    ['unclosed IPv6 bracket', { appId: 'vscode', host: 'ssh://[::1:2222', path: '/work/a.md' }],
    ['brackets around non-IPv6 hostname', { appId: 'vscode', host: '[example.com]:2222', path: '/work/a.md' }],
    ['non-numeric port', { appId: 'vscode', host: 'example.com:abc', path: '/work/a.md' }],
    ['port zero', { appId: 'vscode', host: 'example.com:0', path: '/work/a.md' }],
    ['port over 65535', { appId: 'vscode', host: 'ssh://example.com:70000', path: '/work/a.md' }],
    ['empty path', { appId: 'vscode', host: 'sol', path: '' }],
    ['relative path', { appId: 'vscode', host: 'sol', path: 'notes.md' }],
    ['Windows drive path', { appId: 'vscode', host: 'sol', path: 'C:\\work\\a.md' }],
    ['Windows UNC path', { appId: 'zed', host: 'sol', path: '\\\\server\\share\\a.md' }],
    ['path with LF', { appId: 'vscode', host: 'sol', path: '/work/a\nb.md' }],
    ['path with CR', { appId: 'vscode', host: 'sol', path: '/work/a\rb.md' }],
    ['path with NUL', { appId: 'vscode', host: 'sol', path: '/work/a\0b.md' }],
    ['zero line', { appId: 'vscode', host: 'sol', path: '/work/a.md', line: 0 }],
    ['negative line', { appId: 'vscode', host: 'sol', path: '/work/a.md', line: -2 }],
    ['fractional line', { appId: 'vscode', host: 'sol', path: '/work/a.md', line: 1.5 }],
    ['NaN line', { appId: 'vscode', host: 'sol', path: '/work/a.md', line: Number.NaN }],
  ])('rejects invalid input (%s)', (_name, input) => {
    expect(buildRemoteOpenInUrl(input)).toEqual({ ok: false, error: expect.any(String) });
  });

  it('accepts a 512-character ssh host', () => {
    const result = buildRemoteOpenInUrl({ appId: 'vscode', host: 'a'.repeat(512), path: '/work/a.md' });
    expect(result.ok).toBe(true);
  });
});

describe('openRemoteInApp', () => {
  it('opens the built URL through shell.openExternal and returns ok', async () => {
    const openExternal = vi.fn(async (_url: string) => undefined);
    const result = await openRemoteInApp(
      { appId: 'vscode', host: 'dev@sample-remote-box', path: '/srv/sample-notes-app/notes.md', line: 6 },
      { shell: { openExternal } },
    );
    expect(result).toEqual({ ok: true });
    expect(openExternal).toHaveBeenCalledExactlyOnceWith(
      'vscode://vscode-remote/ssh-remote+dev%40sample-remote-box/srv/sample-notes-app/notes.md:6:1',
    );
  });

  it('returns shell.openExternal failure without throwing', async () => {
    const openExternal = vi.fn(async (_url: string) => Promise.reject(new Error('xdg-open failed')));
    const result = await openRemoteInApp(
      { appId: 'zed', host: 'sample-remote-box', path: '/srv/notes.md' },
      { shell: { openExternal } },
    );
    expect(result).toEqual({ ok: false, error: 'xdg-open failed' });
    expect(openExternal).toHaveBeenCalledExactlyOnceWith('zed://ssh/sample-remote-box/srv/notes.md');
  });

  it.each([
    { appId: 'finder', host: 'sample-remote-box', path: '/srv/notes.md' },
    { appId: 'vscode', host: '-oProxyCommand=evil', path: '/srv/notes.md' },
    { appId: 'vscode', host: 'sample-remote-box', path: '/srv/bad\npath.md' },
  ])('rejects invalid input without calling shell.openExternal', async (input) => {
    const openExternal = vi.fn(async (_url: string) => undefined);
    const result = await openRemoteInApp(input, { shell: { openExternal } });
    expect(result.ok).toBe(false);
    expect(openExternal).not.toHaveBeenCalled();
  });
});

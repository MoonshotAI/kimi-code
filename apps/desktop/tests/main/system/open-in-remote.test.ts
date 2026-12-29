import { describe, expect, it, vi } from 'vitest';

import { buildRemoteOpenInUrl, listAvailableOpenInApps, openRemoteInApp } from '../../../src/main/system/open-in';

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
      'vscode-insiders with explicit line and user@host',
      { appId: 'vscode-insiders', host: 'alice@dev.example.com', path: '/srv/notes.md', line: 12 },
      'vscode-insiders://vscode-remote/ssh-remote+alice%40dev.example.com/srv/notes.md:12:1',
    ],
    [
      'cursor with spaces and non-ASCII path segments',
      { appId: 'cursor', host: '  ssh://alice@example.com/  ', path: '/home/alice/示例 目录/季度 规划 notes.md' },
      'cursor://vscode-remote/ssh-remote+alice%40example.com/home/alice/%E7%A4%BA%E4%BE%8B%20%E7%9B%AE%E5%BD%95/%E5%AD%A3%E5%BA%A6%20%E8%A7%84%E5%88%92%20notes.md:1:1',
    ],
    [
      'ssh:// address with user and port uses hex JSON authority',
      { appId: 'vscode', host: 'ssh://alice@example.com:2222', path: '/srv/a.md', line: 5 },
      `vscode://vscode-remote/ssh-remote+${hexJson({ hostName: 'example.com', user: 'alice', port: 2222 })}/srv/a.md:5:1`,
    ],
    [
      'plus in user uses hex JSON authority',
      { appId: 'vscode', host: 'alice+dev@dev+box', path: '/srv/a b.md' },
      `vscode://vscode-remote/ssh-remote+${hexJson({ hostName: 'dev+box', user: 'alice+dev' })}/srv/a%20b.md:1:1`,
    ],
    [
      'bracketed IPv6 ssh:// host with port strips brackets in hex JSON authority',
      { appId: 'vscode', host: 'ssh://alice@[::1]:2222', path: '/srv/a.md', line: 3 },
      `vscode://vscode-remote/ssh-remote+${hexJson({ hostName: '::1', user: 'alice', port: 2222 })}/srv/a.md:3:1`,
    ],
    [
      'zed user@host with port and space in path',
      { appId: 'zed', host: 'ssh://alice@dev.example.com:2222/', path: '/work/project/a b.ts' },
      'zed://ssh/alice@dev.example.com:2222/work/project/a%20b.ts',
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
      'zed remote workspace directory uses zed://ssh folder URL',
      { appId: 'zed', host: 'alice@dev.example.com', path: '/srv/sample-notes-app', isDirectory: true },
      'zed://ssh/alice@dev.example.com/srv/sample-notes-app',
    ],
    [
      'vscode Windows remote file path normalizes drive and backslashes',
      { appId: 'vscode', host: 'alice@win-box', path: 'C:\\Users\\alice\\my app\\notes.md', line: 7 },
      'vscode://vscode-remote/ssh-remote+alice%40win-box/C:/Users/alice/my%20app/notes.md:7:1',
    ],
    [
      'cursor Windows remote workspace directory opens in new window',
      { appId: 'cursor', host: 'win-box', path: 'D:\\work\\repo', isDirectory: true },
      'cursor://vscode-remote/ssh-remote+win-box/D:/work/repo?windowId=_blank',
    ],
  ])('builds exact URL for %s', (_name, input, expected) => {
    expect(buildRemoteOpenInUrl(input)).toEqual({ ok: true, url: expected });
  });

  it.each([
    ['non-whitelisted appId', { appId: 'finder', host: 'sol', path: '/work/a.md' }],
    ['blank host', { appId: 'vscode', host: '   ', path: '/work/a.md' }],
    ['host starting with dash', { appId: 'vscode', host: 'ssh://-oProxyCommand=evil', path: '/work/a.md' }],
    ['host with control char', { appId: 'vscode', host: 'alice@dev\nbox', path: '/work/a.md' }],
    ['port out of range', { appId: 'vscode', host: 'ssh://example.com:70000', path: '/work/a.md' }],
    ['relative path', { appId: 'vscode', host: 'sol', path: 'notes.md' }],
    ['Windows drive path in zed', { appId: 'zed', host: 'sol', path: 'C:\\work\\a.md' }],
    ['Windows UNC path', { appId: 'vscode', host: 'sol', path: '\\\\server\\share\\a.md' }],
    ['path with control char', { appId: 'vscode', host: 'sol', path: '/work/a\0b.md' }],
    ['non-positive line', { appId: 'vscode', host: 'sol', path: '/work/a.md', line: 0 }],
  ])('rejects invalid input (%s)', (_name, input) => {
    expect(buildRemoteOpenInUrl(input)).toEqual({ ok: false, error: expect.any(String) });
  });
});

describe('openRemoteInApp', () => {
  it('opens the built URL through shell.openExternal and surfaces failures', async () => {
    const openExternal = vi.fn(async (_url: string) => undefined);
    await expect(
      openRemoteInApp(
        { appId: 'vscode', host: 'dev@sample-remote-box', path: '/srv/notes.md', line: 6 },
        { shell: { openExternal } },
      ),
    ).resolves.toEqual({ ok: true });
    expect(openExternal).toHaveBeenCalledExactlyOnceWith(
      'vscode://vscode-remote/ssh-remote+dev%40sample-remote-box/srv/notes.md:6:1',
    );

    openExternal.mockRejectedValueOnce(new Error('xdg-open failed'));
    await expect(
      openRemoteInApp({ appId: 'zed', host: 'sample-remote-box', path: '/srv/notes.md' }, { shell: { openExternal } }),
    ).resolves.toEqual({ ok: false, error: 'xdg-open failed' });
  });

  it('does not treat a Windows dotfile named .pdf as a PDF extension on macOS', async () => {
    const exists = (candidate: string) => candidate === '/Applications/Visual Studio Code.app';
    const dotfileApps = await listAvailableOpenInApps({
      platform: 'darwin',
      home: '/Users/dev',
      exists,
      filePath: 'C:\\work\\.pdf',
    });
    expect(dotfileApps.map((app) => app.id)).toContain('vscode');

    const pdfApps = await listAvailableOpenInApps({
      platform: 'darwin',
      home: '/Users/dev',
      exists,
      filePath: 'C:\\work\\manual.pdf',
    });
    expect(pdfApps.map((app) => app.id)).not.toContain('vscode');
  });
});

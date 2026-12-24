import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  app: {
    isPackaged: true,
    getVersion: vi.fn(() => '1.1.0'),
    getPath: vi.fn(() => '/tmp/userData'),
    setAsDefaultProtocolClient: vi.fn(),
    relaunch: vi.fn(),
    exit: vi.fn(),
  },
  markCleanExit: vi.fn(),
  log: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

vi.mock('electron', () => ({ app: mocks.app }));
vi.mock('../../../src/main/app/launch-state', () => ({ markCleanExit: mocks.markCleanExit }));
vi.mock('../../../src/main/diagnostics/log', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/main/diagnostics/log')>();
  return { ...actual, log: mocks.log };
});

import {
  CANARY_DEEP_LINK_SCHEME,
  DEEP_LINK_SCHEME,
  deepLinkSchemeAvailable,
  extractDeepLink,
  handleDeepLink,
  isKnownDeepLink,
  registerDeepLinkScheme,
} from '../../../src/main/app/deep-link';
import { scheduleDesktopRelaunch } from '../../../src/main/app/relaunch';

beforeEach(() => {
  vi.clearAllMocks();
  mocks.app.isPackaged = true;
  mocks.app.getVersion.mockReturnValue('1.1.0');
});

describe('isKnownDeepLink', () => {
  it('accepts the auth-success URL', () => {
    expect(isKnownDeepLink('kimi-code://auth/success')).toBe(true);
  });

  it('accepts scheme/host case variants but keeps the path case-sensitive', () => {
    expect(isKnownDeepLink('KIMI-CODE://auth/success')).toBe(true);
    expect(isKnownDeepLink('kimi-code://AUTH/success')).toBe(true);
    expect(isKnownDeepLink('kimi-code://auth/Success')).toBe(false);
  });

  it('rejects unknown paths, schemes, and junk', () => {
    expect(isKnownDeepLink('kimi-code://auth/success/extra')).toBe(false);
    expect(isKnownDeepLink('kimi-code://auth/failure')).toBe(false);
    expect(isKnownDeepLink('kimi-code://open')).toBe(false);
    expect(isKnownDeepLink('https://auth/success')).toBe(false);
    expect(isKnownDeepLink('kimi-code:auth/success')).toBe(false);
    expect(isKnownDeepLink('')).toBe(false);
  });

  it('rejects query and fragment', () => {
    expect(isKnownDeepLink('kimi-code://auth/success?code=x')).toBe(false);
    expect(isKnownDeepLink('kimi-code://auth/success#token=x')).toBe(false);
  });
});

describe('extractDeepLink', () => {
  it('finds a deep link among process arguments', () => {
    expect(extractDeepLink(['Kimi Code.exe', '--new-chat', 'kimi-code://auth/success'])).toBe(
      'kimi-code://auth/success',
    );
  });

  it('finds a deep link with an uppercased scheme (same protocol)', () => {
    expect(extractDeepLink(['Kimi Code.exe', 'KIMI-CODE://unknown/path'])).toBe(
      'KIMI-CODE://unknown/path',
    );
  });

  it('finds a canary deep link among process arguments', () => {
    expect(extractDeepLink(['Kimi Code Canary.exe', 'kimi-code-canary://pr-preview/6054'])).toBe(
      'kimi-code-canary://pr-preview/6054',
    );
    expect(extractDeepLink(['Kimi Code Canary.exe', 'KIMI-CODE-CANARY://unknown'])).toBe(
      'KIMI-CODE-CANARY://unknown',
    );
  });

  it('returns undefined for a plain relaunch argv', () => {
    expect(extractDeepLink(['Kimi Code.exe'])).toBeUndefined();
    expect(extractDeepLink(['electron', '.', '--workspace=/work/kimi'])).toBeUndefined();
  });
});

describe('registerDeepLinkScheme', () => {
  const realPlatform = process.platform;

  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: realPlatform, enumerable: true, configurable: true });
  });

  function asWindows(): void {
    Object.defineProperty(process, 'platform', { value: 'win32', enumerable: true, configurable: true });
  }

  function asMac(): void {
    Object.defineProperty(process, 'platform', { value: 'darwin', enumerable: true, configurable: true });
  }

  it('no-ops in packaged builds on macOS/Linux (Info.plist / desktop file register it)', () => {
    asMac();
    mocks.app.isPackaged = true;
    registerDeepLinkScheme();
    expect(mocks.app.setAsDefaultProtocolClient).not.toHaveBeenCalled();
  });

  it('registers the scheme for unpackaged dev launches on Windows/Linux', () => {
    asWindows();
    mocks.app.isPackaged = false;
    registerDeepLinkScheme();
    expect(mocks.app.setAsDefaultProtocolClient).toHaveBeenCalledWith(
      DEEP_LINK_SCHEME,
      process.execPath,
      [process.argv[1] ?? '.'],
    );
  });

  it('no-ops on macOS dev — registration would claim the bare Electron.app runtime', () => {
    asMac();
    mocks.app.isPackaged = false;
    registerDeepLinkScheme();
    expect(mocks.app.setAsDefaultProtocolClient).not.toHaveBeenCalled();
  });

  it('repairs stable protocol registration on Windows when packaged', () => {
    asWindows();
    mocks.app.isPackaged = true;
    registerDeepLinkScheme();
    expect(mocks.app.setAsDefaultProtocolClient).toHaveBeenCalledWith(DEEP_LINK_SCHEME);
  });

  it.each(['1', 'quiet'])('skips registration in e2e mode %s so tests never take over the system handler', (mode) => {
    asWindows();
    mocks.app.isPackaged = false;
    vi.stubEnv('KIMI_DESKTOP_E2E', mode);
    registerDeepLinkScheme();
    expect(mocks.app.setAsDefaultProtocolClient).not.toHaveBeenCalled();
  });

  it.each([
    ['packaged stable builds on macOS', 'darwin', true, '1.1.0', true],
    ['unpackaged dev launches on Windows', 'win32', false, '1.1.0', true],
    ['unpackaged dev launches on macOS', 'darwin', false, '1.1.0', false],
    ['canary builds', 'win32', true, '1.1.1-canary.1', false],
    ['preview builds', 'darwin', true, '1.1.1-preview.123.1.g12345678', false],
  ])('reports whether %s open kimi-code:// links', (_case, platform, packaged, version, available) => {
    Object.defineProperty(process, 'platform', { value: platform, enumerable: true, configurable: true });
    mocks.app.isPackaged = packaged;
    mocks.app.getVersion.mockReturnValue(version);
    expect(deepLinkSchemeAvailable()).toBe(available);
  });

  it('reports kimi-code:// links as unavailable in e2e mode', () => {
    asWindows();
    mocks.app.isPackaged = false;
    vi.stubEnv('KIMI_DESKTOP_E2E', '1');
    expect(deepLinkSchemeAvailable()).toBe(false);
  });

  it('repairs isolated canary protocol registration on Windows without touching stable scheme', () => {
    asWindows();
    mocks.app.isPackaged = true;
    mocks.app.getVersion.mockReturnValue('1.1.1-canary.1');
    registerDeepLinkScheme();
    expect(mocks.app.setAsDefaultProtocolClient).toHaveBeenCalledExactlyOnceWith(CANARY_DEEP_LINK_SCHEME);
  });

  it('registers canary scheme for unpackaged dev canary launches on Windows', () => {
    asWindows();
    mocks.app.isPackaged = false;
    vi.stubEnv('KIMI_DESKTOP_CANARY', 'true');
    registerDeepLinkScheme();
    expect(mocks.app.setAsDefaultProtocolClient).toHaveBeenCalledExactlyOnceWith(
      CANARY_DEEP_LINK_SCHEME,
      process.execPath,
      [process.argv[1] ?? '.'],
    );
  });

  it('does not register any protocol scheme for preview builds', () => {
    asWindows();
    mocks.app.getVersion.mockReturnValue('1.1.1-preview.123.1.g12345678');
    registerDeepLinkScheme();
    expect(mocks.app.setAsDefaultProtocolClient).not.toHaveBeenCalled();
  });

  it('swallows OS registration failures instead of crashing startup', () => {
    mocks.app.isPackaged = false;
    mocks.app.setAsDefaultProtocolClient.mockImplementationOnce(() => {
      throw new Error('registry write failed');
    });
    expect(() => registerDeepLinkScheme()).not.toThrow();
  });
});

describe('handleDeepLink', () => {
  it('shows the main window for the whitelisted auth-success URL', () => {
    const showMainWindow = vi.fn();
    handleDeepLink('kimi-code://auth/success', showMainWindow);
    expect(showMainWindow).toHaveBeenCalledOnce();
  });

  it('wakes the renderer after showing the window for a whitelisted URL', () => {
    const showMainWindow = vi.fn();
    const notifyAuth = vi.fn();
    handleDeepLink('kimi-code://auth/success', showMainWindow, notifyAuth);
    expect(notifyAuth).toHaveBeenCalledOnce();
    expect(showMainWindow.mock.invocationCallOrder[0]).toBeLessThan(
      notifyAuth.mock.invocationCallOrder[0]!,
    );
  });

  it('does not wake the renderer for an unknown URL', () => {
    const showMainWindow = vi.fn();
    const notifyAuth = vi.fn();
    handleDeepLink('kimi-code://unknown/path', showMainWindow, notifyAuth);
    expect(showMainWindow).not.toHaveBeenCalled();
    expect(notifyAuth).not.toHaveBeenCalled();
  });

  it('shows the main window for a case-variant of the whitelisted URL', () => {
    const showMainWindow = vi.fn();
    handleDeepLink('KIMI-CODE://AUTH/success', showMainWindow);
    expect(showMainWindow).toHaveBeenCalledOnce();
  });

  it('ignores unknown URLs', () => {
    const showMainWindow = vi.fn();
    handleDeepLink('kimi-code://unknown/path', showMainWindow);
    expect(showMainWindow).not.toHaveBeenCalled();
  });

  it('redacts query and fragment before logging an unknown URL', () => {
    handleDeepLink('kimi-code://unknown/path?code=secret#token=abc', vi.fn());
    expect(mocks.log.warn).toHaveBeenCalledWith(
      '[kimi-desktop] ignoring unknown deep link: kimi-code://unknown/path',
    );
  });
});

describe('workspace deep links', () => {
  it.each(['', '/'])('opens an encoded absolute workspace with pathname "%s"', (pathname) => {
    const root = resolve('项目 & a#b%');
    const show = vi.fn();
    const auth = vi.fn();
    const open = vi.fn();
    handleDeepLink(`kimi-code://open${pathname}?root=${encodeURIComponent(root)}&new=1`, show, auth, open);
    expect(show).toHaveBeenCalledOnce();
    expect(open).toHaveBeenCalledExactlyOnceWith(root);
    expect(show.mock.invocationCallOrder[0]).toBeLessThan(open.mock.invocationCallOrder[0]!);
    expect(auth).not.toHaveBeenCalled();
  });

  it.each(['', 'relative', '../project'])('rejects invalid root %s', (root) => {
    expect(isKnownDeepLink(`kimi-code://open?root=${encodeURIComponent(root)}`)).toBe(false);
  });

  it.each(['', '&new=1'])('opens the decoded workspace without notifying auth %s', (suffix) => {
    const root = '/tmp/项目 & a#b%';
    const show = vi.fn();
    const auth = vi.fn();
    const open = vi.fn();
    handleDeepLink(`kimi-code://open?root=${encodeURIComponent(root)}${suffix}`, show, auth, open);
    expect(show).toHaveBeenCalledOnce();
    expect(open).toHaveBeenCalledWith(root);
    expect(auth).not.toHaveBeenCalled();
  });

  it.each([
    'kimi-code://open?root=/tmp&new=0',
    'kimi-code://open/extra?root=/tmp',
    'kimi-code://open?root=/tmp#fragment',
    'kimi-code://open?root=/tmp&root=/other',
    'kimi-code://open?root=/tmp%00',
    'kimi-code://user@open?root=/tmp',
    'https://open?root=/tmp',
    'kimi-code://open//?root=/tmp',
    'kimi-code://open/?root=relative',
    'kimi-code://open/?root=/tmp&new=0',
    'kimi-code://open/?root=/tmp#fragment',
    'kimi-code://open/?root=/tmp&root=/other',
    'kimi-code://open/?root=/tmp%00',
    'kimi-code://user@open/?root=/tmp',
  ])('ignores malformed workspace links: %s', (url) => {
    const show = vi.fn();
    const open = vi.fn();
    handleDeepLink(url, show, vi.fn(), open);
    expect(show).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
  });
});

describe('session deep links', () => {
  it.each([
    ['kimi-code://sessions/session_00000000-0000-4000-8000-000000000003', 'session_00000000-0000-4000-8000-000000000003'],
    ['KIMI-CODE://SESSIONS/Session_1', 'Session_1'],
  ])('opens the session in %s after showing the window', (url, sessionId) => {
    const show = vi.fn();
    const auth = vi.fn();
    const openWorkspace = vi.fn();
    const openSession = vi.fn();
    handleDeepLink(url, show, auth, openWorkspace, openSession);
    expect(show).toHaveBeenCalledOnce();
    expect(openSession).toHaveBeenCalledExactlyOnceWith(sessionId);
    expect(show.mock.invocationCallOrder[0]).toBeLessThan(openSession.mock.invocationCallOrder[0]!);
    expect(auth).not.toHaveBeenCalled();
    expect(openWorkspace).not.toHaveBeenCalled();
  });

  it.each([
    'kimi-code://sessions',
    'kimi-code://sessions/',
    'kimi-code://sessions/session_1/',
    'kimi-code://sessions/wd_app/session_1',
    'kimi-code://sessions/session_1?prompt=hi',
    'kimi-code://sessions/session_1#turn',
    'kimi-code://sessions/session%2F1',
    'kimi-code://sessions/..',
    'kimi-code://user@sessions/session_1',
    `kimi-code://sessions/${'a'.repeat(129)}`,
    'kimi-code://session/session_1',
    'https://sessions/session_1',
  ])('ignores malformed session links: %s', (url) => {
    const show = vi.fn();
    const openSession = vi.fn();
    expect(isKnownDeepLink(url)).toBe(false);
    handleDeepLink(url, show, vi.fn(), vi.fn(), openSession);
    expect(show).not.toHaveBeenCalled();
    expect(openSession).not.toHaveBeenCalled();
  });
});

describe('plugin deep links and OAuth callback redaction', () => {
  it.each([
    'kimi-code://plugins/acme-board',
    'kimi-code://plugins/acme-board/tasks/42',
    'KIMI-CODE://PLUGINS/canvas-studio/board?tab=overview',
    'kimi-code://plugins/acme-board/oauth/callback?code=secret_oauth_code_123&state=csrf_token_456',
  ])('routes %s to openPluginDeepLink and redacts query secrets from logs', (url) => {
    const show = vi.fn();
    const auth = vi.fn();
    const openWorkspace = vi.fn();
    const openSession = vi.fn();
    const openPrPreview = vi.fn();
    const openPlugin = vi.fn();

    expect(isKnownDeepLink(url)).toBe(true);
    handleDeepLink(url, show, auth, openWorkspace, openSession, openPrPreview, openPlugin);

    expect(show).toHaveBeenCalledOnce();
    expect(openPlugin).toHaveBeenCalledExactlyOnceWith(url);
    expect(show.mock.invocationCallOrder[0]).toBeLessThan(openPlugin.mock.invocationCallOrder[0]!);
    expect(auth).not.toHaveBeenCalled();
    expect(openWorkspace).not.toHaveBeenCalled();
    expect(openSession).not.toHaveBeenCalled();
    expect(openPrPreview).not.toHaveBeenCalled();

    const loggedLines = [
      ...mocks.log.info.mock.calls.flat(),
      ...mocks.log.warn.mock.calls.flat(),
      ...mocks.log.error.mock.calls.flat(),
    ].join('\n');
    expect(loggedLines).not.toContain('secret_oauth_code_123');
    expect(loggedLines).not.toContain('csrf_token_456');
  });

  it.each([
    'kimi-code://plugins',
    'kimi-code://plugins/',
    'kimi-code://plugins//acme-board',
    'kimi-code://plugins/../acme-board',
    'kimi-code://plugins/acme-board/../secret',
    'kimi-code://plugins/-invalid-start/path',
    'kimi-code://plugins/acme-board/path#fragment',
    'kimi-code://user@plugins/acme-board/path',
    'kimi-code-canary://plugins/acme-board/path',
  ])('rejects malformed plugin deep link: %s', (url) => {
    const show = vi.fn();
    const openPlugin = vi.fn();
    expect(isKnownDeepLink(url)).toBe(false);
    handleDeepLink(url, show, vi.fn(), vi.fn(), vi.fn(), vi.fn(), openPlugin);
    expect(show).not.toHaveBeenCalled();
    expect(openPlugin).not.toHaveBeenCalled();
  });
  it('routes canary plugin deep links on canary builds without cross-routing stable links', () => {
    mocks.app.isPackaged = true;
    mocks.app.getVersion.mockReturnValue('1.41.0-canary.1');
    const show = vi.fn();
    const openPlugin = vi.fn();
    const canaryUrl = 'kimi-code-canary://plugins/acme-board/oauth/callback?code=secret_canary_code';

    expect(isKnownDeepLink(canaryUrl)).toBe(true);
    expect(isKnownDeepLink('kimi-code://plugins/acme-board/oauth/callback')).toBe(false);

    handleDeepLink(canaryUrl, show, vi.fn(), vi.fn(), vi.fn(), vi.fn(), openPlugin);
    expect(show).toHaveBeenCalledOnce();
    expect(openPlugin).toHaveBeenCalledExactlyOnceWith(canaryUrl);

    const loggedLines = [
      ...mocks.log.info.mock.calls.flat(),
      ...mocks.log.warn.mock.calls.flat(),
    ].join('\n');
    expect(loggedLines).not.toContain('secret_canary_code');
  });
});

describe('canary PR preview deep links', () => {
  it.each([
    ['kimi-code-canary://pr-preview/6054', 6054],
    ['KIMI-CODE-CANARY://PR-PREVIEW/42', 42],
    ['kimi-code-canary://pr-preview?pr=6054', 6054],
    ['kimi-code-canary://pr-preview/?pr=999999999', 999999999],
  ])('opens PR preview modal prefill for %s in canary builds after showing the window', (url, pr) => {
    mocks.app.getVersion.mockReturnValue('1.41.0-canary.1');
    const show = vi.fn();
    const auth = vi.fn();
    const openWorkspace = vi.fn();
    const openSession = vi.fn();
    const openPrPreview = vi.fn();
    expect(isKnownDeepLink(url)).toBe(true);
    handleDeepLink(url, show, auth, openWorkspace, openSession, openPrPreview);
    expect(show).toHaveBeenCalledOnce();
    expect(openPrPreview).toHaveBeenCalledExactlyOnceWith(pr);
    expect(show.mock.invocationCallOrder[0]).toBeLessThan(openPrPreview.mock.invocationCallOrder[0]!);
    expect(auth).not.toHaveBeenCalled();
    expect(openWorkspace).not.toHaveBeenCalled();
    expect(openSession).not.toHaveBeenCalled();
  });

  it('accepts canary PR preview links in unpackaged local dev builds', () => {
    mocks.app.isPackaged = false;
    mocks.app.getVersion.mockReturnValue('1.41.0');
    expect(isKnownDeepLink('kimi-code-canary://pr-preview/6054')).toBe(true);
  });

  it('isolates schemes across packaged channels', () => {
    mocks.app.isPackaged = true;
    mocks.app.getVersion.mockReturnValue('1.41.0');
    expect(isKnownDeepLink('kimi-code-canary://pr-preview/6054')).toBe(false);

    mocks.app.getVersion.mockReturnValue('1.41.0-canary.1');
    expect(isKnownDeepLink('kimi-code://sessions/session_1')).toBe(false);
    expect(isKnownDeepLink('kimi-code://open?root=/tmp')).toBe(false);
    expect(isKnownDeepLink('kimi-code://auth/success')).toBe(false);
    expect(isKnownDeepLink('kimi-code-canary://sessions/session_1')).toBe(false);
    expect(isKnownDeepLink('kimi-code-canary://open?root=/tmp')).toBe(false);
    expect(isKnownDeepLink('kimi-code-canary://auth/success')).toBe(false);

    mocks.app.getVersion.mockReturnValue('1.41.0-preview.123.1.g12345678');
    expect(isKnownDeepLink('kimi-code-canary://pr-preview/6054')).toBe(false);
  });

  it.each([
    'kimi-code-canary://pr-preview',
    'kimi-code-canary://pr-preview/',
    'kimi-code-canary://pr-preview/0',
    'kimi-code-canary://pr-preview/0123',
    'kimi-code-canary://pr-preview/-5',
    'kimi-code-canary://pr-preview/6054/',
    'kimi-code-canary://pr-preview/6054/extra',
    'kimi-code-canary://pr-preview/1000000000',
    'kimi-code-canary://pr-preview/abc',
    'kimi-code-canary://pr-preview/6054?pr=6054',
    'kimi-code-canary://pr-preview?pr=0',
    'kimi-code-canary://pr-preview?pr=6054&pr=6055',
    'kimi-code-canary://pr-preview?pr=6054&auto=1',
    'kimi-code-canary://pr-preview/6054#now',
    'kimi-code-canary://user@pr-preview/6054',
    'kimi-code://pr-preview/6054',
  ])('ignores malformed PR preview link: %s', (url) => {
    mocks.app.getVersion.mockReturnValue('1.41.0-canary.1');
    const show = vi.fn();
    const openPrPreview = vi.fn();
    expect(isKnownDeepLink(url)).toBe(false);
    handleDeepLink(url, show, vi.fn(), vi.fn(), vi.fn(), openPrPreview);
    expect(show).not.toHaveBeenCalled();
    expect(openPrPreview).not.toHaveBeenCalled();
  });

  it('strips cold-launch deep-link URLs and --no-pr-preview when scheduling desktop relaunch', async () => {
    const originalArgv = process.argv;
    process.argv = [
      'Kimi Code Canary.exe',
      '--workspace=/work/kimi',
      '--no-pr-preview',
      'kimi-code-canary://pr-preview/6054',
    ];
    try {
      scheduleDesktopRelaunch();
      await vi.waitFor(() => expect(mocks.app.exit).toHaveBeenCalledExactlyOnceWith(0));
      expect(mocks.app.relaunch).toHaveBeenCalledExactlyOnceWith({
        args: ['--workspace=/work/kimi'],
      });
    } finally {
      process.argv = originalArgv;
    }
  });
});

describe('plugin install deep links', () => {
  it.each([
    [
      'kimi-code://plugin-install?source=https%3A%2F%2Fplugins.example.com%2Fboard-1.0.0.zip',
      '1.41.0',
      { source: 'https://plugins.example.com/board-1.0.0.zip' },
    ],
    [
      'kimi-code://plugin-install/?source=git%40git.example.com%3Ateam%2Fext.git%23main%3Aplugins%2Fdemo',
      '1.41.0',
      { source: 'git@git.example.com:team/ext.git#main:plugins/demo' },
    ],
    [
      'kimi-code-canary://plugin-install?source=https%3A%2F%2Fgit.example.com%2Forg%2Frepo%2F-%2Ftree%2Fmain%2Fplugins%2Fboard',
      '1.41.0-canary.1',
      { source: 'https://git.example.com/org/repo/-/tree/main/plugins/board' },
    ],
    ['kimi-code://plugin-install?id=official-plugin', '1.41.0', { catalogId: 'official-plugin' }],
    ['KIMI-CODE://PLUGIN-INSTALL?id=official-plugin', '1.41.0', { catalogId: 'official-plugin' }],
    ['kimi-code-canary://plugin-install/?id=official.plugin_2', '1.41.0-canary.1', { catalogId: 'official.plugin_2' }],
  ])('routes %s to openPluginInstall after showing the window', (url, version, request) => {
    mocks.app.getVersion.mockReturnValue(version);
    const show = vi.fn();
    const auth = vi.fn();
    const openPlugin = vi.fn();
    const openPluginInstall = vi.fn();

    expect(isKnownDeepLink(url)).toBe(true);
    handleDeepLink(url, show, auth, vi.fn(), vi.fn(), vi.fn(), openPlugin, openPluginInstall);

    expect(show).toHaveBeenCalledOnce();
    expect(openPluginInstall).toHaveBeenCalledExactlyOnceWith(request);
    expect(show.mock.invocationCallOrder[0]).toBeLessThan(openPluginInstall.mock.invocationCallOrder[0]!);
    expect(openPlugin).not.toHaveBeenCalled();
    expect(auth).not.toHaveBeenCalled();
    const loggedLines = mocks.log.info.mock.calls.flat().join('\n');
    expect(loggedLines).toContain('kimi-desktop] routing plugin install deep link');
    expect(loggedLines).not.toContain('example.com');
  });

  it.each([
    ['local absolute path', 'kimi-code://plugin-install?source=%2Ftmp%2Fevil-plugin'],
    ['relative path', 'kimi-code://plugin-install?source=.%2Fevil-plugin'],
    ['home path', 'kimi-code://plugin-install?source=~%2Fevil-plugin'],
    ['windows drive path', 'kimi-code://plugin-install?source=C%3A%5Cevil%5Cplugin'],
    ['file URL', 'kimi-code://plugin-install?source=file%3A%2F%2F%2Ftmp%2Fevil.zip'],
    ['UNC path', `kimi-code://plugin-install?source=${encodeURIComponent('\\\\attacker\\share\\plugin')}`],
    ['javascript URL', 'kimi-code://plugin-install?source=javascript%3Aalert(1)'],
    ['data URL', 'kimi-code://plugin-install?source=data%3Atext%2Fplain%2Cx'],
    ['URL credentials', 'kimi-code://plugin-install?source=https%3A%2F%2Fuser%3Asecret%40plugins.example.com%2Fa.zip'],
    ['URL without host', 'kimi-code://plugin-install?source=https%3A%2F%2F%2Fa.zip'],
    ['SSH traversal', 'kimi-code://plugin-install?source=git%40git.example.com%3Ateam%2F..%2F..%2Fetc'],
    ['SSH with shell characters', 'kimi-code://plugin-install?source=git%40git.example.com%3Ateam%2Fext%3Btouch%20x'],
    ['leading whitespace', 'kimi-code://plugin-install?source=%20https%3A%2F%2Fplugins.example.com%2Fa.zip'],
    ['newline', 'kimi-code://plugin-install?source=https%3A%2F%2Fplugins.example.com%2Fa.zip%0Aevil'],
    ['NUL byte', 'kimi-code://plugin-install?source=https%3A%2F%2Fplugins.example.com%2Fa.zip%00'],
    ['over-long source', `kimi-code://plugin-install?source=${encodeURIComponent(`https://plugins.example.com/${'a'.repeat(2048)}.zip`)}`],
    ['both source and id', 'kimi-code://plugin-install?source=https%3A%2F%2Fplugins.example.com%2Fa.zip&id=official-plugin'],
    ['duplicate source', 'kimi-code://plugin-install?source=https%3A%2F%2Fplugins.example.com%2Fa.zip&source=https%3A%2F%2Fplugins.example.com%2Fb.zip'],
    ['duplicate id', 'kimi-code://plugin-install?id=a&id=b'],
    ['unknown extra parameter', 'kimi-code://plugin-install?source=https%3A%2F%2Fplugins.example.com%2Fa.zip&auto=1'],
    ['unknown parameter only', 'kimi-code://plugin-install?name=Official'],
    ['empty source', 'kimi-code://plugin-install?source='],
    ['empty id', 'kimi-code://plugin-install?id='],
    ['no parameters', 'kimi-code://plugin-install'],
    ['no parameters with slash', 'kimi-code://plugin-install/'],
    ['invalid id', 'kimi-code://plugin-install?id=-bad'],
    ['id traversal', 'kimi-code://plugin-install?id=..%2Fevil'],
    ['extra path', 'kimi-code://plugin-install/extra?id=official-plugin'],
    ['fragment', 'kimi-code://plugin-install?id=official-plugin#now'],
    ['userinfo', 'kimi-code://user@plugin-install?id=official-plugin'],
    ['canary scheme on stable build', 'kimi-code-canary://plugin-install?id=official-plugin'],
  ])('rejects %s', (_case, url) => {
    const show = vi.fn();
    const openPluginInstall = vi.fn();
    expect(isKnownDeepLink(url)).toBe(false);
    handleDeepLink(url, show, vi.fn(), vi.fn(), vi.fn(), vi.fn(), vi.fn(), openPluginInstall);
    expect(show).not.toHaveBeenCalled();
    expect(openPluginInstall).not.toHaveBeenCalled();
  });

  it('rejects stable plugin install links on canary builds', () => {
    mocks.app.getVersion.mockReturnValue('1.41.0-canary.1');
    expect(isKnownDeepLink('kimi-code://plugin-install?id=official-plugin')).toBe(false);
  });
});

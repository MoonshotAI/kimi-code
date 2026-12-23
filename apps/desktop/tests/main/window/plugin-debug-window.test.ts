import type { EventEmitter } from 'node:events';

import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

interface FakeWebContents extends EventEmitter {
  id: number;
  session: { id: string };
  mainFrame: { readonly frameToken: string };
  isDestroyed: () => boolean;
  getURL: () => string;
  openDevTools: Mock<(options?: { mode: string }) => void>;
  closeDevTools: Mock<() => void>;
  isDevToolsOpened: () => boolean;
  loadURL: Mock<(url: string) => Promise<void>>;
}

interface FakeBrowserWindowInstance extends EventEmitter {
  options: Record<string, unknown>;
  webContents: FakeWebContents;
  destroyed: boolean;
  minimized: boolean;
  title: string;
  isDestroyed: () => boolean;
  isMinimized: () => boolean;
  restore: Mock<() => void>;
  show: Mock<() => void>;
  focus: Mock<() => void>;
  setTitle: Mock<(nextTitle: string) => void>;
  loadURL: Mock<(url: string) => Promise<void>>;
  close: Mock<() => void>;
  destroy: Mock<() => void>;
}

const mocks = vi.hoisted(() => ({
  createdWindows: [] as FakeBrowserWindowInstance[],
  nextContentsId: 100,
  appListeners: new Map<string, Array<() => void>>(),
  e2eWindowMode: vi.fn<() => string | null>(() => null),
  deepLinkSchemeAvailable: vi.fn(() => true),
  isLinuxNativeTitleBar: vi.fn(() => false),
  screenBackgroundColor: vi.fn(() => '#141414'),
  embeddedServerOrigin: vi.fn<() => string | null>(() => 'http://127.0.0.1:54321'),
  serverRequestTarget: vi.fn<() => { baseUrl: string; authorization?: string } | null>(() => ({
    baseUrl: 'http://127.0.0.1:54321',
  })),
  installEmbeddedServerAuthInjection: vi.fn(),
  installExternalLinkGuard: vi.fn(),
  installEditableContextMenu: vi.fn(),
  attachWindowDiagnostics: vi.fn(),
  openExternal: vi.fn(async () => undefined),
  windowsWindowOptions: vi.fn(() => ({})),
}));

vi.mock('@moonshot-ai/kap-server', () => ({
  serverTokenPath: (homeDir: string) => `${homeDir}/server.token`,
  loadOrCreateServerToken: async () => 'mock-token',
}));

vi.mock('electron', async () => {
  const { EventEmitter: NodeEventEmitter } = await import('node:events');

  class FakeBaseWindow {
    static getFocusedWindow(): unknown {
      return null;
    }
    isDestroyed(): boolean {
      return false;
    }
  }

  class FakeBrowserWindow extends NodeEventEmitter {
    static fromWebContents(): unknown {
      return null;
    }
    options: Record<string, unknown>;
    webContents: FakeWebContents;
    destroyed = false;
    minimized = false;
    title: string;
    restore = vi.fn(() => {
      this.minimized = false;
    });
    show = vi.fn();
    focus = vi.fn();
    setTitle = vi.fn((nextTitle: string) => {
      this.title = nextTitle;
    });
    loadURL: Mock<(url: string) => Promise<void>>;
    close = vi.fn(() => {
      if (this.destroyed) return;
      this.destroyed = true;
      this.webContents.emit('destroyed');
      this.emit('closed');
    });
    destroy = vi.fn(() => {
      this.close();
    });

    constructor(options: Record<string, unknown>) {
      super();
      this.options = options;
      this.title = typeof options['title'] === 'string' ? options['title'] : '';
      const id = ++mocks.nextContentsId;
      let devToolsOpen = false;
      let loadedUrl = '';
      const contents = Object.assign(new NodeEventEmitter(), {
        id,
        session: { id: `ses-${id}` },
        mainFrame: { frameToken: `frame-${id}` },
        isDestroyed: () => this.destroyed,
        getURL: () => loadedUrl,
        openDevTools: vi.fn(() => {
          devToolsOpen = true;
        }),
        closeDevTools: vi.fn(() => {
          devToolsOpen = false;
        }),
        isDevToolsOpened: () => devToolsOpen,
        loadURL: vi.fn(async (url: string) => {
          loadedUrl = url;
        }),
      }) as FakeWebContents;
      this.webContents = contents;
      this.loadURL = contents.loadURL;
      mocks.createdWindows.push(this);
    }

    isDestroyed(): boolean {
      return this.destroyed;
    }

    isMinimized(): boolean {
      return this.minimized;
    }
  }

  return {
    app: {
      isPackaged: false,
      resourcesPath: '/resources',
      on: vi.fn((event: string, cb: () => void) => {
        const list = mocks.appListeners.get(event) ?? [];
        list.push(cb);
        mocks.appListeners.set(event, list);
      }),
    },
    BaseWindow: FakeBaseWindow,
    BrowserWindow: FakeBrowserWindow,
    shell: {
      openExternal: mocks.openExternal,
    },
  };
});

vi.mock('../../../src/main/app/e2e-mode', () => ({
  e2eWindowMode: mocks.e2eWindowMode,
}));

vi.mock('../../../src/main/app/deep-link', () => ({
  deepLinkSchemeAvailable: mocks.deepLinkSchemeAvailable,
}));

vi.mock('../../../src/main/app/ui-state', () => ({
  isLinuxNativeTitleBar: mocks.isLinuxNativeTitleBar,
}));

vi.mock('../../../src/main/app/screens', () => ({
  screenBackgroundColor: mocks.screenBackgroundColor,
}));

vi.mock('../../../src/main/diagnostics/log', () => ({
  log: { error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}));

vi.mock('../../../src/main/server/connect', () => ({
  embeddedServerOrigin: mocks.embeddedServerOrigin,
}));

vi.mock('../../../src/main/server/region', () => ({
  serverRequestTarget: mocks.serverRequestTarget,
}));

vi.mock('../../../src/main/server/server-auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/main/server/server-auth')>();
  return {
    ...actual,
    installEmbeddedServerAuthInjection: mocks.installEmbeddedServerAuthInjection,
  };
});

vi.mock('../../../src/main/shell/external-links', () => ({
  installExternalLinkGuard: mocks.installExternalLinkGuard,
}));

vi.mock('../../../src/main/shell/context-menu', () => ({
  installEditableContextMenu: mocks.installEditableContextMenu,
}));

vi.mock('../../../src/main/window/window-diagnostics', () => ({
  attachWindowDiagnostics: mocks.attachWindowDiagnostics,
}));

vi.mock('../../../src/main/window/main-window', () => ({
  isAppRendererUrl: (url: string) =>
    url.startsWith('app://') || url.startsWith('http://') || url.startsWith('https://'),
  windowsWindowOptions: mocks.windowsWindowOptions,
}));

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  mocks.createdWindows.length = 0;
  mocks.appListeners.clear();
  mocks.e2eWindowMode.mockReturnValue(null);
  mocks.embeddedServerOrigin.mockReturnValue('http://127.0.0.1:54321');
});

describe('plugin-debug-window', () => {
  it('creates an isolated BrowserWindow per pluginId, registers app webContents, opens right DevTools, and preserves getMainWindow()', async () => {
    const registry = await import('../../../src/main/window/window-registry');
    const serverAuth = await import('../../../src/main/server/server-auth');
    const sender = await import('../../../src/main/ipc/sender');
    const debugWindow = await import('../../../src/main/window/plugin-debug-window');

    const mainContents = {
      id: 1,
      isDestroyed: () => false,
      getURL: () =>
        'app://renderer/index.html?kimi_desktop=1&platform=darwin&kimi_origin=http%3A%2F%2F127.0.0.1%3A54321&kimi_embedded=1&kimi_vibrancy=1',
    };
    const fakeMain = {
      isDestroyed: () => false,
      webContents: mainContents,
    };
    registry.setMainWindow(fakeMain as never);

    const res = debugWindow.openPluginDebugWindow({
      pluginId: 'sample-board',
      pluginName: 'Sample Board',
    });

    expect(res).toEqual({ opened: true, reused: false });
    expect(registry.getMainWindow()).toBe(fakeMain);
    expect(mocks.createdWindows).toHaveLength(1);

    const win = mocks.createdWindows[0]!;
    expect(win.options).toMatchObject({
      width: 1320,
      height: 840,
      minWidth: 720,
      minHeight: 480,
      title: '[Plugin Debug] Sample Board',
      backgroundColor: '#141414',
      webPreferences: expect.objectContaining({
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
      }),
    });
    expect((win.options['webPreferences'] as { preload: string }).preload).toMatch(/preload\.cjs$/);

    expect(mocks.installEmbeddedServerAuthInjection).toHaveBeenCalledWith(win.webContents.session);
    expect(serverAuth.isRegisteredAppWebContents(win.webContents as never)).toBe(true);
    expect(sender.isAppRendererSender(win.webContents as never)).toBe(true);
    expect(sender.isMainRendererSender(win.webContents as never)).toBe(false);
    expect(mocks.installExternalLinkGuard).toHaveBeenCalledOnce();
    expect(mocks.installEditableContextMenu).toHaveBeenCalledWith(win.webContents);
    expect(mocks.attachWindowDiagnostics).toHaveBeenCalledWith(win.webContents);
    expect(win.webContents.openDevTools).toHaveBeenCalledWith({ mode: 'right' });

    expect(win.loadURL).toHaveBeenCalledOnce();
    const loadedUrl = new URL(win.loadURL.mock.calls[0]![0]);
    expect(loadedUrl.protocol).toBe('app:');
    expect(loadedUrl.host).toBe('renderer');
    expect(loadedUrl.pathname).toBe('/index.html');
    expect(loadedUrl.searchParams.get('pluginDebug')).toBe('sample-board');
    expect(loadedUrl.searchParams.get('kimi_vibrancy')).toBe('0');
    expect(loadedUrl.searchParams.get('kimi_onboarded')).toBe('1');

    const preventDefault = vi.fn();
    win.webContents.emit('page-title-updated', { preventDefault });
    expect(preventDefault).toHaveBeenCalledOnce();

    win.close();
    expect(serverAuth.isRegisteredAppWebContents(win.webContents as never)).toBe(false);
    expect(sender.isAppRendererSender(win.webContents as never)).toBe(false);
    expect(registry.getMainWindow()).toBe(fakeMain);
  });

  it('reuses and focuses an existing debug window for the same pluginId while opening separate windows for other plugins', async () => {
    const debugWindow = await import('../../../src/main/window/plugin-debug-window');

    const first = debugWindow.openPluginDebugWindow({ pluginId: 'plugin-alpha' });
    expect(first).toEqual({ opened: true, reused: false });
    expect(mocks.createdWindows).toHaveLength(1);

    const alphaWin = mocks.createdWindows[0]!;
    alphaWin.minimized = true;

    const reused = debugWindow.openPluginDebugWindow({
      pluginId: 'plugin-alpha',
      pluginName: 'Alpha Updated',
    });
    expect(reused).toEqual({ opened: true, reused: true });
    expect(mocks.createdWindows).toHaveLength(1);
    expect(alphaWin.restore).toHaveBeenCalledOnce();
    expect(alphaWin.show).toHaveBeenCalledOnce();
    expect(alphaWin.focus).toHaveBeenCalledOnce();
    expect(alphaWin.setTitle).toHaveBeenCalledWith('[Plugin Debug] Alpha Updated');

    const second = debugWindow.openPluginDebugWindow({ pluginId: 'plugin-beta' });
    expect(second).toEqual({ opened: true, reused: false });
    expect(mocks.createdWindows).toHaveLength(2);
    expect(mocks.createdWindows[1]!.title).toBe('[Plugin Debug] plugin-beta');

    alphaWin.close();
    const reopened = debugWindow.openPluginDebugWindow({ pluginId: 'plugin-alpha' });
    expect(reopened).toEqual({ opened: true, reused: false });
    expect(mocks.createdWindows).toHaveLength(3);
  });

  it('skips automatic DevTools when e2eWindowMode is active and closes all debug windows on quit or main window termination', async () => {
    mocks.e2eWindowMode.mockReturnValue('quiet');
    const registry = await import('../../../src/main/window/window-registry');
    const debugWindow = await import('../../../src/main/window/plugin-debug-window');

    debugWindow.openPluginDebugWindow({ pluginId: 'plugin-quiet' });
    expect(mocks.createdWindows).toHaveLength(1);
    const win = mocks.createdWindows[0]!;
    expect(win.webContents.openDevTools).not.toHaveBeenCalled();

    registry.setMainWindow(null);
    registry.notifyMainWindowGone();
    expect(win.isDestroyed()).toBe(true);
    expect(debugWindow.getPluginDebugWindow('plugin-quiet')).toBeNull();

    debugWindow.openPluginDebugWindow({ pluginId: 'plugin-quit' });
    expect(mocks.createdWindows).toHaveLength(2);
    const secondWin = mocks.createdWindows[1]!;

    const beforeQuitCallbacks = mocks.appListeners.get('before-quit') ?? [];
    expect(beforeQuitCallbacks.length).toBeGreaterThanOrEqual(2);
    for (const cb of beforeQuitCallbacks) cb();

    expect(secondWin.isDestroyed()).toBe(true);
    expect(debugWindow.getPluginDebugWindow('plugin-quit')).toBeNull();
  });
});

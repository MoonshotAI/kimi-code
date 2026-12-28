import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { LaunchActionPayload } from '../../../src/main/ipc/ipc-channels';
import type { DesktopServerHandle } from '../../../src/main/server/embedded-server';

const PAGE_LOAD_MS = 100;
const STALL_MS = 10_000;

interface ShownPage {
  readonly url: string;
  readonly received: unknown[];
}

const mocks = vi.hoisted(() => ({
  startDesktopServer: vi.fn(),
  windows: [] as unknown[],
  mounted: (_url: string): void => {},
}));

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events');
  const { IPC } = await import('../../../src/main/ipc/ipc-channels');
  class FakeWebContents extends EventEmitter {
    page: ShownPage = { url: '', received: [] };
    pages: ShownPage[] = [];
    session = {};
    mainFrame = { processId: 1, routingId: 1 };
    navigationHistory = { clear: () => {} };
    private pending: { url: string; timer: ReturnType<typeof setTimeout>; reject: (error: Error) => void } | null = null;
    send(channel: string, payload: unknown): void {
      if (channel === IPC.launchAction) this.page.received.push(payload);
    }
    loadURL(url: string): Promise<void> {
      const superseded = this.pending;
      if (superseded !== null) {
        clearTimeout(superseded.timer);
        this.pending = null;
        this.emit('did-fail-provisional-load', {}, -3, 'ERR_ABORTED', superseded.url, true);
        superseded.reject(new Error(`ERR_ABORTED (-3) loading '${superseded.url}'`));
      }
      return new Promise((resolve, reject) => {
        this.emit('did-start-navigation', { url, isMainFrame: true, isSameDocument: false });
        const timer = setTimeout(() => {
          this.pending = null;
          this.page = { url, received: [] };
          this.pages.push(this.page);
          this.emit('did-navigate', {}, url);
          mocks.mounted(url);
          this.emit('did-finish-load');
          this.emit('did-stop-loading');
          resolve();
        }, PAGE_LOAD_MS);
        this.pending = { url, timer, reject };
      });
    }
    getURL(): string {
      return this.page.url;
    }
    isLoadingMainFrame(): boolean {
      return this.pending !== null;
    }
    isDestroyed(): boolean {
      return false;
    }
    isCrashed(): boolean {
      return false;
    }
    isDevToolsOpened(): boolean {
      return false;
    }
    getZoomFactor(): number {
      return 1;
    }
    getZoomLevel(): number {
      return 0;
    }
    focus(): void {}
    openDevTools(): void {}
    closeDevTools(): void {}
    executeJavaScript(): Promise<unknown> {
      return Promise.resolve(1);
    }
  }
  class FakeWebContentsView {
    webContents = new FakeWebContents();
    setBackgroundColor(): void {}
    setBounds(): void {}
  }
  class FakeBaseWindow extends EventEmitter {
    contentView = Object.assign(new EventEmitter(), {
      children: [] as unknown[],
      addChildView: (view: unknown) => {
        this.contentView.children.push(view);
      },
      getBounds: () => ({ x: 0, y: 0, width: 1280, height: 832 }),
    });
    constructor() {
      super();
      mocks.windows.push(this);
    }
    show(): void {}
    focus(): void {}
    setVibrancy(): void {}
    setBackgroundColor(): void {}
    setWindowButtonPosition(): void {}
    setWindowButtonVisibility(): void {}
    setAppDetails(): void {}
    setMenuBarVisibility(): void {}
    setTitleBarOverlay(): void {}
    isDestroyed(): boolean {
      return false;
    }
    isVisible(): boolean {
      return true;
    }
    isMinimized(): boolean {
      return false;
    }
    isFocused(): boolean {
      return false;
    }
    isMaximized(): boolean {
      return false;
    }
    isFullScreen(): boolean {
      return false;
    }
    getBounds(): { width: number; height: number; x: number; y: number } {
      return { width: 1280, height: 860, x: 10, y: 10 };
    }
    getNormalBounds(): { width: number; height: number; x: number; y: number } {
      return this.getBounds();
    }
  }
  return {
    app: {
      isPackaged: false,
      getPath: () => '/tmp/kimi-launch-test',
      getAppPath: () => '/tmp/kimi-launch-test/app',
      getVersion: () => '1.0.1',
      on: () => {},
    },
    BaseWindow: FakeBaseWindow,
    BrowserWindow: { fromWebContents: () => null },
    WebContentsView: FakeWebContentsView,
    webContents: { getFocusedWebContents: () => null },
    dialog: { showSaveDialogSync: vi.fn(), showErrorBox: vi.fn() },
    nativeTheme: { shouldUseDarkColors: false, on: () => {}, removeListener: () => {} },
    nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
    screen: { getPrimaryDisplay: () => ({ workArea: { width: 1512, height: 944 } }) },
    shell: { openExternal: vi.fn() },
    net: { fetch: vi.fn(() => new Promise(() => {})) },
  };
});
vi.mock('node:fs/promises', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:fs/promises')>()),
  stat: () => Promise.resolve({ isFile: () => true }),
}));
vi.mock('../../../src/main/server/embedded-server', () => ({ startDesktopServer: mocks.startDesktopServer }));
vi.mock('../../../src/main/server/loopback-port', () => ({ reserveLoopbackPort: () => Promise.resolve(50123) }));
vi.mock('../../../src/main/server/server-auth', () => ({
  desktopServerSecret: () => 'secret',
  setEmbeddedServerOrigin: vi.fn(),
  setEmbeddedServerStarting: vi.fn(),
  installEmbeddedServerAuthInjection: vi.fn(),
  registerAppWebContents: vi.fn(),
}));
vi.mock('../../../src/main/server/region', () => ({ setServerRegionSource: vi.fn(), serverRequestTarget: vi.fn() }));
vi.mock('../../../src/main/server/remote-control-restore', () => ({ restoreRemoteControlOnStartup: () => Promise.resolve() }));
vi.mock('../../../src/main/server/session-continue', () => ({ continueSessionsAfterRestart: () => Promise.resolve() }));
vi.mock('../../../src/main/system/shell-env', () => ({ startShellEnvProbe: () => Promise.resolve() }));
vi.mock('../../../src/main/app/protocol', () => ({
  rendererUrl: (origin: string) => `app://renderer/index.html?kimi_origin=${origin}`,
  rendererDevBase: () => undefined,
}));
vi.mock('../../../src/main/app/ui-state', () => ({
  isOnboarded: () => true,
  isVibrancyEnabled: () => true,
  isLinuxNativeTitleBar: () => false,
}));
vi.mock('../../../src/main/app/launch-state', () => ({ markCleanExit: vi.fn() }));
vi.mock('../../../src/main/app/permissions', () => ({ installPermissionHandler: vi.fn() }));
vi.mock('../../../src/main/app/failure-dialog', () => ({ setFailureToastSender: vi.fn() }));
vi.mock('../../../src/main/diagnostics/log', () => ({
  log: { info: vi.fn(), error: vi.fn(), warn: vi.fn() },
  logStartup: vi.fn(),
  onStartupStep: () => () => {},
  diagnosticRoots: () => [],
  redactUrlForLog: (url: string) => url,
}));
vi.mock('../../../src/main/diagnostics/track', () => ({ trackDesktopEvent: vi.fn(), trySendDesktopEvent: vi.fn() }));
vi.mock('../../../src/main/window/window-diagnostics', () => ({ attachWindowDiagnostics: vi.fn() }));
vi.mock('../../../src/main/window/white-screen-watchdog', () => ({
  attachWhiteScreenWatchdog: vi.fn(),
  RENDERER_GONE_GRACE_MS: 5_000,
  STARTUP_STALL_MS: 10_000,
}));
vi.mock('../../../src/main/browser/downloads', () => ({ installDownloadHandler: vi.fn() }));
vi.mock('../../../src/main/shell/external-links', () => ({ installExternalLinkGuard: vi.fn() }));
vi.mock('../../../src/main/shell/terminal-menu-focus', () => ({ setTerminalMenuFocus: vi.fn(), getTerminalMenuFocus: () => false }));
vi.mock('../../../src/main/browser/browser-view', () => ({
  attachBrowserWindow: vi.fn(),
  isBrowserOccluded: () => false,
  isBrowserOcclusionCapturingFocus: () => false,
}));
vi.mock('../../../src/main/browser/browser-overlay', () => ({ attachBrowserOverlayWindow: vi.fn() }));
vi.mock('../../../src/main/browser/browser-toast', () => ({ attachBrowserToastWindow: vi.fn() }));

const FIRST: LaunchActionPayload = { action: 'open-workspace', root: '/first' };
const SECOND: LaunchActionPayload = { action: 'open-workspace', root: '/second' };

function serverHandle(): DesktopServerHandle {
  return {
    origin: 'http://127.0.0.1:50123',
    port: 50123,
    engineProcess: 'inline',
    onDidRestart: () => ({ dispose: () => {} }),
    onDidFail: () => ({ dispose: () => {} }),
    recoverHosts: vi.fn(),
    shutdownTelemetry: () => Promise.resolve(),
    killChildProcessesSync: vi.fn(),
    close: () => Promise.resolve(),
  };
}

function settlesAfter(ms: number, settle: (outcome: { resolve: (handle: DesktopServerHandle) => void; reject: (error: Error) => void }) => void): void {
  mocks.startDesktopServer.mockImplementationOnce(() => {
    let resolve!: (handle: DesktopServerHandle) => void;
    let reject!: (error: Error) => void;
    const started = new Promise<DesktopServerHandle>((onResolve, onReject) => {
      resolve = onResolve;
      reject = onReject;
    });
    setTimeout(() => settle({ resolve, reject }), ms);
    return started;
  });
}

function startsAfter(ms: number): void {
  settlesAfter(ms, ({ resolve }) => resolve(serverHandle()));
}

function failsAfter(ms: number): void {
  settlesAfter(ms, ({ reject }) => reject(new Error('the server folder is taken')));
}

async function launch() {
  const mainWindow = await import('../../../src/main/window/main-window');
  const { connect } = await import('../../../src/main/server/connect');
  const { getMainWindow } = await import('../../../src/main/window/window-registry');
  mocks.mounted = mainWindow.markRendererUiMounted;
  mainWindow.createWindow();
  mainWindow.sendLaunchAction(FIRST);
  const win = getMainWindow()!;
  const contents = win.webContents as unknown as { page: ShownPage; pages: ShownPage[] };
  return {
    openAnother: () => mainWindow.sendLaunchAction(SECOND),
    reconnect: () => void connect(win),
    retry: () => {
      mainWindow.showStartupScreen(win);
      void connect(win);
    },
    shown: () => contents.page,
    delivered: () => contents.pages.flatMap((page) => page.received),
  };
}

function expectDelivered(app: Awaited<ReturnType<typeof launch>>, actions: LaunchActionPayload[]): void {
  expect(app.shown().url).toMatch(/^app:/);
  expect(app.shown().received).toEqual(actions);
  expect(app.delivered()).toEqual(actions);
}

describe('folders opened while the app starts', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    mocks.startDesktopServer.mockReset();
    mocks.windows.length = 0;
    vi.stubEnv('KIMI_SERVER_URL', undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it('opens the folder once on a normal start, in the page loaded before the server was up', async () => {
    startsAfter(3_000);
    const app = await launch();
    await vi.advanceTimersByTimeAsync(PAGE_LOAD_MS);
    const early = app.shown();
    expect(early.url).toMatch(/^app:/);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(app.shown()).toBe(early);
    expectDelivered(app, [FIRST]);
  });

  it('opens the folder when the server comes up while the page is still loading', async () => {
    startsAfter(PAGE_LOAD_MS / 2);
    const app = await launch();
    await vi.advanceTimersByTimeAsync(20_000);
    expectDelivered(app, [FIRST]);
  });

  it.each([STALL_MS - 1, STALL_MS, STALL_MS + 1, STALL_MS + PAGE_LOAD_MS, STALL_MS + 2_000])(
    'opens the folder once when the server takes %i ms',
    async (ms) => {
      startsAfter(ms);
      const app = await launch();
      await vi.advanceTimersByTimeAsync(30_000);
      expectDelivered(app, [FIRST]);
    },
  );

  it('opens the folder once after a failed start and a retry', async () => {
    failsAfter(3_000);
    startsAfter(3_000);
    const app = await launch();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(app.shown().url).toMatch(/^data:/);
    app.retry();
    await vi.advanceTimersByTimeAsync(20_000);
    expectDelivered(app, [FIRST]);
  });

  it('opens the folder once when the retry is slow too', async () => {
    failsAfter(3_000);
    startsAfter(STALL_MS + 2_000);
    const app = await launch();
    await vi.advanceTimersByTimeAsync(5_000);
    app.retry();
    await vi.advanceTimersByTimeAsync(30_000);
    expectDelivered(app, [FIRST]);
  });

  it.each([1_000, STALL_MS + 1_000])('opens both folders, in order, when another one is opened %i ms into a slow start', async (ms) => {
    startsAfter(STALL_MS + 2_000);
    const app = await launch();
    await vi.advanceTimersByTimeAsync(ms);
    app.openAnother();
    await vi.advanceTimersByTimeAsync(30_000);
    expectDelivered(app, [FIRST, SECOND]);
  });

  it('opens a folder asked for on the failure page after the retry', async () => {
    failsAfter(3_000);
    startsAfter(3_000);
    const app = await launch();
    await vi.advanceTimersByTimeAsync(5_000);
    app.openAnother();
    app.retry();
    await vi.advanceTimersByTimeAsync(20_000);
    expectDelivered(app, [FIRST, SECOND]);
  });

  it('waits for the last reload when a reconnect is asked for during the start', async () => {
    startsAfter(3_000);
    const app = await launch();
    await vi.advanceTimersByTimeAsync(1_000);
    app.reconnect();
    await vi.advanceTimersByTimeAsync(20_000);
    expectDelivered(app, [FIRST]);
  });

  it('opens a folder at once when the app is already running', async () => {
    startsAfter(1_000);
    const app = await launch();
    await vi.advanceTimersByTimeAsync(5_000);
    app.openAnother();
    expectDelivered(app, [FIRST, SECOND]);
  });
});

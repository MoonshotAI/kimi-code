import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BrowserWindow } from 'electron';

const mocks = vi.hoisted(() => {
  const goneListeners: Array<() => void> = [];
  const closeInterceptors: Array<() => boolean> = [];
  const unresponsiveListeners: Array<() => void> = [];
  return {
    embeddedServerOrigin: vi.fn((): string | null => 'http://127.0.0.1:54321'),
    desktopServerSecret: vi.fn((): string => 'launch-secret'),
    showMessageBox: vi.fn(),
    trackDesktopEvent: vi.fn(),
    logWarn: vi.fn(),
    getLocale: vi.fn(() => 'zh-CN'),
    isRendererReady: vi.fn(() => false),
    isRendererUnresponsive: vi.fn(() => false),
    rendererUnresponsiveListeners: unresponsiveListeners,
    onRendererUnresponsive: vi.fn((listener: () => void) => {
      unresponsiveListeners.push(listener);
      return () => {
        const index = unresponsiveListeners.indexOf(listener);
        if (index >= 0) unresponsiveListeners.splice(index, 1);
      };
    }),
    isQuitConfirmSkipped: vi.fn(() => false),
    sendToRenderer: vi.fn(),
    showMainWindow: vi.fn(),
    setRemoteControlPreviousEnabled: vi.fn(),
    getRemoteControlRestoreState: vi.fn(() => ({ restoreEnabled: false, previousEnabled: false })),
    mainWindowGoneListeners: goneListeners,
    onMainWindowGone: vi.fn((listener: () => void) => {
      goneListeners.push(listener);
    }),
    mainWindowCloseInterceptors: closeInterceptors,
    addMainWindowCloseInterceptor: vi.fn((interceptor: () => boolean) => {
      closeInterceptors.push(interceptor);
    }),
  };
});

vi.mock('electron', () => ({
  app: {
    getLocale: mocks.getLocale,
  },
  dialog: {
    showMessageBox: mocks.showMessageBox,
  },
}));

vi.mock('../../../src/main/server/connect', () => ({
  embeddedServerOrigin: mocks.embeddedServerOrigin,
}));

vi.mock('../../../src/main/server/server-auth', () => ({
  desktopServerSecret: mocks.desktopServerSecret,
}));

vi.mock('../../../src/main/diagnostics/track', () => ({
  trackDesktopEvent: mocks.trackDesktopEvent,
  trySendDesktopEvent: vi.fn(),
}));

vi.mock('../../../src/main/diagnostics/log', () => ({
  log: { warn: mocks.logWarn, info: vi.fn(), error: vi.fn() },
}));

vi.mock('../../../src/main/app/ui-state', () => ({
  setRemoteControlPreviousEnabled: mocks.setRemoteControlPreviousEnabled,
  getRemoteControlRestoreState: mocks.getRemoteControlRestoreState,
}));

vi.mock('../../../src/main/window/window-registry', () => ({
  isQuitConfirmSkipped: mocks.isQuitConfirmSkipped,
  sendToRenderer: mocks.sendToRenderer,
  onMainWindowGone: mocks.onMainWindowGone,
  addMainWindowCloseInterceptor: mocks.addMainWindowCloseInterceptor,
}));
vi.mock('../../../src/main/window/main-window', () => ({
  isRendererReady: mocks.isRendererReady,
  isRendererUnresponsive: mocks.isRendererUnresponsive,
  onRendererUnresponsive: mocks.onRendererUnresponsive,
  showMainWindow: mocks.showMainWindow,
}));

import {
  busySessionsUrl,
  confirmUpdateRestart,
  hasBusySession,
  parseRemoteControlEnabled,
  parseTowerProjects,
  projectsUrl,
  quitConfirmStrings,
  remoteControlStatusUrl,
  resolveQuitConfirmResponse,
  setQuitConfirmLocale,
  shouldBlockQuit,
  shouldBlockRelaunch,
} from '../../../src/main/app/quit-confirm';
import { IPC } from '../../../src/main/ipc/ipc-channels';

const QUIT_DETAILS = { purpose: 'quit', sessionTitles: [] };

function fakeWindow(visible: boolean): BrowserWindow & { setAlwaysOnTop: ReturnType<typeof vi.fn> } {
  let alwaysOnTop = false;
  return {
    isDestroyed: () => false,
    isVisible: () => visible,
    isAlwaysOnTop: () => alwaysOnTop,
    setAlwaysOnTop: vi.fn((flag: boolean) => {
      alwaysOnTop = flag;
    }),
  } as unknown as BrowserWindow & { setAlwaysOnTop: ReturnType<typeof vi.fn> };
}

function envelope(items: unknown[]): unknown {
  return { code: 0, msg: '', data: { items, has_more: false }, request_id: 'r' };
}

function rcEnvelope(enabled: boolean): unknown {
  return { code: 0, msg: '', data: { enabled, state: enabled ? 'on' : 'off' }, request_id: 'r' };
}

function jsonResponse(payload: unknown): unknown {
  return { ok: true, json: () => Promise.resolve(payload) };
}

function stubQuitFetch(busyItems: unknown[], rcEnabled = false): void {
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string) =>
      url.includes('/api/v1/remote-control')
        ? Promise.resolve(jsonResponse(rcEnvelope(rcEnabled)))
        : Promise.resolve(jsonResponse(envelope(busyItems))),
    ),
  );
}

function projectsEnvelope(projects: unknown[]): unknown {
  return { code: 0, msg: '', data: { projects }, request_id: 'r' };
}

function stubDeferredSessionsFetch(): { resolvers: Array<(payload: unknown) => void> } {
  const resolvers: Array<(payload: unknown) => void> = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string) => {
      if (url.includes('/api/v1/remote-control')) {
        return Promise.resolve(jsonResponse(rcEnvelope(false)));
      }
      if (url.includes('/api/v1/projects')) {
        return Promise.resolve(jsonResponse(projectsEnvelope([])));
      }
      return new Promise((resolve) => {
        resolvers.push((payload: unknown) => resolve(jsonResponse(payload)));
      });
    }),
  );
  return { resolvers };
}

function stubTowerFetch(options: {
  busyItems?: unknown[];
  projects?: unknown[];
  sessionActivities?: Record<string, string>;
  rcEnabled?: boolean;
}): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn((url: string) => {
    if (url.includes('/api/v1/remote-control')) {
      return Promise.resolve(jsonResponse(rcEnvelope(options.rcEnabled ?? false)));
    }
    if (url.includes('/api/v1/projects')) {
      return Promise.resolve(jsonResponse(projectsEnvelope(options.projects ?? [])));
    }
    const sessionMatch = /\/api\/v1\/sessions\/([^/?]+)$/.exec(url.split('?')[0] ?? url);
    if (sessionMatch !== null) {
      const id = decodeURIComponent(sessionMatch[1]!);
      return Promise.resolve(
        jsonResponse({ code: 0, msg: '', data: { id, activity: options.sessionActivities?.[id] ?? 'idle' }, request_id: 'r' }),
      );
    }
    return Promise.resolve(jsonResponse(envelope(options.busyItems ?? [])));
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.embeddedServerOrigin.mockReturnValue('http://127.0.0.1:54321');
  mocks.desktopServerSecret.mockReturnValue('launch-secret');
  mocks.getLocale.mockReturnValue('zh-CN');
  mocks.isRendererReady.mockReturnValue(false);
  mocks.isRendererUnresponsive.mockReturnValue(false);
  mocks.rendererUnresponsiveListeners.length = 0;
  mocks.isQuitConfirmSkipped.mockReturnValue(false);
  mocks.getRemoteControlRestoreState.mockReturnValue({ restoreEnabled: false, previousEnabled: false });
  setQuitConfirmLocale('en');
});

describe('hasBusySession', () => {
  it('returns true when the page has at least one session', () => {
    expect(hasBusySession(envelope([{ id: 's1', busy: true }]))).toBe(true);
  });

  it('returns false for an empty page', () => {
    expect(hasBusySession(envelope([]))).toBe(false);
  });

  it('returns false for malformed payloads', () => {
    expect(hasBusySession(null)).toBe(false);
    expect(hasBusySession(undefined)).toBe(false);
    expect(hasBusySession('busy')).toBe(false);
    expect(hasBusySession({ data: null })).toBe(false);
    expect(hasBusySession({ data: { items: 'nope' } })).toBe(false);
  });
});

describe('parseRemoteControlEnabled', () => {
  it('returns true only when the status payload says enabled', () => {
    expect(parseRemoteControlEnabled(rcEnvelope(true))).toBe(true);
    expect(parseRemoteControlEnabled(rcEnvelope(false))).toBe(false);
    expect(parseRemoteControlEnabled(null)).toBeUndefined();
    expect(parseRemoteControlEnabled({ data: null })).toBeUndefined();
    expect(parseRemoteControlEnabled({ data: { enabled: 'yes' } })).toBeUndefined();
  });

  it('returns true while this process is still starting the tunnel', () => {
    expect(parseRemoteControlEnabled({ code: 0, data: { enabled: false, state: 'starting' } })).toBe(true);
    expect(parseRemoteControlEnabled({ code: 0, data: { enabled: false, state: 'stopping' } })).toBe(false);
    expect(parseRemoteControlEnabled({ code: 0, data: { enabled: false, state: 'off' } })).toBe(false);
  });
});

describe('busySessionsUrl', () => {
  it('queries the first page of busy sessions', () => {
    expect(busySessionsUrl('http://127.0.0.1:1')).toBe(
      'http://127.0.0.1:1/api/v1/sessions?busy=true&page_size=1&archived=all',
    );
  });

  it('queries the remote control status endpoint', () => {
    expect(remoteControlStatusUrl('http://127.0.0.1:1')).toBe(
      'http://127.0.0.1:1/api/v1/remote-control',
    );
  });

  it('queries active Tower projects and parses their thread counts', () => {
    expect(projectsUrl('http://127.0.0.1:1')).toBe('http://127.0.0.1:1/api/v1/projects?archived=false');
    expect(
      parseTowerProjects(
        projectsEnvelope([
          { id: 'p1', name: 'Alpha', coordinator_session_id: 'c1', thread_counts: { working: 2 } },
          { id: 'p2', name: '', coordinator_session_id: 42, thread_counts: { working: -1 } },
          { id: 'p3', name: 'Archived', archived_at: '2026-01-01T00:00:00.000Z' },
          { name: 'Missing id' },
          null,
        ]),
      ),
    ).toEqual([
      { name: 'Alpha', coordinatorSessionId: 'c1', workingThreads: 2 },
      { name: 'p2', coordinatorSessionId: undefined, workingThreads: 0 },
    ]);
    expect(parseTowerProjects(null)).toEqual([]);
    expect(parseTowerProjects({ data: { projects: 'nope' } })).toEqual([]);
    expect(parseTowerProjects(envelope([]))).toEqual([]);
  });
});

describe('quitConfirmStrings', () => {
  it('provides zh and en copy with cancel and quit buttons', () => {
    expect(quitConfirmStrings('zh')).toMatchObject({ cancel: '取消', quit: '退出' });
    expect(quitConfirmStrings('zh').title).toContain('Kimi Code');
    expect(quitConfirmStrings('en')).toMatchObject({ cancel: 'Cancel', quit: 'Quit' });
    expect(quitConfirmStrings('en').title).toContain('Kimi Code');
    expect(quitConfirmStrings('zh').detailRemoteControl).not.toContain('重启后需手动开启');
    expect(quitConfirmStrings('en').detailRemoteControl).not.toContain('turn it on again');
  });
});

describe('shouldBlockQuit', () => {
  it('does not block when no embedded server is running', async () => {
    mocks.embeddedServerOrigin.mockReturnValue(null);
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    expect(await shouldBlockQuit(fakeWindow(true))).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(mocks.showMessageBox).not.toHaveBeenCalled();
  });

  it('does not block when the busy query fails', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('connection refused')));
    expect(await shouldBlockQuit(fakeWindow(true))).toBe(false);
    expect(mocks.logWarn).toHaveBeenCalledTimes(3);
    expect(mocks.showMessageBox).not.toHaveBeenCalled();
  });

  it('does not block when the server responds with an error status', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
    expect(await shouldBlockQuit(fakeWindow(true))).toBe(false);
    expect(mocks.showMessageBox).not.toHaveBeenCalled();
  });

  it('does not block when no session is busy', async () => {
    stubQuitFetch([]);
    expect(await shouldBlockQuit(fakeWindow(true))).toBe(false);
    expect(mocks.showMessageBox).not.toHaveBeenCalled();
  });

  it('sends the per-launch secret and busy filter on the query', async () => {
    const fetchMock = vi.fn((url: string) =>
      url.includes('/api/v1/remote-control')
        ? Promise.resolve(jsonResponse(rcEnvelope(false)))
        : Promise.resolve(jsonResponse(envelope([]))),
    );
    vi.stubGlobal('fetch', fetchMock);
    await shouldBlockQuit(fakeWindow(true));
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, { headers: Record<string, string> }];
    expect(url).toBe('http://127.0.0.1:54321/api/v1/sessions?busy=true&page_size=1&archived=all');
    expect(init.headers['Authorization']).toBe('Bearer launch-secret');
    expect(fetchMock.mock.calls[1]![0]).toBe('http://127.0.0.1:54321/api/v1/remote-control');
  });

  it('persists the actual Remote Control state during the quit check', async () => {
    stubQuitFetch([], false);
    await shouldBlockQuit(fakeWindow(true));
    expect(mocks.setRemoteControlPreviousEnabled).toHaveBeenLastCalledWith(false);

    stubQuitFetch([], true);
    await shouldBlockQuit(fakeWindow(true));
    expect(mocks.setRemoteControlPreviousEnabled).toHaveBeenLastCalledWith(true);
  });

  it('preserves the saved state when the Remote Control response is invalid', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) =>
        url.includes('/api/v1/remote-control')
          ? Promise.resolve(jsonResponse({ code: 500, msg: 'unavailable', data: null }))
          : Promise.resolve(jsonResponse(envelope([]))),
      ),
    );

    await shouldBlockQuit(fakeWindow(true));

    expect(mocks.setRemoteControlPreviousEnabled).not.toHaveBeenCalled();
  });

  it('blocks the quit when a busy session exists and the user cancels', async () => {
    stubQuitFetch([{ id: 's1', busy: true }]);
    mocks.showMessageBox.mockResolvedValue({ response: 0 });
    expect(await shouldBlockQuit(fakeWindow(true))).toBe(true);
    expect(mocks.trackDesktopEvent).toHaveBeenCalledWith('quit_confirmation', { action: 'shown' });
    expect(mocks.trackDesktopEvent).toHaveBeenCalledWith('quit_confirmation', { action: 'cancel' });
  });

  it('lets the quit through when a busy session exists and the user confirms', async () => {
    stubQuitFetch([{ id: 's1', busy: true }]);
    mocks.showMessageBox.mockResolvedValue({ response: 1 });
    expect(await shouldBlockQuit(fakeWindow(true))).toBe(false);
    expect(mocks.trackDesktopEvent).toHaveBeenCalledWith('quit_confirmation', { action: 'quit' });
  });

  it('asks a plain quit from the busy probe alone and offers no continue option', async () => {
    stubQuitFetch([{ id: 's1', title: 'Fix login bug', activity: 'turn' }]);
    mocks.showMessageBox.mockResolvedValue({ response: 1, checkboxChecked: true });

    expect(await shouldBlockQuit(fakeWindow(true))).toBe(false);

    const options = mocks.showMessageBox.mock.calls[0]![1] as Record<string, unknown>;
    expect(options['detail']).toBe('Sessions are still in progress on this machine and will be interrupted if you quit.');
    expect(options['checkboxLabel']).toBeUndefined();
    expect(options['checkboxChecked']).toBe(false);
    expect(vi.mocked(fetch).mock.calls.map(([url]) => url)).toEqual([
      'http://127.0.0.1:54321/api/v1/sessions?busy=true&page_size=1&archived=all',
      'http://127.0.0.1:54321/api/v1/remote-control',
      'http://127.0.0.1:54321/api/v1/projects?archived=false',
    ]);
  });

  it('still resolves when telemetry tracking throws', async () => {
    stubQuitFetch([{ id: 's1', busy: true }]);
    mocks.showMessageBox.mockResolvedValue({ response: 0 });
    mocks.trackDesktopEvent.mockImplementation(() => {
      throw new Error('telemetry down');
    });
    await expect(shouldBlockQuit(fakeWindow(true))).resolves.toBe(true);
  });

  it('anchors the dialog to the main window while it is visible', async () => {
    stubQuitFetch([{ id: 's1' }]);
    mocks.showMessageBox.mockResolvedValue({ response: 0 });
    const win = fakeWindow(true);
    await shouldBlockQuit(win);
    expect(mocks.showMessageBox).toHaveBeenCalledWith(
      win,
      expect.objectContaining({ type: 'warning', defaultId: 0, cancelId: 0 }),
    );
  });

  it('shows a windowless dialog when the main window is hidden', async () => {
    stubQuitFetch([{ id: 's1' }]);
    mocks.showMessageBox.mockResolvedValue({ response: 0 });
    await shouldBlockQuit(fakeWindow(false));
    expect(mocks.showMessageBox).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'warning' }),
    );
  });

  it('prefers the app locale pushed from the renderer', async () => {
    setQuitConfirmLocale('en');
    stubQuitFetch([{ id: 's1' }]);
    mocks.showMessageBox.mockResolvedValue({ response: 0 });
    await shouldBlockQuit(null);
    const options = mocks.showMessageBox.mock.calls[0]![0] as { buttons: string[] };
    expect(options.buttons).toEqual(['Cancel', 'Quit']);
  });

  it('uses the zh copy for a zh system locale by default', async () => {
    setQuitConfirmLocale(null);
    stubQuitFetch([{ id: 's1' }]);
    mocks.showMessageBox.mockResolvedValue({ response: 0 });
    await shouldBlockQuit(null);
    const options = mocks.showMessageBox.mock.calls[0]![0] as { buttons: string[] };
    expect(options.buttons).toEqual(['取消', '退出']);
  });

  it('blocks the quit when remote control is on even without busy sessions', async () => {
    stubQuitFetch([], true);
    mocks.showMessageBox.mockResolvedValue({ response: 0 });
    expect(await shouldBlockQuit(fakeWindow(true))).toBe(true);
    const options = mocks.showMessageBox.mock.calls[0]![1] as { detail: string };
    expect(options.detail).toContain('Remote Control is running');
  });

  it('mentions both reasons when sessions are busy and remote control is on', async () => {
    stubQuitFetch([{ id: 's1', busy: true }], true);
    mocks.showMessageBox.mockResolvedValue({ response: 0 });
    expect(await shouldBlockQuit(fakeWindow(true))).toBe(true);
    const options = mocks.showMessageBox.mock.calls[0]![1] as { detail: string };
    expect(options.detail).toContain('Sessions are still in progress');
    expect(options.detail).toContain('Remote Control');
  });

  it('does not block when remote control is held by another process', async () => {
    stubQuitFetch([], false);
    expect(await shouldBlockQuit(fakeWindow(true))).toBe(false);
    expect(mocks.showMessageBox).not.toHaveBeenCalled();
  });

  it('still warns about Remote Control on quit even when restore is enabled', async () => {
    mocks.getRemoteControlRestoreState.mockReturnValue({ restoreEnabled: true, previousEnabled: true });
    stubQuitFetch([], true);
    mocks.showMessageBox.mockResolvedValue({ response: 0 });
    expect(await shouldBlockQuit(fakeWindow(true))).toBe(true);
    const { detail } = mocks.showMessageBox.mock.calls[0]![1] as { detail: string };
    expect(detail).toContain('Remote Control is running');
  });

  describe('in-app confirmation dialog', () => {
    function busyFetch(): void {
      stubQuitFetch([{ id: 's1', busy: true }]);
    }

    it('asks the renderer instead of the native dialog and quits on confirm', async () => {
      mocks.isRendererReady.mockReturnValue(true);
      busyFetch();
      const pending = shouldBlockQuit(fakeWindow(true));
      await vi.waitFor(() =>
        expect(mocks.sendToRenderer).toHaveBeenCalledWith(
          IPC.quitConfirm,
          expect.any(Number),
          ['busy'],
          QUIT_DETAILS,
        ),
      );
      expect(mocks.showMainWindow).toHaveBeenCalledOnce();
      expect(mocks.showMessageBox).not.toHaveBeenCalled();
      expect(mocks.trackDesktopEvent).toHaveBeenCalledWith('quit_confirmation', { action: 'shown' });
      resolveQuitConfirmResponse('quit');
      expect(await pending).toBe(false);
      expect(mocks.trackDesktopEvent).toHaveBeenCalledWith('quit_confirmation', { action: 'quit' });
    });

    it('passes the remote control reason to the in-app prompt', async () => {
      mocks.isRendererReady.mockReturnValue(true);
      stubQuitFetch([{ id: 's1', busy: true }], true);
      const pending = shouldBlockQuit(fakeWindow(true));
      await vi.waitFor(() =>
        expect(mocks.sendToRenderer).toHaveBeenCalledWith(
          IPC.quitConfirm,
          expect.any(Number),
          ['busy', 'remote-control'],
          QUIT_DETAILS,
        ),
      );
      resolveQuitConfirmResponse('cancel');
      expect(await pending).toBe(true);
    });

    it('blocks the quit when the renderer answers cancel', async () => {
      mocks.isRendererReady.mockReturnValue(true);
      busyFetch();
      const pending = shouldBlockQuit(fakeWindow(true));
      await vi.waitFor(() => expect(mocks.sendToRenderer).toHaveBeenCalledOnce());
      resolveQuitConfirmResponse('cancel');
      expect(await pending).toBe(true);
      expect(mocks.trackDesktopEvent).toHaveBeenCalledWith('quit_confirmation', { action: 'cancel' });
    });

    it('falls back to the native dialog when the renderer is not ready', async () => {
      mocks.isRendererReady.mockReturnValue(false);
      busyFetch();
      mocks.showMessageBox.mockResolvedValue({ response: 1 });
      expect(await shouldBlockQuit(fakeWindow(true))).toBe(false);
      expect(mocks.sendToRenderer).not.toHaveBeenCalled();
      expect(mocks.showMessageBox).toHaveBeenCalledOnce();
    });

    it('falls back to the native dialog when the window is destroyed', async () => {
      mocks.isRendererReady.mockReturnValue(true);
      busyFetch();
      mocks.showMessageBox.mockResolvedValue({ response: 0 });
      const win = { isDestroyed: () => true, isVisible: () => true } as unknown as BrowserWindow;
      expect(await shouldBlockQuit(win)).toBe(true);
      expect(mocks.sendToRenderer).not.toHaveBeenCalled();
    });

    it('falls back to the native dialog when there is no window', async () => {
      mocks.isRendererReady.mockReturnValue(true);
      busyFetch();
      mocks.showMessageBox.mockResolvedValue({ response: 0 });
      expect(await shouldBlockQuit(null)).toBe(true);
      expect(mocks.sendToRenderer).not.toHaveBeenCalled();
    });

    it('ignores a response when no prompt is pending', () => {
      expect(() => resolveQuitConfirmResponse('quit')).not.toThrow();
    });

    it('settles the pending prompt as cancel when the window goes away', async () => {
      mocks.isRendererReady.mockReturnValue(true);
      busyFetch();
      const pending = shouldBlockQuit(fakeWindow(true));
      await vi.waitFor(() => expect(mocks.sendToRenderer).toHaveBeenCalledOnce());
      for (const listener of mocks.mainWindowGoneListeners) listener();
      expect(await pending).toBe(true);
      expect(mocks.trackDesktopEvent).toHaveBeenCalledWith('quit_confirmation', { action: 'cancel' });
    });

    it('tells the still-alive renderer to dismiss the prompt when the window goes away', async () => {
      mocks.isRendererReady.mockReturnValue(true);
      busyFetch();
      const pending = shouldBlockQuit(fakeWindow(true));
      await vi.waitFor(() => expect(mocks.sendToRenderer).toHaveBeenCalledOnce());
      const requestId = mocks.sendToRenderer.mock.calls[0]![1] as number;
      for (const listener of mocks.mainWindowGoneListeners) listener();
      expect(await pending).toBe(true);
      expect(mocks.sendToRenderer).toHaveBeenCalledWith(IPC.quitConfirmCancel, requestId);
    });

    it('does not notify the renderer when the window goes away without a pending prompt', () => {
      for (const listener of mocks.mainWindowGoneListeners) listener();
      expect(mocks.sendToRenderer).not.toHaveBeenCalled();
    });

    it('swallows a titlebar close while pending and settles it as cancel', async () => {
      mocks.isRendererReady.mockReturnValue(true);
      busyFetch();
      const pending = shouldBlockQuit(fakeWindow(true));
      await vi.waitFor(() => expect(mocks.sendToRenderer).toHaveBeenCalledOnce());
      const requestId = mocks.sendToRenderer.mock.calls[0]![1] as number;
      expect(mocks.mainWindowCloseInterceptors).toHaveLength(1);
      const interceptor = mocks.mainWindowCloseInterceptors[0]!;
      expect(interceptor()).toBe(true);
      expect(await pending).toBe(true);
      expect(mocks.sendToRenderer).toHaveBeenCalledWith(IPC.quitConfirmCancel, requestId);
      expect(mocks.trackDesktopEvent).toHaveBeenCalledWith('quit_confirmation', { action: 'cancel' });
      expect(interceptor()).toBe(false);
    });

    it('lets the close through when no in-app prompt is pending', () => {
      expect(mocks.mainWindowCloseInterceptors).toHaveLength(1);
      expect(mocks.mainWindowCloseInterceptors[0]!()).toBe(false);
    });

    it('swallows a titlebar close that lands during the busy-session query', async () => {
      mocks.isRendererReady.mockReturnValue(true);
      const { resolvers } = stubDeferredSessionsFetch();
      const pending = shouldBlockQuit(fakeWindow(true));
      const interceptor = mocks.mainWindowCloseInterceptors[0]!;
      expect(interceptor()).toBe(true);
      expect(mocks.sendToRenderer).not.toHaveBeenCalled();
      resolvers[0]!(envelope([{ id: 's1', busy: true }]));
      await vi.waitFor(() =>
        expect(mocks.sendToRenderer).toHaveBeenCalledWith(
          IPC.quitConfirm,
          expect.any(Number),
          ['busy'],
          QUIT_DETAILS,
        ),
      );
      resolveQuitConfirmResponse('cancel');
      expect(await pending).toBe(true);
      expect(interceptor()).toBe(false);
    });

    it('lets the close through once the quit is explicitly confirmed', async () => {
      mocks.isRendererReady.mockReturnValue(true);
      busyFetch();
      const pending = shouldBlockQuit(fakeWindow(true));
      await vi.waitFor(() => expect(mocks.sendToRenderer).toHaveBeenCalledOnce());
      mocks.isQuitConfirmSkipped.mockReturnValue(true);
      const interceptor = mocks.mainWindowCloseInterceptors[0]!;
      expect(interceptor()).toBe(false);
      expect(await pending).toBe(true);
      expect(interceptor()).toBe(false);
    });

    it('lets a titlebar close through during a check that must not intercept window closes', async () => {
      const { resolvers } = stubDeferredSessionsFetch();
      const pending = shouldBlockQuit(fakeWindow(true), { interceptWindowClose: false });
      const interceptor = mocks.mainWindowCloseInterceptors[0]!;
      expect(interceptor()).toBe(false);
      resolvers[0]!(envelope([]));
      expect(await pending).toBe(false);
      expect(mocks.showMessageBox).not.toHaveBeenCalled();
      expect(interceptor()).toBe(false);
    });

    it('stops swallowing closes once the quit-initiated check settles while an exempt check is still running', async () => {
      const { resolvers } = stubDeferredSessionsFetch();
      const quitCheck = shouldBlockQuit(fakeWindow(true));
      const exemptCheck = shouldBlockQuit(fakeWindow(true), { interceptWindowClose: false });
      const interceptor = mocks.mainWindowCloseInterceptors[0]!;
      expect(interceptor()).toBe(true);
      resolvers[0]!(envelope([]));
      expect(await quitCheck).toBe(false);
      expect(interceptor()).toBe(false);
      resolvers[1]!(envelope([]));
      expect(await exemptCheck).toBe(false);
    });

    it('lets a confirmed quit through while another busy-session check is still running', async () => {
      mocks.isRendererReady.mockReturnValue(true);
      const { resolvers } = stubDeferredSessionsFetch();
      const importCheck = shouldBlockQuit(fakeWindow(true));
      const quitCheck = shouldBlockQuit(fakeWindow(true));
      resolvers[1]!(envelope([{ id: 's1', busy: true }]));
      await vi.waitFor(() =>
        expect(mocks.sendToRenderer).toHaveBeenCalledWith(
          IPC.quitConfirm,
          expect.any(Number),
          ['busy'],
          QUIT_DETAILS,
        ),
      );
      resolveQuitConfirmResponse('quit');
      expect(await quitCheck).toBe(false);
      mocks.isQuitConfirmSkipped.mockReturnValue(true);
      const interceptor = mocks.mainWindowCloseInterceptors[0]!;
      expect(interceptor()).toBe(false);
      resolvers[0]!(envelope([{ id: 's1', busy: true }]));
      await vi.waitFor(() => expect(mocks.sendToRenderer).toHaveBeenCalledTimes(2));
      resolveQuitConfirmResponse('cancel');
      expect(await importCheck).toBe(true);
    });

    it('serializes overlapping prompts so responses cannot cross requests', async () => {
      mocks.isRendererReady.mockReturnValue(true);
      busyFetch();
      const first = shouldBlockQuit(fakeWindow(true));
      const second = shouldBlockQuit(fakeWindow(true));
      await vi.waitFor(() => expect(mocks.sendToRenderer).toHaveBeenCalledOnce());
      resolveQuitConfirmResponse('quit');
      expect(await first).toBe(false);
      await vi.waitFor(() => expect(mocks.sendToRenderer).toHaveBeenCalledTimes(2));
      resolveQuitConfirmResponse('cancel');
      expect(await second).toBe(true);
    });

    it('waits for a delayed renderer response without falling back to native', async () => {
      vi.useFakeTimers();
      try {
        mocks.isRendererReady.mockReturnValue(true);
        busyFetch();
        const pending = shouldBlockQuit(fakeWindow(true));
        await vi.advanceTimersByTimeAsync(60_000);
        expect(mocks.sendToRenderer).toHaveBeenCalledOnce();
        expect(mocks.showMessageBox).not.toHaveBeenCalled();

        const requestId = mocks.sendToRenderer.mock.calls[0]![1] as number;
        resolveQuitConfirmResponse('quit', requestId);
        await expect(pending).resolves.toBe(false);
        expect(mocks.showMessageBox).not.toHaveBeenCalled();
        expect(mocks.sendToRenderer).not.toHaveBeenCalledWith(IPC.quitConfirmCancel, expect.any(Number));
        expect(mocks.trackDesktopEvent).toHaveBeenCalledWith('quit_confirmation', { action: 'quit' });
      } finally {
        vi.useRealTimers();
      }
    });

    it('falls back to the native dialog when the renderer reports unavailable', async () => {
      mocks.isRendererReady.mockReturnValue(true);
      busyFetch();
      mocks.showMessageBox.mockResolvedValue({ response: 1 });
      const pending = shouldBlockQuit(fakeWindow(true));
      await vi.waitFor(() => expect(mocks.sendToRenderer).toHaveBeenCalledOnce());
      const requestId = mocks.sendToRenderer.mock.calls[0]![1] as number;
      resolveQuitConfirmResponse('unavailable', requestId);
      expect(await pending).toBe(false);
      expect(mocks.showMessageBox).toHaveBeenCalledOnce();
      expect(mocks.sendToRenderer).toHaveBeenCalledWith(IPC.quitConfirmCancel, requestId);
    });

    it('skips the renderer prompt and shows a windowless dialog when the renderer is already unresponsive', async () => {
      mocks.isRendererReady.mockReturnValue(true);
      mocks.isRendererUnresponsive.mockReturnValue(true);
      busyFetch();
      mocks.showMessageBox.mockResolvedValue({ response: 1 });
      expect(await shouldBlockQuit(fakeWindow(true))).toBe(false);
      expect(mocks.sendToRenderer).not.toHaveBeenCalled();
      expect(mocks.showMessageBox).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ type: 'warning' }),
      );
    });

    it('falls back to the native dialog when the renderer becomes unresponsive while the prompt is pending', async () => {
      mocks.isRendererReady.mockReturnValue(true);
      busyFetch();
      mocks.showMessageBox.mockResolvedValue({ response: 1 });
      const pending = shouldBlockQuit(fakeWindow(true));
      await vi.waitFor(() => expect(mocks.sendToRenderer).toHaveBeenCalledOnce());
      const requestId = mocks.sendToRenderer.mock.calls[0]![1] as number;
      mocks.isRendererUnresponsive.mockReturnValue(true);
      for (const listener of mocks.rendererUnresponsiveListeners) listener();
      expect(await pending).toBe(false);
      expect(mocks.sendToRenderer).toHaveBeenCalledWith(IPC.quitConfirmCancel, requestId);
      expect(mocks.showMessageBox).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ type: 'warning' }),
      );
    });

    it('keeps the native fallback dialog in front of a responsive window and restores always-on-top', async () => {
      mocks.isRendererReady.mockReturnValue(false);
      busyFetch();
      const win = fakeWindow(true);
      mocks.showMessageBox.mockImplementation(async () => {
        expect(win.setAlwaysOnTop).toHaveBeenLastCalledWith(true);
        return { response: 1, checkboxChecked: false };
      });
      expect(await shouldBlockQuit(win)).toBe(false);
      expect(mocks.showMainWindow).toHaveBeenCalledOnce();
      expect(win.setAlwaysOnTop.mock.calls).toEqual([[true], [false]]);
    });

    it('ignores a response carrying a stale request id', async () => {
      mocks.isRendererReady.mockReturnValue(true);
      busyFetch();
      const pending = shouldBlockQuit(fakeWindow(true));
      await vi.waitFor(() => expect(mocks.sendToRenderer).toHaveBeenCalledOnce());
      const requestId = mocks.sendToRenderer.mock.calls[0]![1] as number;
      resolveQuitConfirmResponse('quit', requestId + 999);
      resolveQuitConfirmResponse('cancel', requestId);
      expect(await pending).toBe(true);
    });
  });
});

describe('confirmUpdateRestart', () => {
  const running = (id: string, title: string): unknown => ({ id, title, activity: 'turn' });

  it('restarts without a prompt when nothing is running', async () => {
    stubQuitFetch([]);
    expect(await confirmUpdateRestart(fakeWindow(true))).toEqual({ proceed: true, continueSessionIds: [] });
    expect(mocks.showMessageBox).not.toHaveBeenCalled();
  });

  it('restarts without a prompt when no embedded server is running', async () => {
    mocks.embeddedServerOrigin.mockReturnValue(null);
    expect(await confirmUpdateRestart(fakeWindow(true))).toEqual({ proceed: true, continueSessionIds: [] });
    expect(mocks.showMessageBox).not.toHaveBeenCalled();
  });

  it('lists the running sessions and offers to continue them, checked by default', async () => {
    stubQuitFetch([running('s1', 'Fix login bug'), { id: 's2', title: '', last_prompt: 'Write\n  tests', activity: 'turn' }]);
    mocks.showMessageBox.mockResolvedValue({ response: 1, checkboxChecked: true });

    expect(await confirmUpdateRestart(fakeWindow(true))).toEqual({ proceed: true, continueSessionIds: ['s1', 's2'] });

    const options = mocks.showMessageBox.mock.calls[0]![1] as Record<string, unknown>;
    expect(options).toMatchObject({
      message: 'Restart and update Kimi Code?',
      detail: 'These sessions are still in progress and will be interrupted by the restart:\n• Fix login bug\n• Write tests',
      buttons: ['Cancel', 'Restart & Update'],
      checkboxLabel: 'Continue these sessions after restart',
      checkboxChecked: true,
      defaultId: 0,
      cancelId: 0,
    });
  });

  it('restarts without continuing when the user clears the option', async () => {
    stubQuitFetch([running('s1', 'Fix login bug')]);
    mocks.showMessageBox.mockResolvedValue({ response: 1, checkboxChecked: false });
    expect(await confirmUpdateRestart(fakeWindow(true))).toEqual({ proceed: true, continueSessionIds: [] });
  });

  it('keeps the app running when the user cancels', async () => {
    stubQuitFetch([running('s1', 'Fix login bug')]);
    mocks.showMessageBox.mockResolvedValue({ response: 0, checkboxChecked: true });
    expect(await confirmUpdateRestart(fakeWindow(true))).toEqual({ proceed: false, continueSessionIds: [] });
    expect(mocks.trackDesktopEvent).toHaveBeenCalledWith('quit_confirmation', { action: 'cancel' });
  });

  it('shows the first three titles and counts the rest', async () => {
    stubQuitFetch(['a', 'b', 'c', 'd', 'e'].map((id) => running(id, `Task ${id}`)));
    mocks.showMessageBox.mockResolvedValue({ response: 0 });
    await confirmUpdateRestart(null);
    const { detail } = mocks.showMessageBox.mock.calls[0]![0] as { detail: string };
    expect(detail.split('\n').slice(1)).toEqual(['• Task a', '• Task b', '• Task c', 'and 2 more']);
  });

  it('uses the zh copy for the update prompt', async () => {
    setQuitConfirmLocale('zh');
    stubQuitFetch(['a', 'b', 'c', 'd'].map((id) => running(id, `任务 ${id}`)));
    mocks.showMessageBox.mockResolvedValue({ response: 0 });
    await confirmUpdateRestart(null);
    const options = mocks.showMessageBox.mock.calls[0]![0] as Record<string, unknown>;
    expect(options).toMatchObject({
      message: '重启并更新 Kimi Code？',
      buttons: ['取消', '重启并更新'],
      checkboxLabel: '重启后继续这些会话',
    });
    expect(options['detail']).toContain('以及其他 1 个会话');
  });

  it('lists and offers to continue sessions with only background work', async () => {
    stubQuitFetch([{ id: 's1', title: 'Indexing', activity: 'background' }]);
    mocks.showMessageBox.mockResolvedValue({ response: 1, checkboxChecked: true });

    expect(await confirmUpdateRestart(fakeWindow(true))).toEqual({ proceed: true, continueSessionIds: ['s1'] });

    const options = mocks.showMessageBox.mock.calls[0]![1] as Record<string, unknown>;
    expect(options).toMatchObject({
      detail: 'These sessions are still in progress and will be interrupted by the restart:\n• Indexing',
      checkboxLabel: 'Continue these sessions after restart',
      checkboxChecked: true,
    });
  });

  it('lists and continues both running turns and background work', async () => {
    stubQuitFetch([running('s1', 'Fix login bug'), { id: 's2', title: 'Indexing', activity: 'background' }]);
    mocks.showMessageBox.mockResolvedValue({ response: 1, checkboxChecked: true });

    expect(await confirmUpdateRestart(fakeWindow(true))).toEqual({ proceed: true, continueSessionIds: ['s1', 's2'] });

    const { detail } = mocks.showMessageBox.mock.calls[0]![1] as { detail: string };
    expect(detail).toBe('These sessions are still in progress and will be interrupted by the restart:\n• Fix login bug\n• Indexing');
  });

  it('warns about Remote Control in the restart wording when restore is disabled', async () => {
    stubQuitFetch([running('s1', 'Fix login bug')], true);
    mocks.showMessageBox.mockResolvedValue({ response: 0 });
    await confirmUpdateRestart(fakeWindow(true));
    const { detail } = mocks.showMessageBox.mock.calls[0]![1] as { detail: string };
    expect(detail.endsWith('\n\nRemote Control is running and will be interrupted by the restart')).toBe(true);
    expect(mocks.setRemoteControlPreviousEnabled).toHaveBeenLastCalledWith(true);
  });

  it('still prompts for Remote Control alone when restore is disabled', async () => {
    stubQuitFetch([], true);
    mocks.showMessageBox.mockResolvedValue({ response: 0 });
    expect(await confirmUpdateRestart(fakeWindow(true))).toEqual({ proceed: false, continueSessionIds: [] });
    const { detail } = mocks.showMessageBox.mock.calls[0]![1] as { detail: string };
    expect(detail).toContain('Remote Control is running');
  });

  it('restarts without a prompt when Remote Control will be restored and nothing is busy', async () => {
    mocks.getRemoteControlRestoreState.mockReturnValue({ restoreEnabled: true, previousEnabled: true });
    stubQuitFetch([], true);
    expect(await confirmUpdateRestart(fakeWindow(true))).toEqual({ proceed: true, continueSessionIds: [] });
    expect(mocks.showMessageBox).not.toHaveBeenCalled();
    expect(mocks.sendToRenderer).not.toHaveBeenCalled();
    expect(mocks.setRemoteControlPreviousEnabled).toHaveBeenLastCalledWith(true);
  });

  it('omits the Remote Control line in native and in-app prompts when restore is enabled', async () => {
    mocks.getRemoteControlRestoreState.mockReturnValue({ restoreEnabled: true, previousEnabled: true });
    stubQuitFetch([running('s1', 'Fix login bug')], true);
    mocks.showMessageBox.mockResolvedValue({ response: 1, checkboxChecked: true });
    expect(await confirmUpdateRestart(fakeWindow(true))).toEqual({ proceed: true, continueSessionIds: ['s1'] });
    const { detail } = mocks.showMessageBox.mock.calls[0]![1] as { detail: string };
    expect(detail).not.toContain('Remote Control');

    mocks.isRendererReady.mockReturnValue(true);
    const pending = confirmUpdateRestart(fakeWindow(true));
    await vi.waitFor(() =>
      expect(mocks.sendToRenderer).toHaveBeenCalledWith(IPC.quitConfirm, expect.any(Number), ['busy'], {
        purpose: 'update',
        sessionTitles: ['Fix login bug'],
      }),
    );
    const requestId = mocks.sendToRenderer.mock.calls[0]![1] as number;
    resolveQuitConfirmResponse('quit', requestId, true);
    expect(await pending).toEqual({ proceed: true, continueSessionIds: ['s1'] });
    expect(mocks.setRemoteControlPreviousEnabled).toHaveBeenLastCalledWith(true);
  });

  it('keeps the generic warning without the option when the session list fails', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) => {
        if (url.includes('/api/v1/remote-control')) return Promise.resolve(jsonResponse(rcEnvelope(false)));
        if (url.includes('page_size=100')) return Promise.resolve({ ok: false, status: 500 });
        return Promise.resolve(jsonResponse(envelope([running('s1', 'Fix login bug')])));
      }),
    );
    mocks.showMessageBox.mockResolvedValue({ response: 1, checkboxChecked: true });

    expect(await confirmUpdateRestart(fakeWindow(true))).toEqual({ proceed: true, continueSessionIds: [] });

    const options = mocks.showMessageBox.mock.calls[0]![1] as Record<string, unknown>;
    expect(options['detail']).toBe('Sessions are still in progress on this machine and will be interrupted by the restart.');
    expect(options['checkboxLabel']).toBeUndefined();
    expect(mocks.logWarn).toHaveBeenCalledWith(expect.stringContaining('HTTP 500'));
  });

  it('restarts without a prompt when every busy query fails', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) =>
        url.includes('/api/v1/remote-control')
          ? Promise.resolve(jsonResponse(rcEnvelope(false)))
          : Promise.resolve({ ok: false, status: 500 }),
      ),
    );
    expect(await confirmUpdateRestart(fakeWindow(true))).toEqual({ proceed: true, continueSessionIds: [] });
    expect(mocks.showMessageBox).not.toHaveBeenCalled();
  });

  describe('in-app confirmation dialog', () => {
    it('sends the running session titles and continues exactly the sessions it showed', async () => {
      mocks.isRendererReady.mockReturnValue(true);
      stubQuitFetch([running('s1', 'Fix login bug'), { id: 's2', title: 'Indexing', activity: 'background' }]);
      const pending = confirmUpdateRestart(fakeWindow(true));
      await vi.waitFor(() =>
        expect(mocks.sendToRenderer).toHaveBeenCalledWith(IPC.quitConfirm, expect.any(Number), ['busy'], {
          purpose: 'update',
          sessionTitles: ['Fix login bug', 'Indexing'],
        }),
      );
      const requestId = mocks.sendToRenderer.mock.calls[0]![1] as number;
      resolveQuitConfirmResponse('quit', requestId, true);
      expect(await pending).toEqual({ proceed: true, continueSessionIds: ['s1', 's2'] });
      expect(fetch).toHaveBeenCalledTimes(4);
    });

    it('ignores a continue answer when no session was offered', async () => {
      mocks.isRendererReady.mockReturnValue(true);
      vi.stubGlobal(
        'fetch',
        vi.fn((url: string) => {
          if (url.includes('/api/v1/remote-control')) return Promise.resolve(jsonResponse(rcEnvelope(false)));
          if (url.includes('page_size=100')) return Promise.resolve({ ok: false, status: 500 });
          return Promise.resolve(jsonResponse(envelope([running('s1', 'Fix login bug')])));
        }),
      );
      const pending = confirmUpdateRestart(fakeWindow(true));
      await vi.waitFor(() => expect(mocks.sendToRenderer).toHaveBeenCalledOnce());
      const requestId = mocks.sendToRenderer.mock.calls[0]![1] as number;
      resolveQuitConfirmResponse('quit', requestId, true);
      expect(await pending).toEqual({ proceed: true, continueSessionIds: [] });
    });

    it('carries the checkbox answer through the native fallback', async () => {
      mocks.isRendererReady.mockReturnValue(true);
      stubQuitFetch([running('s1', 'Fix login bug')]);
      mocks.showMessageBox.mockResolvedValue({ response: 1, checkboxChecked: true });
      const pending = confirmUpdateRestart(fakeWindow(true));
      await vi.waitFor(() => expect(mocks.sendToRenderer).toHaveBeenCalledOnce());
      const requestId = mocks.sendToRenderer.mock.calls[0]![1] as number;
      resolveQuitConfirmResponse('unavailable', requestId);
      expect(await pending).toEqual({ proceed: true, continueSessionIds: ['s1'] });
      expect(mocks.showMessageBox).toHaveBeenCalledOnce();
    });
  });
});

describe('shouldBlockRelaunch', () => {
  const running = (id: string, title: string): unknown => ({ id, title, activity: 'turn' });

  it('sends restart purpose with running session titles in-app and blocks only on cancel', async () => {
    mocks.isRendererReady.mockReturnValue(true);
    stubQuitFetch([running('s1', 'Fix login bug')]);
    const pending = shouldBlockRelaunch(fakeWindow(true));
    await vi.waitFor(() =>
      expect(mocks.sendToRenderer).toHaveBeenCalledWith(IPC.quitConfirm, expect.any(Number), ['busy'], {
        purpose: 'restart',
        sessionTitles: ['Fix login bug'],
      }),
    );
    const requestId = mocks.sendToRenderer.mock.calls[0]![1] as number;
    resolveQuitConfirmResponse('cancel', requestId);
    expect(await pending).toBe(true);
    expect(mocks.showMessageBox).not.toHaveBeenCalled();

    const confirmed = shouldBlockRelaunch(fakeWindow(true));
    await vi.waitFor(() => expect(mocks.sendToRenderer).toHaveBeenCalledTimes(2));
    const secondId = mocks.sendToRenderer.mock.calls[1]![1] as number;
    resolveQuitConfirmResponse('quit', secondId, true);
    expect(await confirmed).toBe(false);
  });

  it('uses restart title and buttons without a continue checkbox in the native fallback', async () => {
    setQuitConfirmLocale('zh');
    stubQuitFetch([running('s1', '获取并初始化 fullscreen PR')]);
    mocks.showMessageBox.mockResolvedValue({ response: 0, checkboxChecked: false });
    expect(await shouldBlockRelaunch(fakeWindow(true))).toBe(true);
    const options = mocks.showMessageBox.mock.calls[0]![1] as Record<string, unknown>;
    expect(options).toMatchObject({
      message: '重启 Kimi Code？',
      detail: '以下会话正在进行，重启会中断它们：\n• 获取并初始化 fullscreen PR',
      buttons: ['取消', '重启'],
    });
    expect(options['checkboxLabel']).toBeUndefined();
  });

  it('does not block relaunch for Remote Control when restore is enabled', async () => {
    mocks.getRemoteControlRestoreState.mockReturnValue({ restoreEnabled: true, previousEnabled: true });
    stubQuitFetch([], true);
    expect(await shouldBlockRelaunch(fakeWindow(true))).toBe(false);
    expect(mocks.showMessageBox).not.toHaveBeenCalled();
    expect(mocks.sendToRenderer).not.toHaveBeenCalled();
    expect(mocks.setRemoteControlPreviousEnabled).toHaveBeenLastCalledWith(true);
  });
});

describe('Tower projects in quit and restart prompts', () => {
  it('warns about projects with working threads even when their main chat is idle', async () => {
    setQuitConfirmLocale('zh');
    stubTowerFetch({
      projects: [
        {
          id: 'p1',
          name: '修复登录 Tower',
          coordinator_session_id: 'coord-1',
          thread_counts: { working: 1, idle: 2, done: 0, stopped: 0 },
        },
        {
          id: 'p2',
          name: '重构后端 Tower',
          coordinator_session_id: 'coord-2',
          thread_counts: { working: 2, idle: 0, done: 1, stopped: 0 },
        },
      ],
      sessionActivities: { 'coord-1': 'idle', 'coord-2': 'idle' },
    });
    mocks.showMessageBox.mockResolvedValue({ response: 0 });

    expect(await shouldBlockQuit(fakeWindow(true))).toBe(true);
    expect(mocks.showMessageBox.mock.calls[0]![1]).toMatchObject({
      detail: '还有会话在进行，退出会中断它们。',
    });

    mocks.showMessageBox.mockResolvedValue({ response: 0 });
    expect(await shouldBlockRelaunch(fakeWindow(true))).toBe(true);
    expect(mocks.showMessageBox.mock.calls[1]![1]).toMatchObject({
      detail:
        '以下会话正在进行，重启会中断它们：\n• 修复登录 Tower（1 个子会话进行中）\n• 重构后端 Tower（2 个子会话进行中）',
    });
  });

  it('includes working-thread projects in in-app restart titles and update warning without changing continue ids', async () => {
    mocks.isRendererReady.mockReturnValue(true);
    stubTowerFetch({
      projects: [
        {
          id: 'p1',
          name: 'Tower Alpha',
          coordinator_session_id: 'coord-1',
          thread_counts: { working: 2 },
        },
      ],
      sessionActivities: { 'coord-1': 'idle' },
    });

    const relaunch = shouldBlockRelaunch(fakeWindow(true));
    await vi.waitFor(() =>
      expect(mocks.sendToRenderer).toHaveBeenCalledWith(IPC.quitConfirm, expect.any(Number), ['busy'], {
        purpose: 'restart',
        sessionTitles: ['Tower Alpha (2 threads working)'],
      }),
    );
    resolveQuitConfirmResponse('cancel');
    expect(await relaunch).toBe(true);

    const update = confirmUpdateRestart(fakeWindow(true));
    await vi.waitFor(() =>
      expect(mocks.sendToRenderer).toHaveBeenCalledWith(IPC.quitConfirm, expect.any(Number), ['busy'], {
        purpose: 'update',
        sessionTitles: ['Tower Alpha (2 threads working)'],
      }),
    );
    const requestId = mocks.sendToRenderer.mock.calls.at(-1)![1] as number;
    resolveQuitConfirmResponse('quit', requestId, true);
    expect(await update).toEqual({ proceed: true, continueSessionIds: [] });
  });

  it('warns when the Tower main chat turn is running even with no working threads', async () => {
    stubTowerFetch({
      projects: [
        {
          id: 'p-main',
          name: 'Main Busy Project',
          coordinator_session_id: 'coord-main',
          thread_counts: { working: 0, idle: 3, done: 2, stopped: 0 },
        },
      ],
      sessionActivities: { 'coord-main': 'turn' },
    });
    mocks.showMessageBox.mockResolvedValue({ response: 0 });

    expect(await shouldBlockQuit(fakeWindow(true))).toBe(true);
    expect(await shouldBlockRelaunch(fakeWindow(true))).toBe(true);
    const { detail } = mocks.showMessageBox.mock.calls[1]![1] as { detail: string };
    expect(detail).toBe(
      'These sessions are still in progress and will be interrupted by the restart:\n• Main Busy Project (main chat running)',
    );

    mocks.isRendererReady.mockReturnValue(true);
    const inApp = shouldBlockQuit(fakeWindow(true));
    await vi.waitFor(() =>
      expect(mocks.sendToRenderer).toHaveBeenCalledWith(IPC.quitConfirm, expect.any(Number), ['busy'], {
        purpose: 'quit',
        sessionTitles: ['Main Busy Project (main chat running)'],
      }),
    );
    resolveQuitConfirmResponse('quit');
    expect(await inApp).toBe(false);
  });

  it('stays quiet when every Tower project and ordinary session is idle', async () => {
    stubTowerFetch({
      busyItems: [],
      projects: [
        {
          id: 'p-idle',
          name: 'Idle Tower',
          coordinator_session_id: 'coord-idle',
          thread_counts: { working: 0, idle: 2, done: 4, stopped: 1 },
        },
        {
          id: 'p-no-coord',
          name: 'No Coordinator Yet',
          thread_counts: { working: 0 },
        },
      ],
      sessionActivities: { 'coord-idle': 'idle' },
    });
    mocks.isRendererReady.mockReturnValue(true);

    expect(await shouldBlockQuit(fakeWindow(true))).toBe(false);
    expect(await shouldBlockRelaunch(fakeWindow(true))).toBe(false);
    expect(await confirmUpdateRestart(fakeWindow(true))).toEqual({ proceed: true, continueSessionIds: [] });
    expect(mocks.showMessageBox).not.toHaveBeenCalled();
    expect(mocks.sendToRenderer).not.toHaveBeenCalled();
  });

  it('keeps ordinary busy session behavior unchanged and omits idle Tower projects', async () => {
    stubTowerFetch({
      busyItems: [{ id: 's1', title: 'Fix login bug', activity: 'turn' }],
      projects: [
        {
          id: 'p-idle',
          name: 'Idle Tower',
          coordinator_session_id: 'coord-idle',
          thread_counts: { working: 0, idle: 1 },
        },
      ],
      sessionActivities: { 'coord-idle': 'idle' },
    });
    mocks.showMessageBox.mockResolvedValue({ response: 0, checkboxChecked: true });

    expect(await shouldBlockQuit(fakeWindow(true))).toBe(true);
    expect(mocks.showMessageBox.mock.calls[0]![1]).toMatchObject({
      detail: 'Sessions are still in progress on this machine and will be interrupted if you quit.',
    });

    expect(await confirmUpdateRestart(fakeWindow(true))).toEqual({
      proceed: false,
      continueSessionIds: [],
    });
    const updateOptions = mocks.showMessageBox.mock.calls[1]![1] as { detail: string };
    expect(updateOptions.detail).toContain('• Fix login bug');
    expect(updateOptions.detail).not.toContain('Idle Tower');

    mocks.isRendererReady.mockReturnValue(true);
    const inApp = shouldBlockRelaunch(fakeWindow(true));
    await vi.waitFor(() =>
      expect(mocks.sendToRenderer).toHaveBeenCalledWith(IPC.quitConfirm, expect.any(Number), ['busy'], {
        purpose: 'restart',
        sessionTitles: ['Fix login bug'],
      }),
    );
    resolveQuitConfirmResponse('quit');
    expect(await inApp).toBe(false);
  });

  it('still warns on Tower threads when the busy session list request fails or is empty', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) => {
        if (url.includes('/api/v1/remote-control')) return Promise.resolve(jsonResponse(rcEnvelope(false)));
        if (url.includes('/api/v1/projects')) {
          return Promise.resolve(
            jsonResponse(
              projectsEnvelope([
                { id: 'p1', name: 'Surviving Tower', coordinator_session_id: 'c1', thread_counts: { working: 1 } },
              ]),
            ),
          );
        }
        if (url.includes('/api/v1/sessions/c1')) {
          return Promise.resolve(jsonResponse({ code: 0, data: { id: 'c1', activity: 'idle' } }));
        }
        return Promise.resolve({ ok: false, status: 500 });
      }),
    );
    mocks.showMessageBox.mockResolvedValue({ response: 1 });

    expect(await shouldBlockRelaunch(fakeWindow(true))).toBe(false);
    expect(mocks.showMessageBox.mock.calls[0]![1]).toMatchObject({
      detail: 'These sessions are still in progress and will be interrupted by the restart:\n• Surviving Tower (1 thread working)',
    });
  });
});

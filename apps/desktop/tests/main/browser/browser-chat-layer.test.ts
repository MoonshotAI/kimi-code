import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  class FakeWebContents {
    handlers = new Map<string, Array<(...args: unknown[]) => void>>();
    destroyed = false;
    focused = false;
    zoom = 1;
    send = vi.fn();
    focus = vi.fn(() => { this.focused = true; });
    close = vi.fn(() => { this.destroyed = true; });
    loadURL = vi.fn(async () => undefined);
    setWindowOpenHandler = vi.fn();
    setZoomFactor = vi.fn((value: number) => { this.zoom = value; });
    enableDeviceEmulation = vi.fn();
    disableDeviceEmulation = vi.fn();
    getZoomFactor(): number { return this.zoom; }
    isFocused(): boolean { return this.focused; }
    isDestroyed(): boolean { return this.destroyed; }
    on(event: string, cb: (...args: unknown[]) => void): void {
      this.handlers.set(event, [...(this.handlers.get(event) ?? []), cb]);
    }
    once(event: string, cb: (...args: unknown[]) => void): void { this.on(event, cb); }
  }

  class FakeLayerWindow {
    static instances: FakeLayerWindow[] = [];
    options: unknown;
    webContents = new FakeWebContents();
    visible = false;
    focused = false;
    destroyed = false;
    ignoring: boolean | null = null;
    forward: boolean | undefined;
    bounds = { x: 0, y: 0, width: 1, height: 1 };
    constructor(options: unknown) {
      this.options = options;
      FakeLayerWindow.instances.push(this);
    }
    setBounds(value: { x: number; y: number; width: number; height: number }): void { this.bounds = value; }
    getBounds(): { x: number; y: number; width: number; height: number } { return this.bounds; }
    setIgnoreMouseEvents = vi.fn((ignore: boolean, options?: { forward?: boolean }): void => {
      this.ignoring = ignore;
      this.forward = ignore ? options?.forward : undefined;
    });
    setShape = vi.fn();
    setAlwaysOnTop = vi.fn();
    moveTop = vi.fn();
    showInactive(): void { this.visible = true; }
    hide(): void { this.visible = false; }
    isFocused(): boolean { return this.focused; }
    isDestroyed(): boolean { return this.destroyed; }
    destroy(): void { this.destroyed = true; }
  }

  class FakeHost {
    webContents = new FakeWebContents();
    content = { x: 200, y: 100, width: 1200, height: 800 };
    destroyed = false;
    focus = vi.fn();
    handlers = new Map<string, Array<(...args: unknown[]) => void>>();
    getContentBounds(): { x: number; y: number; width: number; height: number } { return this.content; }
    isDestroyed(): boolean { return this.destroyed; }
    emit(event: string): void {
      for (const cb of this.handlers.get(event) ?? []) cb();
    }
    on(event: string, cb: (...args: unknown[]) => void): void {
      this.handlers.set(event, [...(this.handlers.get(event) ?? []), cb]);
    }
    once(event: string, cb: (...args: unknown[]) => void): void { this.on(event, cb); }
  }

  return {
    FakeLayerWindow,
    FakeHost,
    registerAppWebContents: vi.fn(),
    preventMainWindow: vi.fn(),
    installClickThroughMonitor: vi.fn(() => false),
    setClickThroughRegions: vi.fn(),
    removeClickThroughMonitor: vi.fn(),
  };
});

vi.mock('electron', () => ({
  app: { isPackaged: true },
  BrowserWindow: mocks.FakeLayerWindow,
}));
vi.mock('../../../src/main/diagnostics/log', () => ({ log: { error: vi.fn() } }));
vi.mock('../../../src/main/app/protocol', () => ({ rendererDevBase: () => undefined }));
vi.mock('../../../src/main/server/server-auth', () => ({ registerAppWebContents: mocks.registerAppWebContents }));
vi.mock('../../../src/main/screenshot/screenshot-native', () => ({
  preventMainWindow: mocks.preventMainWindow,
  installClickThroughMonitor: mocks.installClickThroughMonitor,
  setClickThroughRegions: mocks.setClickThroughRegions,
  removeClickThroughMonitor: mocks.removeClickThroughMonitor,
}));

import type { BrowserChatLayerUpdate } from '../../../src/shared/browser-chat-layer';
import type { MainWindow } from '../../../src/main/window/main-window';

const view: BrowserChatLayerUpdate['view'] = {
  mode: 'card',
  state: 'open',
  title: 'Session',
  sessionId: 'session-1',
  session: null,
  running: false,
  handles: [{ y: 'top' }],
  origin: { x: 0, y: 0 },
  viewport: { width: 400, height: 500 },
  size: { width: 400, height: 500 },
  content: { width: 400, align: 'right' },
  frame: { left: 0, top: 0, width: 400, height: 500 },
  parked: false,
};

function update(visible: boolean, bounds = { x: 100, y: 80, width: 400, height: 500 }): BrowserChatLayerUpdate {
  return { visible, bounds, view };
}

async function setup() {
  vi.resetModules();
  mocks.FakeLayerWindow.instances = [];
  const layer = await import('../../../src/main/browser/browser-chat-layer');
  const host = new mocks.FakeHost();
  layer.attachBrowserChatLayerWindow(host as unknown as MainWindow);
  return { layer, host };
}

const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;

describe('browser chat layer view', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(process, 'platform', { value: 'darwin' });
  });

  afterEach(() => {
    Object.defineProperty(process, 'platform', platform);
  });

  it('tells the host when a native browser menu covers the card, and keeps that while the card is handed back', async () => {
    const { layer, host } = await setup();
    const overlay = await import('../../../src/main/browser/browser-overlay-bounds');
    const covered = () => host.webContents.send.mock.calls.filter(([channel, payload]) => channel === 'kimi:browser-chat-layer-event' && (payload as { type: string }).type === 'covered').map(([, payload]) => (payload as { covered: boolean }).covered);
    layer.setBrowserChatLayer(update(true));
    layer.markBrowserChatLayerReady(mocks.FakeLayerWindow.instances[0]!.webContents as never);
    overlay.reportBrowserOverlayBounds({ x: 600, y: 0, width: 100, height: 50 });
    expect(covered()).toEqual([]);
    overlay.reportBrowserOverlayBounds({ x: 450, y: 100, width: 200, height: 100 });
    expect(covered()).toEqual([true]);
    layer.setBrowserChatLayer(update(false));
    expect(covered()).toEqual([true]);
    overlay.reportBrowserOverlayBounds(null);
    expect(covered()).toEqual([true, false]);
  });

  it('ignores a covered signal sent by the layer page itself', async () => {
    const { layer, host } = await setup();
    layer.setBrowserChatLayer(update(true));
    const created = mocks.FakeLayerWindow.instances[0]!;
    layer.markBrowserChatLayerReady(created.webContents as never);
    layer.forwardBrowserChatLayerEvent(created.webContents as never, { type: 'covered', covered: true });
    expect(host.webContents.send).not.toHaveBeenCalledWith('kimi:browser-chat-layer-event', { type: 'covered', covered: true });
  });

  it('creates no view until the host asks to show it', async () => {
    const { layer } = await setup();
    layer.setBrowserChatLayer(update(false));
    expect(mocks.FakeLayerWindow.instances).toHaveLength(0);
  });

  it('loads a transparent, sandboxed child window over the host and shows it without focus once the layer page is ready', async () => {
    const { layer, host } = await setup();
    layer.setBrowserChatLayer(update(true));
    const created = mocks.FakeLayerWindow.instances[0]!;
    expect(created.options).toMatchObject({
      parent: host,
      transparent: true,
      frame: false,
      show: false,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    expect(created.ignoring).toBe(true);
    expect(mocks.registerAppWebContents).toHaveBeenCalledWith(created.webContents);
    expect(created.webContents.loadURL).toHaveBeenCalledWith('app://renderer/browser-chat-layer.html');
    expect(created.visible).toBe(false);

    layer.markBrowserChatLayerReady(created.webContents as never);
    expect(created.visible).toBe(true);
    expect(created.bounds).toEqual({ x: 300, y: 180, width: 400, height: 500 });
    expect(created.webContents.send).toHaveBeenLastCalledWith('kimi:browser-chat-layer-view', view);
  });

  it('keeps the host as the main window so its title bar stays active while the layer takes keyboard focus', async () => {
    const { layer } = await setup();
    layer.setBrowserChatLayer(update(true));
    const created = mocks.FakeLayerWindow.instances[0]!;
    expect(mocks.preventMainWindow).toHaveBeenCalledWith(created);
    expect(created.options).not.toHaveProperty('type');
  });

  it('raises the child window to the floating level on macOS only, so a shown native page cannot cover it without making it topmost over other apps on Windows', async () => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    try {
      Object.defineProperty(process, 'platform', { value: 'darwin' });
      const mac = await setup();
      mac.layer.setBrowserChatLayer(update(true));
      expect(mocks.FakeLayerWindow.instances[0]!.setAlwaysOnTop).toHaveBeenCalledWith(true, 'floating');

      Object.defineProperty(process, 'platform', { value: 'win32' });
      const win = await setup();
      win.layer.setBrowserChatLayer(update(true));
      expect(mocks.FakeLayerWindow.instances[0]!.setAlwaysOnTop).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(process, 'platform', platform);
    }
  });

  it('moves the layer back above the host when the host takes focus, without stealing focus back', async () => {
    const { layer, host } = await setup();
    layer.setBrowserChatLayer(update(true));
    const created = mocks.FakeLayerWindow.instances[0]!;
    layer.markBrowserChatLayerReady(created.webContents as never);
    created.moveTop.mockClear();

    host.emit('focus');

    expect(created.moveTop).toHaveBeenCalledOnce();
    expect(created.webContents.focus).not.toHaveBeenCalled();
  });

  it('follows the host window when it moves', async () => {
    const { layer, host } = await setup();
    layer.setBrowserChatLayer(update(true));
    const created = mocks.FakeLayerWindow.instances[0]!;
    layer.markBrowserChatLayerReady(created.webContents as never);
    host.content = { ...host.content, x: 260, y: 140 };
    host.emit('move');
    expect(created.bounds).toEqual({ x: 360, y: 220, width: 400, height: 500 });
  });

  it('lets clicks through while forwarding mouse moves, capturing input only on a DOM hit or an open menu', async () => {
    const { layer, host } = await setup();
    layer.setBrowserChatLayer({ visible: true, bounds: { x: 100, y: 80, width: 800, height: 600 }, view: { ...view, frame: { left: 380, top: 20, width: 400, height: 500 } } });
    const created = mocks.FakeLayerWindow.instances[0]!;
    expect(created.ignoring).toBe(true);
    expect(created.forward).toBe(true);
    layer.markBrowserChatLayerReady(created.webContents as never);
    expect(created.ignoring).toBe(true);
    expect(created.forward).toBe(true);

    layer.forwardBrowserChatLayerEvent(created.webContents as never, { type: 'pointer-hit', hit: true });
    expect(created.ignoring).toBe(false);

    layer.forwardBrowserChatLayerEvent(created.webContents as never, { type: 'pointer-hit', hit: false });
    expect(created.ignoring).toBe(true);
    expect(created.forward).toBe(true);
    expect(host.webContents.send).not.toHaveBeenCalledWith('kimi:browser-chat-layer-event', expect.objectContaining({ type: 'pointer-hit' }));

    layer.forwardBrowserChatLayerEvent(created.webContents as never, { type: 'menu-open', open: true });
    expect(created.ignoring).toBe(false);
    layer.forwardBrowserChatLayerEvent(created.webContents as never, { type: 'pointer-hit', hit: false });
    expect(created.ignoring).toBe(false);
    expect(host.webContents.send).toHaveBeenCalledWith('kimi:browser-chat-layer-event', { type: 'menu-open', open: true });

    layer.forwardBrowserChatLayerEvent(created.webContents as never, { type: 'menu-open', open: false });
    expect(created.ignoring).toBe(true);
    expect(created.forward).toBe(true);

    layer.forwardBrowserChatLayerEvent(created.webContents as never, { type: 'pointer-hit', hit: true });
    layer.forwardBrowserChatLayerEvent(created.webContents as never, { type: 'menu-open', open: true });
    layer.forwardBrowserChatLayerEvent(created.webContents as never, { type: 'menu-open', open: false });
    expect(created.ignoring).toBe(false);
  });

  it('does not touch native input or window ordering on drag updates while the pointer is captured', async () => {
    const { layer } = await setup();
    layer.setBrowserChatLayer({ visible: true, bounds: { x: 100, y: 80, width: 800, height: 600 }, view: { ...view, frame: { left: 380, top: 20, width: 400, height: 500 } } });
    const created = mocks.FakeLayerWindow.instances[0]!;
    layer.markBrowserChatLayerReady(created.webContents as never);
    layer.forwardBrowserChatLayerEvent(created.webContents as never, { type: 'pointer-hit', hit: true });
    created.setIgnoreMouseEvents.mockClear();
    created.moveTop.mockClear();

    for (let step = 1; step <= 5; step += 1) {
      layer.setBrowserChatLayer({ visible: true, bounds: { x: 100, y: 80, width: 800, height: 600 }, view: { ...view, frame: { left: 380 - step * 20, top: 20, width: 400, height: 500 } } });
    }

    expect(created.setIgnoreMouseEvents).not.toHaveBeenCalled();
    expect(created.moveTop).not.toHaveBeenCalled();
  });

  it('drives hit-testing through the native AppKit monitor with exact card bounds so the shadow stays click-through', async () => {
    mocks.installClickThroughMonitor.mockReturnValue(true);
    const { layer, host } = await setup();
    layer.setBrowserChatLayer({ visible: true, bounds: { x: 100, y: 80, width: 800, height: 600 }, view: { ...view, frame: { left: 380, top: 20, width: 400, height: 500 } } });
    const created = mocks.FakeLayerWindow.instances[0]!;
    layer.markBrowserChatLayerReady(created.webContents as never);

    expect(mocks.installClickThroughMonitor).toHaveBeenCalledWith(created);
    expect(created.setIgnoreMouseEvents).not.toHaveBeenCalled();
    expect(mocks.setClickThroughRegions).toHaveBeenLastCalledWith(created, [{ x: 380, y: 20, width: 400, height: 500 }]);

    mocks.setClickThroughRegions.mockClear();
    layer.forwardBrowserChatLayerEvent(created.webContents as never, { type: 'pointer-hit', hit: true });
    expect(mocks.setClickThroughRegions).not.toHaveBeenCalled();

    layer.forwardBrowserChatLayerEvent(created.webContents as never, { type: 'menu-open', open: true });
    expect(mocks.setClickThroughRegions).toHaveBeenLastCalledWith(created, [{ x: 0, y: 0, width: 800, height: 600 }]);

    layer.forwardBrowserChatLayerEvent(created.webContents as never, { type: 'menu-open', open: false });
    expect(mocks.setClickThroughRegions).toHaveBeenLastCalledWith(created, [{ x: 380, y: 20, width: 400, height: 500 }]);

    layer.setBrowserChatLayer(update(false));
    expect(mocks.setClickThroughRegions).toHaveBeenLastCalledWith(created, []);

    host.emit('closed');
    expect(mocks.removeClickThroughMonitor).toHaveBeenCalledWith(created);
    mocks.installClickThroughMonitor.mockReturnValue(false);
  });

  it('shapes the input region around the card and its shadow on Linux without global cursor polling', async () => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    try {
      Object.defineProperty(process, 'platform', { value: 'linux' });
      const { layer } = await setup();
      layer.setBrowserChatLayer({ visible: true, bounds: { x: 100, y: 80, width: 800, height: 600 }, view: { ...view, frame: { left: 380, top: 20, width: 400, height: 500 } } });
      const created = mocks.FakeLayerWindow.instances[0]!;
      layer.markBrowserChatLayerReady(created.webContents as never);
      expect(created.ignoring).toBeNull();
      expect(created.setShape).toHaveBeenLastCalledWith([{ x: 340, y: 0, width: 460, height: 560 }]);

      layer.forwardBrowserChatLayerEvent(created.webContents as never, { type: 'menu-open', open: true });
      expect(created.setShape).toHaveBeenLastCalledWith([{ x: 0, y: 0, width: 800, height: 600 }]);

      layer.forwardBrowserChatLayerEvent(created.webContents as never, { type: 'menu-open', open: false });
      expect(created.setShape).toHaveBeenLastCalledWith([{ x: 340, y: 0, width: 460, height: 560 }]);
    } finally {
      Object.defineProperty(process, 'platform', platform);
    }
  });

  it('reloads the layer page when the page leaves it, hiding the stray page until it is ready again', async () => {
    const { layer } = await setup();
    layer.setBrowserChatLayer(update(true));
    const created = mocks.FakeLayerWindow.instances[0]!;
    layer.markBrowserChatLayerReady(created.webContents as never);
    const emit = (event: string, url: string) => {
      for (const cb of created.webContents.handlers.get(event) ?? []) cb({}, url);
    };
    emit('did-navigate-in-page', 'app://renderer/browser-chat-layer.html?kimi_origin=x');
    expect(created.webContents.loadURL).toHaveBeenCalledOnce();
    emit('did-navigate-in-page', 'app://renderer/sessions/session-1');
    expect(created.visible).toBe(false);
    expect(created.webContents.loadURL).toHaveBeenCalledTimes(2);
    expect(created.webContents.loadURL).toHaveBeenLastCalledWith('app://renderer/browser-chat-layer.html');
    emit('did-navigate', 'app://renderer/index.html');
    expect(created.webContents.loadURL).toHaveBeenCalledTimes(3);
    layer.markBrowserChatLayerReady(created.webContents as never);
    expect(created.visible).toBe(true);
  });

  it('sends host commands to the layer only once its page is ready', async () => {
    const { layer } = await setup();
    layer.setBrowserChatLayer(update(true));
    const created = mocks.FakeLayerWindow.instances[0]!;
    const command = { method: 'focusComposer' as const, args: [] };
    layer.sendBrowserChatLayerCommand(command);
    expect(created.webContents.send).not.toHaveBeenCalledWith('kimi:browser-chat-layer-command', command);
    layer.markBrowserChatLayerReady(created.webContents as never);
    layer.sendBrowserChatLayerCommand(command);
    expect(created.webContents.send).toHaveBeenLastCalledWith('kimi:browser-chat-layer-command', command);
  });

  it('carries the host launch query into the layer url', async () => {
    const { layer } = await setup();
    layer.setBrowserChatLayerLaunchUrl('app://renderer/index.html?kimi_origin=http%3A%2F%2F127.0.0.1%3A5000');
    layer.setBrowserChatLayer(update(true));
    const created = mocks.FakeLayerWindow.instances[0]!;
    expect(created.webContents.loadURL).toHaveBeenCalledWith('app://renderer/browser-chat-layer.html?kimi_origin=http%3A%2F%2F127.0.0.1%3A5000');
  });

  it('scales host CSS pixels by the host zoom and matches the layer zoom to it', async () => {
    const { layer, host } = await setup();
    host.webContents.zoom = 1.25;
    layer.setBrowserChatLayer(update(true, { x: 10, y: 20, width: 100, height: 50 }));
    const created = mocks.FakeLayerWindow.instances[0]!;
    layer.markBrowserChatLayerReady(created.webContents as never);
    expect(created.webContents.setZoomFactor).toHaveBeenCalledWith(1.25);
    expect(created.bounds).toEqual({ x: 212, y: 125, width: 126, height: 63 });
  });

  it('returns focus to the host when it hides while focused', async () => {
    const { layer, host } = await setup();
    layer.setBrowserChatLayer(update(true));
    const created = mocks.FakeLayerWindow.instances[0]!;
    layer.markBrowserChatLayerReady(created.webContents as never);
    created.focused = true;
    layer.setBrowserChatLayer(update(false));
    expect(created.visible).toBe(false);
    expect(created.ignoring).toBe(true);
    expect(host.focus).toHaveBeenCalledOnce();
    expect(host.webContents.focus).toHaveBeenCalledOnce();
  });

  it('keeps a parked layer on screen but lets every click through and hands focus back to the host', async () => {
    const { layer, host } = await setup();
    const bounds = { x: 100, y: 80, width: 800, height: 600 };
    layer.setBrowserChatLayer({ visible: true, bounds, view });
    const created = mocks.FakeLayerWindow.instances[0]!;
    layer.markBrowserChatLayerReady(created.webContents as never);
    layer.forwardBrowserChatLayerEvent(created.webContents as never, { type: 'menu-open', open: true });
    expect(created.ignoring).toBe(false);
    created.focused = true;

    layer.setBrowserChatLayer({ visible: true, bounds, view: { ...view, parked: true } });
    expect(created.visible).toBe(true);
    expect(created.ignoring).toBe(true);
    expect(created.forward).toBe(true);
    expect(host.focus).toHaveBeenCalledOnce();
    expect(host.webContents.focus).toHaveBeenCalledOnce();
    layer.forwardBrowserChatLayerEvent(created.webContents as never, { type: 'pointer-hit', hit: true });
    expect(created.ignoring).toBe(true);

    layer.setBrowserChatLayer({ visible: true, bounds, view });
    layer.forwardBrowserChatLayerEvent(created.webContents as never, { type: 'pointer-hit', hit: true });
    expect(created.ignoring).toBe(false);
  });

  it('forwards layer events to the host unchanged, and only from the layer page', async () => {
    const { layer, host } = await setup();
    host.webContents.zoom = 2;
    layer.setBrowserChatLayer(update(true));
    const created = mocks.FakeLayerWindow.instances[0]!;
    layer.forwardBrowserChatLayerEvent(host.webContents as never, { type: 'minimize' });
    expect(host.webContents.send).not.toHaveBeenCalled();
    layer.forwardBrowserChatLayerEvent(created.webContents as never, { type: 'pointer-move', x: 400, y: 300 });
    expect(host.webContents.send).toHaveBeenCalledWith('kimi:browser-chat-layer-event', { type: 'pointer-move', x: 400, y: 300 });
    expect(layer.isBrowserChatLayerSender(created.webContents as never)).toBe(true);
    expect(layer.isBrowserChatLayerSender(host.webContents as never)).toBe(false);
  });

  it('lays the layer page out at the host width while the view is narrower, so breakpoints match the host', async () => {
    const { layer, host } = await setup();
    host.webContents.zoom = 1.5;
    const wide = (width: number, height: number): BrowserChatLayerUpdate => ({
      visible: true,
      bounds: { x: 100, y: 80, width: 400, height },
      view: { ...view, viewport: { width, height } },
    });
    layer.setBrowserChatLayer(wide(1200, 500));
    const created = mocks.FakeLayerWindow.instances[0]!;
    layer.markBrowserChatLayerReady(created.webContents as never);
    expect(created.webContents.enableDeviceEmulation).toHaveBeenLastCalledWith(
      expect.objectContaining({ viewSize: { width: 1800, height: 750 }, scale: 1, screenPosition: 'desktop' }),
    );
    const calls = created.webContents.enableDeviceEmulation.mock.calls.length;
    layer.setBrowserChatLayer(wide(1200, 500));
    expect(created.webContents.enableDeviceEmulation).toHaveBeenCalledTimes(calls);
    layer.setBrowserChatLayer(wide(400, 500));
    expect(created.webContents.disableDeviceEmulation).toHaveBeenCalledOnce();
    layer.setBrowserChatLayer(wide(1200, 500));
    layer.markBrowserChatLayerReady(created.webContents as never);
    expect(created.webContents.enableDeviceEmulation).toHaveBeenCalledTimes(calls + 2);
  });

  it('lays the layer page out at the host width again when the page reports its layout went stale', async () => {
    const { layer, host } = await setup();
    layer.setBrowserChatLayer({ visible: true, bounds: { x: 100, y: 80, width: 400, height: 500 }, view: { ...view, viewport: { width: 1200, height: 500 } } });
    const created = mocks.FakeLayerWindow.instances[0]!;
    layer.markBrowserChatLayerReady(created.webContents as never);
    const calls = created.webContents.enableDeviceEmulation.mock.calls.length;

    layer.forwardBrowserChatLayerEvent(created.webContents as never, { type: 'layout-stale' });

    expect(created.webContents.enableDeviceEmulation).toHaveBeenCalledTimes(calls + 1);
    expect(created.webContents.enableDeviceEmulation).toHaveBeenLastCalledWith(expect.objectContaining({ viewSize: { width: 1200, height: 500 } }));
    expect(host.webContents.send).not.toHaveBeenCalledWith('kimi:browser-chat-layer-event', { type: 'layout-stale' });
  });
});

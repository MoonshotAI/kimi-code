import { beforeEach, describe, expect, it, vi } from 'vitest';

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

  class FakeView {
    webContents = new FakeWebContents();
    visible = true;
    bounds = { x: 0, y: 0, width: 0, height: 0 };
    background = '';
    setVisible(value: boolean): void { this.visible = value; }
    setBounds(value: { x: number; y: number; width: number; height: number }): void { this.bounds = value; }
    setBackgroundColor(value: string): void { this.background = value; }
    getVisible(): boolean { return this.visible; }
  }

  class FakeWebContentsView extends FakeView {
    static instances: FakeWebContentsView[] = [];
    options: unknown;
    constructor(options: unknown) {
      super();
      this.options = options;
      FakeWebContentsView.instances.push(this);
    }
  }

  class FakeContentView {
    children: FakeView[] = [];
    addChildView(view: FakeView, index?: number): void {
      this.children = this.children.filter((child) => child !== view);
      const at = index === undefined ? this.children.length : Math.min(index, this.children.length);
      this.children.splice(at, 0, view);
    }
    removeChildView(view: FakeView): void {
      this.children = this.children.filter((child) => child !== view);
    }
  }

  class FakeHost {
    hostView = new FakeView();
    webContents = new FakeWebContents();
    contentView = new FakeContentView();
    focused = true;
    destroyed = false;
    handlers = new Map<string, Array<(...args: unknown[]) => void>>();
    constructor() { this.contentView.addChildView(this.hostView); }
    isFocused(): boolean { return this.focused; }
    isDestroyed(): boolean { return this.destroyed; }
    on(event: string, cb: (...args: unknown[]) => void): void {
      this.handlers.set(event, [...(this.handlers.get(event) ?? []), cb]);
    }
    once(event: string, cb: (...args: unknown[]) => void): void { this.on(event, cb); }
  }

  return { FakeView, FakeWebContentsView, FakeHost, overlayViews: new Set<unknown>(), registerAppWebContents: vi.fn() };
});

vi.mock('electron', () => ({
  app: { isPackaged: true },
  WebContentsView: mocks.FakeWebContentsView,
}));
vi.mock('../../../src/main/diagnostics/log', () => ({ log: { error: vi.fn() } }));
vi.mock('../../../src/main/app/protocol', () => ({ rendererDevBase: () => undefined }));
vi.mock('../../../src/main/server/server-auth', () => ({ registerAppWebContents: mocks.registerAppWebContents }));
vi.mock('../../../src/main/browser/browser-overlay', () => ({
  isBrowserOverlayView: (view: unknown) => mocks.overlayViews.has(view),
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
};

function order(host: InstanceType<typeof mocks.FakeHost>, named: Record<string, unknown>): string[] {
  return host.contentView.children.map((child) => Object.entries(named).find(([, value]) => value === child)?.[0] ?? '?');
}

function update(visible: boolean, bounds = { x: 100, y: 80, width: 400, height: 500 }): BrowserChatLayerUpdate {
  return { visible, bounds, view };
}

async function setup() {
  vi.resetModules();
  mocks.FakeWebContentsView.instances = [];
  mocks.overlayViews.clear();
  const layer = await import('../../../src/main/browser/browser-chat-layer');
  const host = new mocks.FakeHost();
  layer.attachBrowserChatLayerWindow(host as unknown as MainWindow);
  return { layer, host };
}

describe('browser chat layer view', () => {
  beforeEach(() => vi.clearAllMocks());

  it('creates no view until the host asks to show it', async () => {
    const { layer } = await setup();
    layer.setBrowserChatLayer(update(false));
    expect(mocks.FakeWebContentsView.instances).toHaveLength(0);
  });

  it('loads a transparent sandboxed view and shows it only once the layer page is ready', async () => {
    const { layer, host } = await setup();
    layer.setBrowserChatLayer(update(true));
    const created = mocks.FakeWebContentsView.instances[0]!;
    expect(created.options).toMatchObject({ webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
    expect(created.background).toBe('#00000000');
    expect(mocks.registerAppWebContents).toHaveBeenCalledWith(created.webContents);
    expect(created.webContents.loadURL).toHaveBeenCalledWith('app://renderer/browser-chat-layer.html');
    expect(created.visible).toBe(false);

    layer.markBrowserChatLayerReady(created.webContents as never);
    expect(created.visible).toBe(true);
    expect(created.bounds).toEqual({ x: 100, y: 80, width: 400, height: 500 });
    expect(created.webContents.send).toHaveBeenLastCalledWith('kimi:browser-chat-layer-view', view);
    expect(host.contentView.children.at(-1)).toBe(created);
  });

  it('reloads the layer page when the page leaves it, hiding the stray page until it is ready again', async () => {
    const { layer } = await setup();
    layer.setBrowserChatLayer(update(true));
    const created = mocks.FakeWebContentsView.instances[0]!;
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
    const created = mocks.FakeWebContentsView.instances[0]!;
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
    const created = mocks.FakeWebContentsView.instances[0]!;
    expect(created.webContents.loadURL).toHaveBeenCalledWith('app://renderer/browser-chat-layer.html?kimi_origin=http%3A%2F%2F127.0.0.1%3A5000');
  });

  it('stacks above browser pages and below the browser menu overlay', async () => {
    const { layer, host } = await setup();
    const page = new mocks.FakeView();
    const overlay = new mocks.FakeView();
    mocks.overlayViews.add(overlay);
    host.contentView.addChildView(page);
    host.contentView.addChildView(overlay);
    layer.setBrowserChatLayer(update(true));
    const created = mocks.FakeWebContentsView.instances[0]!;
    layer.markBrowserChatLayerReady(created.webContents as never);
    expect(order(host, { host: host.hostView, page, created, overlay })).toEqual(['host', 'page', 'created', 'overlay']);

    const another = new mocks.FakeView();
    host.contentView.addChildView(another, 1);
    layer.setBrowserChatLayer(update(true, { x: 110, y: 80, width: 400, height: 500 }));
    expect(order(host, { host: host.hostView, another, page, created, overlay })).toEqual(['host', 'another', 'page', 'created', 'overlay']);
  });

  it('raises itself back above a view that was added on top of it', async () => {
    const { layer, host } = await setup();
    layer.setBrowserChatLayer(update(true));
    const created = mocks.FakeWebContentsView.instances[0]!;
    layer.markBrowserChatLayerReady(created.webContents as never);
    const page = new mocks.FakeView();
    host.contentView.addChildView(page);
    layer.setBrowserChatLayer(update(true, { x: 110, y: 80, width: 400, height: 500 }));
    expect(order(host, { host: host.hostView, page, created })).toEqual(['host', 'page', 'created']);
  });

  it('scales host CSS pixels by the host zoom and matches the layer zoom to it', async () => {
    const { layer, host } = await setup();
    host.webContents.zoom = 1.25;
    layer.setBrowserChatLayer(update(true, { x: 10, y: 20, width: 100, height: 50 }));
    const created = mocks.FakeWebContentsView.instances[0]!;
    layer.markBrowserChatLayerReady(created.webContents as never);
    expect(created.webContents.setZoomFactor).toHaveBeenCalledWith(1.25);
    expect(created.bounds).toEqual({ x: 12, y: 25, width: 126, height: 63 });
  });

  it('returns focus to the host when it hides while focused', async () => {
    const { layer, host } = await setup();
    layer.setBrowserChatLayer(update(true));
    const created = mocks.FakeWebContentsView.instances[0]!;
    layer.markBrowserChatLayerReady(created.webContents as never);
    created.webContents.focused = true;
    layer.setBrowserChatLayer(update(false));
    expect(created.visible).toBe(false);
    expect(host.webContents.focus).toHaveBeenCalledOnce();
  });

  it('forwards layer events to the host unchanged, and only from the layer page', async () => {
    const { layer, host } = await setup();
    host.webContents.zoom = 2;
    layer.setBrowserChatLayer(update(true));
    const created = mocks.FakeWebContentsView.instances[0]!;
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
    const created = mocks.FakeWebContentsView.instances[0]!;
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
});

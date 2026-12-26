import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  class FakeWebContents {
    handlers = new Map<string, Array<(...args: unknown[]) => void>>();
    destroyed = false;
    focused = false;
    zoomFactor = 1;
    navigationHistory = {
      canGoBack: () => false,
      canGoForward: () => false,
      getAllEntries: () => [],
      getActiveIndex: () => 0,
      clear: vi.fn(),
    };
    debugger = {
      isAttached: () => false,
      attach: vi.fn(),
      detach: vi.fn(),
      on: vi.fn(),
      sendCommand: vi.fn(async () => ({})),
    };
    session = {
      fetch: vi.fn(async () => new Response(null, { status: 404 })),
    };
    send = vi.fn();
    focus = vi.fn(() => {
      this.focused = true;
      mocks.focusedWebContents = this;
    });
    isFocused(): boolean {
      return this.focused;
    }
    isDestroyed(): boolean {
      return this.destroyed;
    }
    isLoading(): boolean {
      return false;
    }
    getURL(): string {
      return 'https://example.com/';
    }
    getTitle(): string {
      return 'Example';
    }
    getZoomFactor(): number {
      return this.zoomFactor;
    }
    setZoomFactor(factor: number): void {
      this.zoomFactor = factor;
    }
    setUserAgent = vi.fn();
    setAudioMuted = vi.fn();
    setWindowOpenHandler = vi.fn();
    beginFrameSubscription = vi.fn();
    endFrameSubscription = vi.fn();
    executeJavaScriptInIsolatedWorld = vi.fn(async () => null);
    loadURL = vi.fn(async (_url: string) => {
      this.emit('did-start-loading');
      this.emit('did-navigate');
      this.emit('did-stop-loading');
    });
    close = vi.fn(() => {
      this.destroyed = true;
      this.emit('destroyed');
    });
    on(event: string, listener: (...args: unknown[]) => void): void {
      this.handlers.set(event, [...(this.handlers.get(event) ?? []), listener]);
    }
    once(event: string, listener: (...args: unknown[]) => void): void {
      this.on(event, listener);
    }
    removeListener(event: string, listener: (...args: unknown[]) => void): void {
      this.handlers.set(
        event,
        (this.handlers.get(event) ?? []).filter((candidate) => candidate !== listener),
      );
    }
    emit(event: string, ...args: unknown[]): void {
      for (const listener of this.handlers.get(event) ?? []) listener(...args);
    }
  }

  class FakeWebContentsView {
    static instances: FakeWebContentsView[] = [];
    webContents = new FakeWebContents();
    visible = false;
    bounds = { x: 0, y: 0, width: 0, height: 0 };
    constructor() {
      FakeWebContentsView.instances.push(this);
    }
    setVisible(visible: boolean): void {
      this.visible = visible;
    }
    getVisible(): boolean {
      return this.visible;
    }
    setBackgroundColor = vi.fn();
    setBounds(bounds: { x: number; y: number; width: number; height: number }): void {
      this.bounds = bounds;
    }
    getBounds(): { x: number; y: number; width: number; height: number } {
      return this.bounds;
    }
  }

  class FakeBaseWindow {
    static instances: FakeBaseWindow[] = [];
    destroyed = false;
    visible = true;
    focused = true;
    width = 1280;
    height = 720;
    handlers = new Map<string, Array<(...args: unknown[]) => void>>();
    contentView = {
      children: [] as unknown[],
      getBounds: () => ({ x: 0, y: 0, width: this.width, height: this.height }),
      addChildView: vi.fn((view: unknown, at?: number) => {
        const children = this.contentView.children;
        const existing = children.indexOf(view);
        if (existing !== -1) children.splice(existing, 1);
        children.splice(at ?? children.length, 0, view);
      }),
      removeChildView: vi.fn((view: unknown) => {
        const children = this.contentView.children;
        const existing = children.indexOf(view);
        if (existing !== -1) children.splice(existing, 1);
      }),
    };
    constructor() {
      FakeBaseWindow.instances.push(this);
    }
    isDestroyed(): boolean {
      return this.destroyed;
    }
    isVisible(): boolean {
      return this.visible;
    }
    isFocused(): boolean {
      return this.focused;
    }
    isFullScreen(): boolean {
      return false;
    }
    isMaximized(): boolean {
      return false;
    }
    getContentSize(): [number, number] {
      return [this.width, this.height];
    }
    setContentSize(width: number, height: number): void {
      this.width = width;
      this.height = height;
    }
    getContentBounds(): { x: number; y: number; width: number; height: number } {
      return { x: 0, y: 0, width: this.width, height: this.height };
    }
    getBounds(): { x: number; y: number; width: number; height: number } {
      return { x: 0, y: 0, width: this.width, height: this.height };
    }
    destroy(): void {
      this.destroyed = true;
    }
    on(event: string, listener: (...args: unknown[]) => void): void {
      this.handlers.set(event, [...(this.handlers.get(event) ?? []), listener]);
    }
    once(event: string, listener: (...args: unknown[]) => void): void {
      this.on(event, listener);
    }
    removeListener(event: string, listener: (...args: unknown[]) => void): void {
      this.handlers.set(
        event,
        (this.handlers.get(event) ?? []).filter((candidate) => candidate !== listener),
      );
    }
    emit(event: string, ...args: unknown[]): void {
      for (const listener of this.handlers.get(event) ?? []) listener(...args);
    }
  }

  class FakeSession {
    webRequest = { onBeforeSendHeaders: vi.fn(), onBeforeRequest: vi.fn(), onHeadersReceived: vi.fn() };
    setPermissionRequestHandler = vi.fn();
    setPermissionCheckHandler = vi.fn();
    setUserAgent = vi.fn();
    on = vi.fn();
  }

  return {
    FakeBaseWindow,
    FakeSession,
    FakeWebContents,
    FakeWebContentsView,
    focusedWebContents: null as unknown,
    fromPartition: vi.fn(() => new FakeSession()),
  };
});

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: () => '/tmp',
    getName: () => 'Kimi Code',
    getVersion: () => '1.7.0',
    userAgentFallback: 'Mozilla/5.0 AppleWebKit/537.36 Chrome/144.0.0.0 Safari/537.36 Electron/45.1.0 Kimi Code/1.7.0',
  },
  BaseWindow: mocks.FakeBaseWindow,
  BrowserWindow: mocks.FakeBaseWindow,
  WebContentsView: mocks.FakeWebContentsView,
  clipboard: { writeText: vi.fn(async () => undefined) },
  dialog: { showMessageBox: vi.fn(), showMessageBoxSync: vi.fn(() => 0), showSaveDialog: vi.fn(), showSaveDialogSync: vi.fn(), showErrorBox: vi.fn() },
  nativeTheme: { shouldUseDarkColors: false },
  session: { fromPartition: mocks.fromPartition },
  shell: { openExternal: vi.fn(async () => undefined), showItemInFolder: vi.fn() },
  webContents: { getFocusedWebContents: () => mocks.focusedWebContents },
}));
vi.mock('../../../src/main/app/protocol', () => ({ rendererDevBase: () => undefined }));
vi.mock('../../../src/main/diagnostics/log', () => ({
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  redactUrlForLog: (url: string) => url,
}));
vi.mock('../../../src/main/diagnostics/track', () => ({
  trackDesktopEvent: vi.fn(),
  trySendDesktopEvent: vi.fn(),
}));
vi.mock('../../../src/main/browser/browser-page-dialogs', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../../src/main/browser/browser-page-dialogs')>();
  return { ...original, installBrowserPageDialogs: vi.fn(), refreshBrowserPageDialogControl: vi.fn(), watchBrowserNavigationRequests: vi.fn() };
});

import { setBrowserControls } from '../../../src/main/browser/browser-control';
import {
  attachBrowserOverlayWindow,
  destroyBrowserOverlay,
  markBrowserOverlayReady,
  openBrowserOverlayDialog,
  openBrowserOverlayMenu,
  showBrowserOverlayRendered,
} from '../../../src/main/browser/browser-overlay';
import {
  attachBrowserWindow,
  destroyBrowserView,
  keepBrowserPageRendering,
  navigateBrowser,
  setBrowserBounds,
  setBrowserOccluded,
  setBrowserVisible,
} from '../../../src/main/browser/browser-view';
import type { BrowserControlConfig } from '../../../src/shared/browser-control';
import { WindowViewStack, windowViewStack } from '../../../src/main/window/window-view-stack';

const CONTROL_CONFIG: BrowserControlConfig = {
  controls: [{ browserId: 'tab-1', sessionId: 'session-1', turnId: 'turn-1', status: 'running' }],
  labels: {
    running: 'Running',
    elapsed: '{time}',
    takeover: 'Take over',
    takeoverHint: 'Stop',
    pointer: 'Agent',
    typing: 'Typing',
    key: 'Keys',
    scrolling: 'Scrolling',
    activityTarget: '{activity} "{target}"',
    activities: {
      reading: 'Reading',
      inspecting: 'Inspecting',
      capturing: 'Capturing',
      clicking: 'Clicking',
      hovering: 'Hovering',
      typing: 'Typing',
      pressing: 'Pressing',
      selecting: 'Selecting',
      checking: 'Checking',
      scrolling: 'Scrolling',
      dragging: 'Dragging',
      navigating: 'Navigating',
      waiting: 'Waiting',
      answering: 'Answering',
    },
  },
  colorScheme: 'light',
  reducedMotion: true,
};

function createHostWindow() {
  const win = new mocks.FakeBaseWindow();
  const hostView = new mocks.FakeWebContentsView();
  hostView.setVisible(true);
  const host = Object.assign(win, {
    hostView,
    webContents: hostView.webContents,
    loadURL: (url: string) => hostView.webContents.loadURL(url),
  });
  windowViewStack(host as never).setHostView(hostView as never);
  return host;
}

function listMainSourceFiles(dir: string): string[] {
  const entries = readdirSync(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...listMainSourceFiles(full));
    else if (entry.isFile() && entry.name.endsWith('.ts')) files.push(full);
  }
  return files;
}

beforeEach(() => {
  setBrowserControls(null);
  destroyBrowserOverlay();
  destroyBrowserView();
  mocks.FakeWebContentsView.instances = [];
  mocks.FakeBaseWindow.instances = [];
  mocks.focusedWebContents = null;
});

describe('WindowViewStack', () => {
  it.each([
    {
      name: 'normal unoccluded order: host < pages < control < toasts < overlay',
      occluded: false,
      expected: ['host', 'pageA', 'pageB', 'control', 'toastTopRight', 'toastBottomCenter', 'overlay'],
    },
    {
      name: 'dialog-occluded order: pages < control < host < toasts < overlay',
      occluded: true,
      expected: ['pageA', 'pageB', 'control', 'host', 'toastTopRight', 'toastBottomCenter', 'overlay'],
    },
  ])('orders registered slots into $name regardless of registration order', ({ occluded, expected }) => {
    const host = new mocks.FakeBaseWindow();
    const views = {
      host: new mocks.FakeWebContentsView(),
      pageA: new mocks.FakeWebContentsView(),
      pageB: new mocks.FakeWebContentsView(),
      control: new mocks.FakeWebContentsView(),
      toastTopRight: new mocks.FakeWebContentsView(),
      toastBottomCenter: new mocks.FakeWebContentsView(),
      overlay: new mocks.FakeWebContentsView(),
    };
    const stack = new WindowViewStack(host as never);
    stack.setOverlayView(views.overlay as never);
    stack.setToastViews([views.toastTopRight as never, views.toastBottomCenter as never]);
    stack.setControlView(views.control as never);
    stack.setHostView(views.host as never);
    stack.attachPage(views.pageB as never);
    stack.attachPage(views.pageA as never);
    stack.setOccluded(occluded);

    const names = host.contentView.children.map(
      (child) => Object.entries(views).find(([, candidate]) => candidate === child)?.[0],
    );
    expect(names).toEqual(expected);
  });

  it('does not touch contentView when syncing an unchanged stack and moves only hostView on occlusion toggle', () => {
    const host = new mocks.FakeBaseWindow();
    const hostView = new mocks.FakeWebContentsView();
    const pageView = new mocks.FakeWebContentsView();
    const controlView = new mocks.FakeWebContentsView();
    const overlayView = new mocks.FakeWebContentsView();
    const stack = new WindowViewStack(host as never);

    stack.setHostView(hostView as never);
    stack.attachPage(pageView as never);
    stack.setControlView(controlView as never);
    stack.setOverlayView(overlayView as never);

    host.contentView.addChildView.mockClear();
    host.contentView.removeChildView.mockClear();

    stack.sync();
    stack.setOverlayView(overlayView as never);
    expect(host.contentView.addChildView).not.toHaveBeenCalled();
    expect(host.contentView.removeChildView).not.toHaveBeenCalled();

    stack.setOccluded(true);
    expect(host.contentView.addChildView).toHaveBeenCalledTimes(1);
    expect(host.contentView.removeChildView).not.toHaveBeenCalled();
    expect(host.contentView.children).toEqual([pageView, controlView, hostView, overlayView]);

    host.contentView.addChildView.mockClear();
    stack.setOccluded(false);
    expect(host.contentView.addChildView).toHaveBeenCalledTimes(1);
    expect(host.contentView.children).toEqual([hostView, pageView, controlView, overlayView]);
  });

  it('tracks visible non-host focus ownership accurately', () => {
    const host = createHostWindow();
    const stack = windowViewStack(host as never);
    const page = new mocks.FakeWebContentsView();
    page.setVisible(true);
    stack.attachPage(page as never);

    expect(stack.ownsVisibleChildFocus(null)).toBe(false);
    expect(stack.ownsVisibleChildFocus(host.webContents as never)).toBe(false);
    expect(stack.ownsVisibleChildFocus(page.webContents as never)).toBe(true);

    const toast = new mocks.FakeWebContentsView();
    toast.setVisible(true);
    stack.setToastViews([toast as never]);
    expect(stack.ownsVisibleChildFocus(toast.webContents as never)).toBe(false);

    page.setVisible(false);
    expect(stack.ownsVisibleChildFocus(page.webContents as never)).toBe(false);
  });

  it('replaces overlay and control slot views cleanly and ignores stale removal of replaced views', () => {
    const host = createHostWindow();
    const stack = windowViewStack(host as never);
    const firstOverlay = new mocks.FakeWebContentsView();
    const secondOverlay = new mocks.FakeWebContentsView();
    const firstControl = new mocks.FakeWebContentsView();
    const secondControl = new mocks.FakeWebContentsView();

    stack.setControlView(firstControl as never);
    stack.setOverlayView(firstOverlay as never);
    expect(host.contentView.children).toEqual([host.hostView, firstControl, firstOverlay]);

    stack.setControlView(secondControl as never);
    stack.setOverlayView(secondOverlay as never);
    expect(host.contentView.children).toEqual([host.hostView, secondControl, secondOverlay]);

    stack.removeControlView(firstControl as never);
    stack.removeOverlayView(firstOverlay as never);
    expect(host.contentView.children).toEqual([host.hostView, secondControl, secondOverlay]);

    stack.removeControlView(secondControl as never);
    stack.removeOverlayView(secondOverlay as never);
    expect(host.contentView.children).toEqual([host.hostView]);
  });

  it('keeps the agent control surface below the native browser overlay when a page is lent for background capture and returned', async () => {
    const host = createHostWindow();
    attachBrowserWindow(host as never);
    attachBrowserOverlayWindow(host as never);
    const overlayView = mocks.FakeWebContentsView.instances.at(-1)!;
    markBrowserOverlayReady(overlayView.webContents as never);
    openBrowserOverlayMenu({
      menuId: 'toolbar-menu',
      anchor: { x: 400, y: 36, width: 32, height: 32 },
      items: [{ kind: 'item', id: 'reload', label: 'Reload' }],
    });

    await navigateBrowser('tab-1', 'https://example.com');
    const pageView = mocks.FakeWebContentsView.instances.at(-1)!;
    setBrowserBounds('tab-1', { x: 20, y: 40, width: 800, height: 600 });
    setBrowserVisible('tab-1', true);

    expect(host.contentView.children).toEqual([host.hostView, pageView, overlayView]);

    host.visible = false;
    const releaseCapture = keepBrowserPageRendering(pageView.webContents as never);
    expect(host.contentView.children).toEqual([host.hostView, overlayView]);

    setBrowserControls(CONTROL_CONFIG);

    host.visible = true;
    host.emit('restore');
    releaseCapture();

    const controlView = mocks.FakeWebContentsView.instances.find(
      (candidate) => candidate !== host.hostView && candidate !== pageView && candidate !== overlayView,
    )!;
    expect(controlView).toBeDefined();
    expect(host.contentView.children).toEqual([host.hostView, pageView, controlView, overlayView]);

    setBrowserOccluded('tab-1', true);
    expect(host.contentView.children).toEqual([pageView, controlView, host.hostView, overlayView]);

    setBrowserOccluded('tab-1', false);
    expect(host.contentView.children).toEqual([host.hostView, pageView, controlView, overlayView]);
  });

  it('shows and switches native overlay menus and dialogs without detaching the overlay view from contentView', () => {
    const host = createHostWindow();
    attachBrowserOverlayWindow(host as never);
    const overlayView = mocks.FakeWebContentsView.instances.at(-1)!;
    markBrowserOverlayReady(overlayView.webContents as never);

    openBrowserOverlayMenu({
      menuId: 'toolbar-menu',
      anchor: { x: 400, y: 36, width: 32, height: 32 },
      items: [{ kind: 'item', id: 'reload', label: 'Reload' }],
    });
    showBrowserOverlayRendered(overlayView.webContents as never, { requestId: 1, width: 220, height: 120 });
    expect(host.contentView.children).toEqual([host.hostView, overlayView]);

    host.contentView.addChildView.mockClear();
    host.contentView.removeChildView.mockClear();

    openBrowserOverlayDialog({
      dialogId: 'confirm-dialog',
      title: 'Confirm',
      confirmLabel: 'OK',
      cancelLabel: 'Cancel',
      closeLabel: 'Close',
    });
    showBrowserOverlayRendered(overlayView.webContents as never, { requestId: 2, width: 360, height: 200 });

    expect(overlayView.getVisible()).toBe(true);
    expect(host.contentView.children).toEqual([host.hostView, overlayView]);
    expect(host.contentView.removeChildView).not.toHaveBeenCalled();
    expect(host.contentView.addChildView).not.toHaveBeenCalled();
  });

  it('forbids direct contentView child mutations outside window-view-stack and browser-page-residency', () => {
    const mainRoot = resolve(import.meta.dirname, '../../../src/main');
    const allowed = new Set([
      'window/window-view-stack.ts',
      'browser/browser-page-residency.ts',
    ]);
    const violations: string[] = [];
    for (const file of listMainSourceFiles(mainRoot)) {
      const rel = relative(mainRoot, file).replaceAll('\\', '/');
      if (allowed.has(rel)) continue;
      const source = readFileSync(file, 'utf8');
      if (/\.contentView\.(?:addChildView|removeChildView)\b/.test(source)) {
        violations.push(
          `${rel}: direct contentView child mutation is forbidden; register views through windowViewStack(win) or browser-page-residency instead`,
        );
      }
    }
    expect(violations).toEqual([]);
  });
});

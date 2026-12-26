import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  class FakeWebContents {
    handlers = new Map<string, Array<(...args: unknown[]) => void>>();
    destroyed = false;
    zoomFactor = 1;
    url = 'app://renderer/index.html';
    send = vi.fn();
    focus = vi.fn(() => {
      mocks.focusedWebContents = this;
    });
    isFocused(): boolean {
      return mocks.focusedWebContents === this;
    }
    isDestroyed(): boolean {
      return this.destroyed;
    }
    getURL(): string {
      return this.url;
    }
    getZoomFactor(): number {
      return this.zoomFactor;
    }
    setZoomFactor(factor: number): void {
      this.zoomFactor = factor;
    }
    setWindowOpenHandler = vi.fn();
    loadURL = vi.fn(async (url: string) => {
      this.url = url;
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
      if (!visible && this.webContents.isFocused()) mocks.focusedWebContents = null;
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
    destroyed = false;
    visible = true;
    focused = true;
    width = 1280;
    height = 800;
    handlers = new Map<string, Array<(...args: unknown[]) => void>>();
    contentView = {
      children: [] as unknown[],
      handlers: new Map<string, Array<(...args: unknown[]) => void>>(),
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
      on(event: string, listener: (...args: unknown[]) => void): void {
        this.handlers.set(event, [...(this.handlers.get(event) ?? []), listener]);
      },
      emit(event: string, ...args: unknown[]): void {
        for (const listener of this.handlers.get(event) ?? []) listener(...args);
      },
    };
    isDestroyed(): boolean {
      return this.destroyed;
    }
    isVisible(): boolean {
      return this.visible;
    }
    isFocused(): boolean {
      return this.focused;
    }
    getContentSize(): [number, number] {
      return [this.width, this.height];
    }
    getContentBounds(): { x: number; y: number; width: number; height: number } {
      return { x: 0, y: 0, width: this.width, height: this.height };
    }
    getBounds(): { x: number; y: number; width: number; height: number } {
      return { x: 0, y: 0, width: this.width, height: this.height };
    }
    on(event: string, listener: (...args: unknown[]) => void): void {
      this.handlers.set(event, [...(this.handlers.get(event) ?? []), listener]);
    }
    once(event: string, listener: (...args: unknown[]) => void): void {
      this.on(event, listener);
    }
    emit(event: string, ...args: unknown[]): void {
      for (const listener of this.handlers.get(event) ?? []) listener(...args);
    }
  }

  return {
    FakeBaseWindow,
    FakeWebContents,
    FakeWebContentsView,
    focusedWebContents: null as unknown,
  };
});

vi.mock('electron', () => ({
  app: { isPackaged: true },
  WebContentsView: mocks.FakeWebContentsView,
  webContents: { getFocusedWebContents: () => mocks.focusedWebContents },
}));
vi.mock('../../../src/main/app/protocol', () => ({ rendererDevBase: () => undefined }));
vi.mock('../../../src/main/diagnostics/log', () => ({
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import {
  asBrowserToastSync,
  clampBrowserToastText,
  isBrowserToastSurfaceConfig,
  normalizeBrowserToastItem,
} from '../../../src/shared/browser-toast';
import {
  attachBrowserToastWindow,
  browserToastBounds,
  destroyBrowserToast,
  forwardBrowserToastEvent,
  isBrowserToastSender,
  markBrowserToastReady,
  showBrowserToastMeasured,
  syncBrowserToast,
} from '../../../src/main/browser/browser-toast';
import { IPC } from '../../../src/main/ipc/ipc-channels';
import { windowViewStack } from '../../../src/main/window/window-view-stack';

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

beforeEach(() => {
  destroyBrowserToast();
  mocks.FakeWebContentsView.instances = [];
  mocks.focusedWebContents = null;
});

describe('browserToastBounds', () => {
  it('aligns top-right, top-center, bottom-center, and bottom-right toast boxes to AppToasts coordinates and reserves tooltip room without shifting card edges', () => {
    const topRight = browserToastBounds({
      contentWidth: 1280,
      contentHeight: 800,
      position: 'top-right',
      boxWidth: 376,
      boxHeight: 64,
    });
    expect(topRight).toEqual({ x: 892, y: 52, width: 376, height: 64 });

    const topRightWithTooltip = browserToastBounds({
      contentWidth: 1280,
      contentHeight: 800,
      position: 'top-right',
      boxWidth: 376,
      boxHeight: 64,
      tooltipReserve: true,
    });
    expect(topRightWithTooltip).toEqual({ x: 892, y: 52, width: 376, height: 100 });

    const topCenter = browserToastBounds({
      contentWidth: 1280,
      contentHeight: 800,
      position: 'top-center',
      boxWidth: 320,
      boxHeight: 56,
    });
    expect(topCenter).toEqual({ x: 480, y: 52, width: 320, height: 56 });

    const bottomCenter = browserToastBounds({
      contentWidth: 1280,
      contentHeight: 800,
      position: 'bottom-center',
      boxWidth: 300,
      boxHeight: 60,
    });
    expect(bottomCenter).toEqual({ x: 490, y: 720, width: 300, height: 60 });

    const bottomCenterWithTooltip = browserToastBounds({
      contentWidth: 1280,
      contentHeight: 800,
      position: 'bottom-center',
      boxWidth: 300,
      boxHeight: 60,
      tooltipReserve: true,
    });
    expect(bottomCenterWithTooltip.y + bottomCenterWithTooltip.height).toBe(
      bottomCenter.y + bottomCenter.height,
    );
    expect(bottomCenterWithTooltip.height).toBe(96);

    const bottomRight = browserToastBounds({
      contentWidth: 1280,
      contentHeight: 800,
      position: 'bottom-right',
      boxWidth: 456,
      boxHeight: 80,
      dockHeightPx: 112,
    });
    expect(bottomRight).toEqual({ x: 812, y: 604, width: 456, height: 80 });
  });
});

describe('browser-toast surface manager', () => {
  it('mounts surface-scoped toastView above pageView and controlView while keeping hostView at index 0 and preserving page focus', () => {
    const host = createHostWindow();
    const stack = windowViewStack(host as never);
    const pageView = new mocks.FakeWebContentsView();
    pageView.setVisible(true);
    pageView.setBounds({ x: 320, y: 56, width: 944, height: 700 });
    stack.attachPage(pageView as never);
    pageView.webContents.focus();

    const controlView = new mocks.FakeWebContentsView();
    controlView.setVisible(true);
    stack.setControlView(controlView as never);

    const overlayView = new mocks.FakeWebContentsView();
    stack.setOverlayView(overlayView as never);

    attachBrowserToastWindow(host as never);
    const toastView = mocks.FakeWebContentsView.instances.at(-1)!;
    expect(isBrowserToastSender(toastView.webContents as never)).toBe(true);
    expect(toastView.getVisible()).toBe(false);
    expect(host.contentView.children).toEqual([host.hostView, pageView, controlView, overlayView]);

    markBrowserToastReady(toastView.webContents as never);
    syncBrowserToast({
      groups: [
        {
          position: 'top-right',
          items: [
            {
              key: 'n1',
              variant: 'warning',
              title: 'Configuration warning (loopControl)',
              duration: 0,
            },
          ],
        },
      ],
      locale: 'en',
    });

    const sentConfig = toastView.webContents.send.mock.calls.at(-1)?.[1] as { revision: number };
    expect(sentConfig.revision).toBeGreaterThan(0);

    showBrowserToastMeasured(toastView.webContents as never, {
      revision: sentConfig.revision,
      width: 376,
      height: 64,
    });

    expect(toastView.getVisible()).toBe(true);
    expect(toastView.getBounds()).toEqual({ x: 892, y: 52, width: 376, height: 64 });
    expect(host.contentView.children).toEqual([
      host.hostView,
      pageView,
      controlView,
      toastView,
      overlayView,
    ]);
    expect(stack.isOccluded()).toBe(false);
    expect(host.contentView.children[0]).toBe(host.hostView);
    expect(toastView.webContents.focus).not.toHaveBeenCalled();
    expect(mocks.focusedWebContents).toBe(pageView.webContents);

    forwardBrowserToastEvent(toastView.webContents as never, { type: 'close', key: 'n1' });
    expect(host.webContents.send).toHaveBeenCalledWith(IPC.browserToastEvent, {
      type: 'close',
      key: 'n1',
    });

    syncBrowserToast({ groups: [] });
    const leaveConfig = toastView.webContents.send.mock.calls.at(-1)?.[1] as { revision: number };
    showBrowserToastMeasured(toastView.webContents as never, {
      revision: leaveConfig.revision,
      width: 0,
      height: 0,
    });
    expect(toastView.getVisible()).toBe(false);
  });

  it('loads the page outside the window and puts it in the window for the first toast', () => {
    const host = createHostWindow();
    let warmUp = (): void => {};
    const before = mocks.FakeWebContentsView.instances.length;
    attachBrowserToastWindow(host as never, (create) => { warmUp = create; });
    expect(mocks.FakeWebContentsView.instances).toHaveLength(before);

    warmUp();
    const view = mocks.FakeWebContentsView.instances.at(-1)!;
    expect(view.webContents.loadURL).toHaveBeenCalledOnce();
    markBrowserToastReady(view.webContents as never);
    expect(host.contentView.children).toEqual([host.hostView]);

    syncBrowserToast({ groups: [{ position: 'top-right', items: [{ key: 'n1', variant: 'warning', title: 'Warning', duration: 0 }] }] });
    expect(host.contentView.children).toEqual([host.hostView, view]);
    expect(mocks.FakeWebContentsView.instances).toHaveLength(before + 1);
  });

  it('shows a toast raised before the page has loaded once it is ready', () => {
    const host = createHostWindow();
    let warmUp = (): void => {};
    const before = mocks.FakeWebContentsView.instances.length;
    attachBrowserToastWindow(host as never, (create) => { warmUp = create; });

    syncBrowserToast({ groups: [{ position: 'top-right', items: [{ key: 'n1', variant: 'warning', title: 'Early warning', duration: 0 }] }] });
    const view = mocks.FakeWebContentsView.instances.at(-1)!;
    expect(host.contentView.children).toEqual([host.hostView]);
    markBrowserToastReady(view.webContents as never);
    expect(host.contentView.children).toEqual([host.hostView, view]);
    expect(view.webContents.send).toHaveBeenCalledWith(IPC.browserToastConfig, expect.objectContaining({ position: 'top-right' }));

    warmUp();
    expect(mocks.FakeWebContentsView.instances).toHaveLength(before + 1);
  });

  it('shows the next notice in a new page after the page crashes, and keeps that page out of the window until it is ready', () => {
    const host = createHostWindow();
    attachBrowserToastWindow(host as never);
    const crashed = mocks.FakeWebContentsView.instances.at(-1)!;
    markBrowserToastReady(crashed.webContents as never);
    syncBrowserToast({ groups: [{ position: 'top-right', items: [{ key: 'n1', variant: 'warning', title: 'First', duration: 0 }] }] });
    expect(host.contentView.children).toContain(crashed);

    crashed.webContents.emit('render-process-gone');
    expect(host.contentView.children).toEqual([host.hostView]);

    syncBrowserToast({ groups: [{ position: 'top-right', items: [{ key: 'n2', variant: 'warning', title: 'Second', duration: 0 }] }] });
    const rebuilt = mocks.FakeWebContentsView.instances.at(-1)!;
    expect(rebuilt).not.toBe(crashed);
    expect(host.contentView.children).toEqual([host.hostView]);
    markBrowserToastReady(rebuilt.webContents as never);
    expect(host.contentView.children).toEqual([host.hostView, rebuilt]);
    expect(rebuilt.webContents.send).toHaveBeenCalledWith(IPC.browserToastConfig, expect.objectContaining({ items: [expect.objectContaining({ title: 'Second' })] }));
  });

  it('allocates separate tight WebContentsViews when multiple toast positions are active simultaneously and scales bounds with host zoom', () => {
    const host = createHostWindow();
    host.webContents.setZoomFactor(1.25);
    attachBrowserToastWindow(host as never);
    const firstToastView = mocks.FakeWebContentsView.instances.at(-1)!;
    markBrowserToastReady(firstToastView.webContents as never);

    syncBrowserToast({
      groups: [
        {
          position: 'top-right',
          items: [{ key: 'n1', variant: 'warning', title: 'Config warning', duration: 0 }],
        },
        {
          position: 'bottom-center',
          items: [{ key: 'c1', variant: 'success', title: 'Archived' }],
        },
      ],
    });

    const secondToastView = mocks.FakeWebContentsView.instances.at(-1)!;
    expect(secondToastView).not.toBe(firstToastView);
    expect(host.contentView.children).toEqual([host.hostView, firstToastView]);
    markBrowserToastReady(secondToastView.webContents as never);

    const firstCfg = firstToastView.webContents.send.mock.calls.at(-1)?.[1] as { revision: number };
    const secondCfg = secondToastView.webContents.send.mock.calls.at(-1)?.[1] as { revision: number };
    showBrowserToastMeasured(firstToastView.webContents as never, {
      revision: firstCfg.revision,
      width: 340,
      height: 60,
    });
    showBrowserToastMeasured(secondToastView.webContents as never, {
      revision: secondCfg.revision,
      width: 260,
      height: 52,
    });

    expect(firstToastView.getVisible()).toBe(true);
    expect(secondToastView.getVisible()).toBe(true);
    expect(firstToastView.getBounds().y).toBe(65);
    expect(secondToastView.getBounds().y).toBeGreaterThan(600);
    expect(host.contentView.children).toEqual([host.hostView, firstToastView, secondToastView]);
  });

  it('normalizes oversized diagnostic notices without dropping toast sync batches or splitting UTF-16 surrogate pairs', () => {
    const pairBoundary = `${'a'.repeat(10)}\u{1F600}tail`;
    expect(clampBrowserToastText(pairBoundary, 12)).toBe(`${'a'.repeat(10)}…`);
    expect(clampBrowserToastText(pairBoundary, 13)).toBe(`${'a'.repeat(10)}\u{1F600}…`);

    const hugeStack = `Error: boom\n${'    at frame (file.ts:1:1)\n'.repeat(2500)}`;
    expect(hugeStack.length).toBeGreaterThan(60_000);

    const oversizedItem = normalizeBrowserToastItem('n1', {
      variant: 'danger',
      title: 'T'.repeat(4000),
      message: 'M'.repeat(16_000),
      details: Array.from({ length: 80 }, (_, index) => ({
        label: `detail-${index}-${'L'.repeat(700)}`,
        value: index === 0 ? hugeStack : 'V'.repeat(40_000),
      })),
      actions: Array.from({ length: 12 }, (_, index) => ({
        label: `action-${index}-${'A'.repeat(400)}`,
      })),
      duration: Number.POSITIVE_INFINITY,
      dismissLabel: 'D'.repeat(400),
    });

    const siblingItem = normalizeBrowserToastItem('c1', {
      variant: 'success',
      title: 'Saved',
      duration: -50,
    });

    const parsed = asBrowserToastSync({
      groups: [
        { position: 'top-right', items: [oversizedItem] },
        { position: 'top-center', items: [siblingItem] },
      ],
      locale: 'en',
    });

    expect(parsed).not.toBeNull();
    expect(parsed?.groups).toHaveLength(2);
    expect(parsed?.groups[0]?.items[0]?.details).toHaveLength(64);
    expect(parsed?.groups[0]?.items[0]?.details?.[0]?.value.length).toBeLessThanOrEqual(32_768);
    expect(parsed?.groups[0]?.items[0]?.actions).toHaveLength(8);
    expect(parsed?.groups[0]?.items[0]?.duration).toBe(0);
    expect(parsed?.groups[1]?.items[0]?.title).toBe('Saved');
    expect(parsed?.groups[1]?.items[0]?.duration).toBe(0);
  });

  it('clears toast renderer state and rotates epoch-scoped item keys when the host renderer navigates', () => {
    const host = createHostWindow();
    attachBrowserToastWindow(host as never);
    const toastView = mocks.FakeWebContentsView.instances.at(-1)!;
    markBrowserToastReady(toastView.webContents as never);

    syncBrowserToast({
      groups: [
        {
          position: 'top-right',
          items: [{ key: 'n1', variant: 'warning', title: 'Before reload', duration: 6000 }],
        },
      ],
    });
    const firstConfig = toastView.webContents.send.mock.calls.at(-1)?.[1] as {
      revision: number;
      items: Array<{ key: string }>;
    };
    const preReloadScopedKey = firstConfig.items[0]?.key ?? '';
    const preEpochMatch = /^e(\d+):n1$/.exec(preReloadScopedKey);
    expect(preEpochMatch).not.toBeNull();
    const preEpoch = Number(preEpochMatch?.[1]);

    showBrowserToastMeasured(toastView.webContents as never, {
      revision: firstConfig.revision,
      width: 340,
      height: 60,
    });
    expect(toastView.getVisible()).toBe(true);

    host.webContents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false });

    expect(toastView.getVisible()).toBe(false);
    const resetConfig = toastView.webContents.send.mock.calls.at(-1)?.[1] as {
      items: unknown[];
      reset?: boolean;
    };
    expect(isBrowserToastSurfaceConfig(resetConfig)).toBe(true);
    expect(resetConfig.items).toEqual([]);
    expect(resetConfig.reset).toBe(true);

    forwardBrowserToastEvent(toastView.webContents as never, {
      type: 'close',
      key: preReloadScopedKey,
    });
    expect(host.webContents.send).not.toHaveBeenCalled();

    syncBrowserToast({
      groups: [
        {
          position: 'top-right',
          items: [{ key: 'n1', variant: 'warning', title: 'After reload', duration: 6000 }],
        },
      ],
    });
    const postReloadConfig = toastView.webContents.send.mock.calls.at(-1)?.[1] as {
      items: Array<{ key: string }>;
    };
    const postReloadScopedKey = postReloadConfig.items[0]?.key ?? '';
    expect(postReloadScopedKey).toBe(`e${preEpoch + 1}:n1`);
    expect(postReloadScopedKey).not.toBe(preReloadScopedKey);

    forwardBrowserToastEvent(toastView.webContents as never, {
      type: 'close',
      key: postReloadScopedKey,
    });
    expect(host.webContents.send).toHaveBeenCalledWith(IPC.browserToastEvent, {
      type: 'close',
      key: 'n1',
    });
  });
});

describe('the keyboard after a mouse press on a notice', () => {
  const notice = (key: string) => ({ key, variant: 'warning' as const, title: key, duration: 0 });
  const show = (...keys: readonly string[]) => syncBrowserToast({ groups: keys.length === 0 ? [] : [{ position: 'top-right', items: keys.map(notice) }] });
  type View = InstanceType<typeof mocks.FakeWebContentsView>;

  function measured(toast: View, size: { width: number; height: number }): void {
    const { revision } = toast.webContents.send.mock.calls.at(-1)![1] as { revision: number };
    showBrowserToastMeasured(toast.webContents as never, { revision, ...size });
  }

  function open(...keys: readonly string[]): { host: ReturnType<typeof createHostWindow>; page: View; toast: View } {
    const host = createHostWindow();
    const page = new mocks.FakeWebContentsView();
    page.setVisible(true);
    windowViewStack(host as never).attachPage(page as never);
    attachBrowserToastWindow(host as never);
    const toast = mocks.FakeWebContentsView.instances.at(-1)!;
    markBrowserToastReady(toast.webContents as never);
    host.webContents.focus();
    show(...keys);
    measured(toast, { width: 376, height: 64 });
    return { host, page, toast };
  }

  function press(toast: View): void {
    toast.webContents.emit('before-mouse-event', {}, { type: 'mouseMove' });
    toast.webContents.focus();
  }

  it('goes back when a notice the user pressed disappears', () => {
    const { host, toast } = open('first');
    press(toast);
    show();
    measured(toast, { width: 0, height: 0 });
    expect(toast.getVisible()).toBe(false);
    expect(mocks.focusedWebContents).toBe(host.webContents);
  });

  it('goes back when one of two notices is closed', () => {
    const { host, toast } = open('first', 'second');
    press(toast);
    forwardBrowserToastEvent(toast.webContents as never, { type: 'close', key: 'first' });
    expect(toast.getVisible()).toBe(true);
    expect(mocks.focusedWebContents).toBe(host.webContents);
  });

  it('goes back to the browser page the user was typing in', () => {
    const { page, toast } = open('first');
    page.webContents.focus();
    press(toast);
    forwardBrowserToastEvent(toast.webContents as never, { type: 'close', key: 'first' });
    expect(mocks.focusedWebContents).toBe(page.webContents);
  });

  it('stays where the user moved it before the notice disappears', () => {
    const { page, toast } = open('first');
    press(toast);
    show();
    page.webContents.focus();
    measured(toast, { width: 0, height: 0 });
    expect(mocks.focusedWebContents).toBe(page.webContents);
  });

  it('stays away from Desktop when the user went to another window', () => {
    const { host, toast } = open('first');
    press(toast);
    host.focused = false;
    host.webContents.focus.mockClear();
    forwardBrowserToastEvent(toast.webContents as never, { type: 'close', key: 'first' });
    show();
    measured(toast, { width: 0, height: 0 });
    expect(host.webContents.focus).not.toHaveBeenCalled();
  });
});

import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BrowserWindowConstructorOptions, HandlerDetails, WebContents } from 'electron';
import type { MainWindow } from '../../../src/main/window/window-registry';
import { PREVIEW_CHAT_WINDOW_NAME } from '../../../src/shared/preview-chat';

const mocks = vi.hoisted(() => ({ views: [] as unknown[], installEditableContextMenu: vi.fn() }));

vi.mock('electron', () => ({
  shell: { openExternal: vi.fn() },
  WebContentsView: class {
    webContents: WebContents;
    bounds = { x: 0, y: 0, width: 0, height: 0 };
    visible = false;
    setBackgroundColor = vi.fn();
    constructor(options: { webContents: WebContents }) {
      this.webContents = options.webContents;
      mocks.views.push(this);
    }
    setBounds(bounds: typeof this.bounds): void { this.bounds = bounds; }
    setVisible(visible: boolean): void { this.visible = visible; }
    getVisible(): boolean { return this.visible; }
  },
}));
vi.mock('../../../src/main/shell/context-menu', () => ({ installEditableContextMenu: mocks.installEditableContextMenu }));
vi.mock('../../../src/main/server/region', () => ({ serverRequestTarget: () => null }));

import { attachPreviewChatWindow, closePreviewChat, focusPreviewChat, previewChatWindowOpen, setPreviewChatBounds, setPreviewChatVisible } from '../../../src/main/browser/preview-chat';
import { setBrowserOverlayView } from '../../../src/main/browser/browser-overlay-state';

class Contents extends EventEmitter {
  destroyed = false;
  focused = false;
  zoom = 1;
  setWindowOpenHandler = vi.fn<(handler: (details: HandlerDetails) => { action: string }) => void>();
  setZoomFactor = vi.fn();
  focus = vi.fn(() => { this.focused = true; });
  isFocused(): boolean { return this.focused; }
  getZoomFactor(): number { return this.zoom; }
  getURL(): string { return 'about:blank'; }
  isDestroyed(): boolean { return this.destroyed; }
  close = vi.fn(() => { this.destroyed = true; this.emit('destroyed'); });
}

function fixture(occluded = false) {
  const host = new EventEmitter();
  const webContents = new Contents();
  const browser = { bounds: { x: 0, y: 0, width: 1000, height: 800 } };
  const hostView = {};
  const menu = {};
  const children = occluded ? [browser, hostView, menu] : [hostView, browser, menu];
  const contentView = Object.assign(new EventEmitter(), {
    children,
    getBounds: () => ({ x: 0, y: 0, width: 1000, height: 800 }),
    addChildView: (view: object, index: number) => { children.splice(index, 0, view); },
    removeChildView: (view: object) => { const index = children.indexOf(view); if (index >= 0) children.splice(index, 1); },
  });
  const window = Object.assign(host, { webContents, hostView, contentView, isDestroyed: () => false, isFocused: () => true });
  setBrowserOverlayView(menu as never);
  attachPreviewChatWindow(window as unknown as MainWindow);
  const child = new Contents();
  const details = { url: 'about:blank', frameName: PREVIEW_CHAT_WINDOW_NAME } as HandlerDetails;
  const response = previewChatWindowOpen(window as unknown as MainWindow, details);
  const opened = response?.createWindow?.({ webContents: child as unknown as WebContents } as BrowserWindowConstructorOptions);
  const view = mocks.views.at(-1) as { bounds: typeof browser.bounds; visible: boolean };
  return { window, child, opened, view, browser, menu, details };
}

afterEach(() => {
  closePreviewChat();
  setBrowserOverlayView(null);
  mocks.views.length = 0;
  vi.clearAllMocks();
});

describe('native preview chat', () => {
  it('adopts the opener child above the unchanged page and below native menus', () => {
    const { window, child, opened, view, browser, menu } = fixture();
    expect(opened).toBe(child);
    expect(window.contentView.children).toEqual([window.hostView, browser, view, menu]);
    expect(view.visible).toBe(false);
    window.webContents.zoom = 1.25;
    setPreviewChatBounds({ x: 200, y: 300, width: 400, height: 200 });
    setPreviewChatVisible(true);
    expect(view.bounds).toEqual({ x: 250, y: 375, width: 500, height: 250 });
    expect(view.visible).toBe(true);
    expect(browser.bounds).toEqual({ x: 0, y: 0, width: 1000, height: 800 });
    expect(child.setZoomFactor).toHaveBeenLastCalledWith(1.25);
    expect(mocks.installEditableContextMenu).toHaveBeenCalledWith(child);
    focusPreviewChat();
    expect(child.focus).toHaveBeenCalledOnce();
    setPreviewChatVisible(false);
    expect(window.webContents.focus).toHaveBeenCalledOnce();
    expect(view.visible).toBe(false);
  });

  it('keeps an occluding main dialog above a newly opened chat', () => {
    const { window, browser, view, menu } = fixture(true);
    expect(window.contentView.children).toEqual([browser, view, window.hostView, menu]);
  });

  it('rejects nonblank navigation and unrelated child-window names', () => {
    const { window, details, child } = fixture();
    expect(previewChatWindowOpen(window as unknown as MainWindow, { ...details, url: 'https://example.com' })).toEqual({ action: 'deny' });
    expect(previewChatWindowOpen(window as unknown as MainWindow, { ...details, frameName: 'other' })).toBeUndefined();
    const preventDefault = vi.fn();
    child.emit('will-navigate', { preventDefault }, 'app://renderer/index.html');
    expect(preventDefault).toHaveBeenCalledOnce();
    expect(child.setWindowOpenHandler.mock.calls[0]?.[0](details)).toEqual({ action: 'deny' });
  });

  it('clamps the native view to the window and hides empty geometry', () => {
    const { view } = fixture();
    setPreviewChatVisible(true);
    expect(view.visible).toBe(false);
    setPreviewChatBounds({ x: 900, y: 700, width: 400, height: 300 });
    expect(view.bounds).toEqual({ x: 900, y: 700, width: 100, height: 100 });
    setPreviewChatBounds({ x: 1100, y: 900, width: 400, height: 300 });
    expect(view.visible).toBe(false);
    expect(view.bounds).toEqual({ x: 1000, y: 800, width: 0, height: 0 });
  });

  it.each(['navigation', 'host-close', 'child-close'] as const)('cleans up on %s without closing the main contents', cause => {
    const { window, child, view } = fixture();
    if (cause === 'navigation') window.webContents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false });
    else if (cause === 'host-close') window.emit('closed');
    else child.close();
    expect(window.contentView.children).not.toContain(view);
    expect(child.close).toHaveBeenCalledOnce();
    expect(window.webContents.close).not.toHaveBeenCalled();
    expect(() => { setPreviewChatVisible(true); focusPreviewChat(); closePreviewChat(); }).not.toThrow();
  });
});

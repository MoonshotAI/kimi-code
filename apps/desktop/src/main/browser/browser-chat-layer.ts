import { app, BrowserWindow } from 'electron';
import type { Rectangle, WebContents } from 'electron';
import { join } from 'node:path';

import type { BrowserChatLayerCommand, BrowserChatLayerEvent, BrowserChatLayerUpdate } from '../../shared/browser-chat-layer';
import { rendererDevBase } from '../app/protocol';
import { log } from '../diagnostics/log';
import {
  installClickThroughMonitor,
  preventMainWindow,
  removeClickThroughMonitor,
  setClickThroughRegions,
} from '../screenshot/screenshot-native';
import { onBrowserOverlayBounds, visibleBrowserOverlayBounds } from './browser-overlay-bounds';
import { registerAppWebContents } from '../server/server-auth';
import { IPC } from '../ipc/ipc-channels';
import type { MainWindow } from '../window/main-window';

interface BrowserChatLayerEntry {
  host: MainWindow;
  window: BrowserWindow;
  ready: boolean;
  visible: boolean;
  pointerHit: boolean;
  menuOpen: boolean;
  parked: boolean;
  inputMode: 'capture' | 'passthrough' | null;
  shapeKey: string | null;
  nativeClickThrough: boolean;
  card: Rectangle | null;
  cardInHost: Rectangle | null;
  layout: { width: number; height: number } | null;
}

const LINUX_SHAPE_SHADOW_MARGIN = 40;

let hostWindow: MainWindow | null = null;
let entry: BrowserChatLayerEntry | null = null;
let lastUpdate: BrowserChatLayerUpdate | null = null;
let launchSearch = '';
let covered = false;

function intersects(a: Rectangle, b: Rectangle): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

function syncCovered(): void {
  const current = entry;
  const overlay = visibleBrowserOverlayBounds();
  const card = current?.cardInHost ?? null;
  const next = current !== null && overlay !== null && card !== null && intersects(overlay, card);
  if (next === covered) return;
  covered = next;
  const host = current?.host ?? hostWindow;
  if (host === null || host.isDestroyed() || host.webContents.isDestroyed()) return;
  host.webContents.send(IPC.browserChatLayerEvent, { type: 'covered', covered: next } satisfies BrowserChatLayerEvent);
}

onBrowserOverlayBounds(syncCovered);

export function setBrowserChatLayerLaunchUrl(rendererUrl: string): void {
  try {
    launchSearch = new URL(rendererUrl).search;
  } catch {
    launchSearch = '';
  }
  if (entry !== null) destroyEntry();
}

function layerUrl(): string {
  const devBase = app.isPackaged ? undefined : rendererDevBase(process.env['KIMI_RENDERER_DEV_URL']);
  const url = new URL(devBase === undefined ? 'app://renderer/browser-chat-layer.html' : new URL('browser-chat-layer.html', devBase).toString());
  url.search = launchSearch;
  return url.toString();
}

function hostZoom(host: MainWindow): number {
  try {
    const factor = host.webContents.getZoomFactor();
    return Number.isFinite(factor) && factor > 0 ? factor : 1;
  } catch {
    return 1;
  }
}

function scaledBounds(bounds: BrowserChatLayerUpdate['bounds'], zoom: number): Rectangle {
  const left = Math.floor(bounds.x * zoom);
  const top = Math.floor(bounds.y * zoom);
  return {
    x: left,
    y: top,
    width: Math.max(1, Math.ceil((bounds.x + bounds.width) * zoom) - left),
    height: Math.max(1, Math.ceil((bounds.y + bounds.height) * zoom) - top),
  };
}

function liveEntry(): BrowserChatLayerEntry | null {
  const current = entry;
  if (current === null) return null;
  if (current.host.isDestroyed() || current.window.isDestroyed() || current.window.webContents.isDestroyed()) {
    destroyEntry();
    return null;
  }
  return current;
}

function destroyEntry(): void {
  const current = entry;
  entry = null;
  if (current === null) return;
  if (current.nativeClickThrough && !current.window.isDestroyed()) removeClickThroughMonitor(current.window);
  if (!current.window.isDestroyed()) current.window.destroy();
  syncCovered();
}

function ensureEntry(): BrowserChatLayerEntry | null {
  const existing = liveEntry();
  if (existing !== null) return existing;
  const host = hostWindow;
  if (host === null || host.isDestroyed()) return null;
  const layerWindow = new BrowserWindow({
    parent: host,
    show: false,
    frame: false,
    transparent: true,
    hasShadow: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    roundedCorners: false,
    backgroundColor: '#00000000',
    width: 1,
    height: 1,
    webPreferences: {
      preload: join(__dirname, 'browser-chat-layer-preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  registerAppWebContents(layerWindow.webContents);
  if (process.platform === 'darwin') layerWindow.setAlwaysOnTop(true, 'floating');
  preventMainWindow(layerWindow);
  const nativeClickThrough = installClickThroughMonitor(layerWindow);
  const created: BrowserChatLayerEntry = {
    host,
    window: layerWindow,
    ready: false,
    visible: false,
    pointerHit: false,
    menuOpen: false,
    parked: false,
    inputMode: null,
    shapeKey: null,
    nativeClickThrough,
    card: null,
    cardInHost: null,
    layout: null,
  };
  entry = created;
  syncInput(created);
  const initialUrl = layerUrl();
  layerWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  layerWindow.webContents.on('will-navigate', (event, url) => {
    if (url !== initialUrl) event.preventDefault();
  });
  const resetStrayPage = (_event: unknown, url: string): void => {
    if (entry !== created || new URL(url).pathname === new URL(initialUrl).pathname) return;
    created.ready = false;
    created.visible = false;
    layerWindow.hide();
    void layerWindow.webContents.loadURL(initialUrl).catch(() => undefined);
  };
  layerWindow.webContents.on('did-navigate', resetStrayPage);
  layerWindow.webContents.on('did-navigate-in-page', resetStrayPage);
  layerWindow.webContents.once('destroyed', () => {
    if (entry === created) entry = null;
  });
  layerWindow.webContents.on('render-process-gone', () => {
    if (entry === created) destroyEntry();
  });
  void layerWindow.webContents.loadURL(initialUrl).catch((error: unknown) => {
    log.error(`[kimi-desktop] browser chat layer failed to load: ${String(error)}`);
    if (entry === created) destroyEntry();
  });
  return created;
}

function emulateLayoutWidth(current: BrowserChatLayerEntry, width: number, bounds: Rectangle): void {
  const next = width > bounds.width ? { width, height: bounds.height } : null;
  const previous = current.layout;
  if (next?.width === previous?.width && next?.height === previous?.height) return;
  current.layout = next;
  if (next === null) {
    current.window.webContents.disableDeviceEmulation();
    return;
  }
  current.window.webContents.enableDeviceEmulation({
    screenPosition: 'desktop',
    screenSize: { width: 0, height: 0 },
    viewPosition: { x: 0, y: 0 },
    deviceScaleFactor: 0,
    viewSize: next,
    scale: 1,
  });
}

function returnFocusToHost(current: BrowserChatLayerEntry, hadFocus: boolean): void {
  if (!hadFocus || current.host.isDestroyed() || current.host.webContents.isDestroyed()) return;
  current.host.focus();
  current.host.webContents.focus();
}

function hide(current: BrowserChatLayerEntry): void {
  if (!current.visible) return;
  const hadFocus = current.window.isFocused();
  current.visible = false;
  current.window.hide();
  current.menuOpen = false;
  current.pointerHit = false;
  syncInput(current);
  returnFocusToHost(current, hadFocus);
}

function park(current: BrowserChatLayerEntry, parked: boolean): void {
  if (current.parked === parked) return;
  current.parked = parked;
  if (parked) {
    current.menuOpen = false;
    current.pointerHit = false;
  }
  syncInput(current);
  if (parked) returnFocusToHost(current, current.window.isFocused());
}

function apply(): void {
  const update = lastUpdate;
  if (update === null) return;
  if (!update.visible) {
    const current = liveEntry();
    if (current !== null) hide(current);
    return;
  }
  const current = ensureEntry();
  if (current === null) return;
  const zoom = hostZoom(current.host);
  if (Math.abs(current.window.webContents.getZoomFactor() - zoom) > 0.001) current.window.webContents.setZoomFactor(zoom);
  const bounds = scaledBounds(update.bounds, zoom);
  const content = current.host.getContentBounds();
  const screen = { x: content.x + bounds.x, y: content.y + bounds.y, width: bounds.width, height: bounds.height };
  const previous = current.window.getBounds();
  if (previous.x !== screen.x || previous.y !== screen.y || previous.width !== screen.width || previous.height !== screen.height) {
    current.window.setBounds(screen);
  }
  emulateLayoutWidth(current, Math.round(update.view.viewport.width * zoom), bounds);
  const frame = update.view.frame;
  current.card = scaledBounds({ x: frame.left, y: frame.top, width: frame.width, height: frame.height }, zoom);
  current.cardInHost = { x: bounds.x + current.card.x, y: bounds.y + current.card.y, width: current.card.width, height: current.card.height };
  syncCovered();
  park(current, update.view.parked);
  current.window.webContents.send(IPC.browserChatLayerView, update.view);
  if (!current.ready) return;
  if (!current.visible) {
    current.visible = true;
    current.window.showInactive();
    current.window.moveTop();
  }
  syncInput(current);
}

function syncInput(current: BrowserChatLayerEntry): void {
  const interactive = current.visible && !current.parked && (current.pointerHit || current.menuOpen);
  if (current.nativeClickThrough) {
    let rects: Rectangle[] = [];
    if (current.visible && !current.parked) {
      if (interactive || current.card === null) {
        const { width, height } = current.window.getBounds();
        rects = [{ x: 0, y: 0, width, height }];
      } else {
        rects = [current.card];
      }
    }
    const key = JSON.stringify(rects);
    if (current.shapeKey === key) return;
    current.shapeKey = key;
    setClickThroughRegions(current.window, rects);
    return;
  }
  if (process.platform === 'linux') {
    let rects: Rectangle[] = [];
    if (current.visible && !current.parked) {
      const bounds = current.window.getBounds();
      if (interactive || current.card === null) {
        rects = [{ x: 0, y: 0, width: bounds.width, height: bounds.height }];
      } else {
        const { x, y, width, height } = current.card;
        const left = Math.max(0, x - LINUX_SHAPE_SHADOW_MARGIN);
        const top = Math.max(0, y - LINUX_SHAPE_SHADOW_MARGIN);
        rects = [{
          x: left,
          y: top,
          width: Math.min(bounds.width, x + width + LINUX_SHAPE_SHADOW_MARGIN) - left,
          height: Math.min(bounds.height, y + height + LINUX_SHAPE_SHADOW_MARGIN) - top,
        }];
      }
    }
    const key = JSON.stringify(rects);
    if (current.shapeKey === key) return;
    current.shapeKey = key;
    current.window.setShape(rects);
    return;
  }
  const mode = interactive ? 'capture' : 'passthrough';
  if (current.inputMode === mode) return;
  current.inputMode = mode;
  if (interactive) current.window.setIgnoreMouseEvents(false);
  else current.window.setIgnoreMouseEvents(true, { forward: true });
}

export function isBrowserChatLayerSender(contents: WebContents): boolean {
  return entry !== null && entry.window.webContents === contents;
}

export function setBrowserChatLayer(update: BrowserChatLayerUpdate): void {
  lastUpdate = update;
  apply();
}

export function markBrowserChatLayerReady(contents: WebContents): void {
  const current = liveEntry();
  if (current === null || current.window.webContents !== contents) return;
  current.ready = true;
  current.layout = null;
  apply();
}

export function forwardBrowserChatLayerEvent(contents: WebContents, event: BrowserChatLayerEvent): void {
  const current = liveEntry();
  if (current === null || current.window.webContents !== contents || current.host.webContents.isDestroyed()) return;
  if (event.type === 'covered') return;
  if (event.type === 'layout-stale') {
    current.layout = null;
    apply();
    return;
  }
  if (event.type === 'pointer-hit') {
    if (current.nativeClickThrough) return;
    const next = event.hit && !current.parked;
    if (current.pointerHit !== next) {
      current.pointerHit = next;
      syncInput(current);
    }
    return;
  }
  if (event.type === 'menu-open') {
    current.menuOpen = event.open;
    syncInput(current);
  }
  current.host.webContents.send(IPC.browserChatLayerEvent, event);
}

export function sendBrowserChatLayerCommand(command: BrowserChatLayerCommand): void {
  const current = liveEntry();
  if (current === null || !current.ready) return;
  current.window.webContents.send(IPC.browserChatLayerCommand, command);
}

export function attachBrowserChatLayerWindow(win: MainWindow): void {
  if (hostWindow !== null && hostWindow !== win) destroyEntry();
  hostWindow = win;
  win.webContents.on('did-start-navigation', (details) => {
    if (!details.isMainFrame || details.isSameDocument) return;
    lastUpdate = null;
    const current = liveEntry();
    if (current !== null) hide(current);
  });
  win.on('move', apply);
  win.on('resize', apply);
  win.on('focus', () => {
    const current = liveEntry();
    if (current !== null && current.visible && !current.window.isFocused()) current.window.moveTop();
  });
  win.once('closed', () => {
    if (hostWindow !== win) return;
    destroyEntry();
    hostWindow = null;
    lastUpdate = null;
  });
}

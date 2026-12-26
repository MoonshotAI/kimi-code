import { join } from 'node:path';
import { app, webContents as electronWebContents, WebContentsView } from 'electron';
import type { Rectangle, WebContents } from 'electron';
import {
  BROWSER_TOAST_TOOLTIP_RESERVE,
  type BrowserToastEvent,
  type BrowserToastItem,
  type BrowserToastMeasured,
  type BrowserToastPosition,
  type BrowserToastSurfaceConfig,
  type BrowserToastSync,
} from '../../shared/browser-toast';
import { rendererDevBase } from '../app/protocol';
import { log } from '../diagnostics/log';
import { IPC } from '../ipc/ipc-channels';
import type { MainWindow } from '../window/main-window';
import { windowViewStack } from '../window/window-view-stack';
import { observeBrowserOverlayOutsidePointer } from './browser-overlay-state';

const PROVISIONAL_WIDTH = 480;
const PROVISIONAL_HEIGHT = 480;
const LEAVE_FALLBACK_MS = 260;
const RESIZE_EVENTS = ['resize', 'maximize', 'unmaximize', 'enter-full-screen', 'leave-full-screen', 'restore'] as const;

interface BrowserToastEntry {
  host: MainWindow;
  view: WebContentsView;
  initialUrl: string;
  loading: boolean;
  ready: boolean;
  disposed: boolean;
  visible: boolean;
  position: BrowserToastPosition | null;
  items: BrowserToastItem[];
  revision: number;
  measuredWidth: number;
  measuredHeight: number;
  tooltipReserve: boolean;
  leaveTimer: ReturnType<typeof setTimeout> | null;
}

export interface BrowserToastLayoutInput {
  contentWidth: number;
  contentHeight: number;
  position: BrowserToastPosition;
  boxWidth: number;
  boxHeight: number;
  dockHeightPx?: number;
  tooltipReserve?: boolean;
}

let hostWindow: MainWindow | null = null;
const entries: BrowserToastEntry[] = [];
let latestSync: BrowserToastSync = { groups: [] };
let nextRevision = 0;
let hostEpoch = 0;
let lastNonToastFocused: WebContents | null = null;

function epochPrefix(): string {
  return `e${hostEpoch}:`;
}

function scopedItems(items: readonly BrowserToastItem[]): BrowserToastItem[] {
  const prefix = epochPrefix();
  return items.map((item) => ({ ...item, key: `${prefix}${item.key}` }));
}

function liveHost(): MainWindow | null {
  return hostWindow !== null && !hostWindow.isDestroyed() ? hostWindow : null;
}

function toastOverlayUrl(): string {
  const devBase = app.isPackaged ? undefined : rendererDevBase(process.env['KIMI_RENDERER_DEV_URL']);
  return devBase === undefined
    ? 'app://renderer/browser-overlay.html?surface=toast'
    : new URL('browser-overlay.html?surface=toast', devBase).toString();
}

function hostContentSize(host: MainWindow): [number, number] {
  const size = host.getContentSize();
  if ((size[0] ?? 0) > 0 && (size[1] ?? 0) > 0) return [size[0]!, size[1]!];
  const rootBounds = host.contentView.getBounds();
  if (rootBounds.width > 0 && rootBounds.height > 0) return [rootBounds.width, rootBounds.height];
  const contentBounds = host.getContentBounds();
  if (contentBounds.width > 0 && contentBounds.height > 0) return [contentBounds.width, contentBounds.height];
  const windowBounds = host.getBounds();
  return [Math.max(1, windowBounds.width), Math.max(1, windowBounds.height)];
}

export function browserToastBounds(input: BrowserToastLayoutInput): Rectangle {
  const { contentWidth, contentHeight, position, boxWidth, boxHeight } = input;
  const reserve = input.tooltipReserve === true ? BROWSER_TOAST_TOOLTIP_RESERVE : 0;
  const narrow = contentWidth <= 640;
  const dockH = input.dockHeightPx ?? 76;
  const isTop = position === 'top-center' || position === 'top-right';
  const isCenter = position === 'top-center' || position === 'bottom-center';
  const rightGap = position === 'bottom-right' && narrow ? 12 : 16;
  const x = Math.max(
    0,
    Math.round(isCenter ? (contentWidth - boxWidth) / 2 : contentWidth - (rightGap - 4) - boxWidth),
  );
  let y = 52;
  let extraHeight = reserve;
  if (!isTop) {
    const bottomGap = narrow
      ? dockH + 8
      : position === 'bottom-center'
        ? 24
        : Math.min(Math.max(84, dockH + 8), Math.round(contentHeight * 0.44));
    const baseY = Math.max(0, Math.round(contentHeight - bottomGap + 4 - boxHeight));
    y = Math.max(0, baseY - reserve);
    extraHeight = baseY - y;
  }
  return {
    x,
    y,
    width: Math.max(1, Math.min(Math.ceil(boxWidth), Math.max(1, Math.floor(contentWidth - x)))),
    height: Math.max(1, Math.min(Math.ceil(boxHeight + extraHeight), Math.max(1, Math.floor(contentHeight - y)))),
  };
}

function isToastContents(contents: WebContents | null): boolean {
  return contents !== null && entries.some((entry) => !entry.disposed && entry.view.webContents === contents);
}

function rememberNonToastFocus(): void {
  const focused = electronWebContents.getFocusedWebContents();
  if (focused !== null && !focused.isDestroyed() && !isToastContents(focused)) {
    lastNonToastFocused = focused;
  }
}

function restoreFocusAfterToastHide(entry: BrowserToastEntry): void {
  const host = liveHost();
  if (host === null || host.webContents.isDestroyed() || !host.isFocused()) return;
  if (entry.view.webContents.isDestroyed() || !entry.view.webContents.isFocused()) return;
  const candidate = lastNonToastFocused;
  if (
    candidate !== null &&
    !candidate.isDestroyed() &&
    (candidate === host.webContents || windowViewStack(host).ownsVisibleChildFocus(candidate))
  ) {
    candidate.focus();
    return;
  }
  host.webContents.focus();
}

function clearLeaveTimer(entry: BrowserToastEntry): void {
  if (entry.leaveTimer !== null) {
    clearTimeout(entry.leaveTimer);
    entry.leaveTimer = null;
  }
}

function finishHideEntry(entry: BrowserToastEntry, resetRenderer = false): void {
  clearLeaveTimer(entry);
  if (entry.disposed) return;
  const shouldRestore = entry.visible;
  const previousPosition = entry.position;
  entry.visible = false;
  entry.measuredWidth = 0;
  entry.measuredHeight = 0;
  entry.tooltipReserve = false;
  entry.position = null;
  entry.items = [];
  if (!entry.view.webContents.isDestroyed()) {
    if (resetRenderer && entry.ready && previousPosition !== null) {
      entry.revision = ++nextRevision;
      const resetPayload: BrowserToastSurfaceConfig = {
        revision: entry.revision,
        position: previousPosition,
        items: [],
        viewportWidth: 1,
        viewportHeight: 1,
        reset: true,
      };
      entry.view.webContents.send(IPC.browserToastConfig, resetPayload);
    }
    entry.view.setVisible(false);
    entry.view.setBounds({ x: 0, y: 0, width: 1, height: 1 });
  }
  if (shouldRestore) restoreFocusAfterToastHide(entry);
}

function syncRegisteredViews(host: MainWindow): void {
  if (host.isDestroyed()) return;
  const liveViews = entries
    .filter((entry) => !entry.disposed && !entry.view.webContents.isDestroyed())
    .map((entry) => entry.view);
  windowViewStack(host).setToastViews(liveViews);
}

function destroyEntry(entry: BrowserToastEntry): void {
  if (entry.disposed) return;
  entry.disposed = true;
  clearLeaveTimer(entry);
  const idx = entries.indexOf(entry);
  if (idx !== -1) entries.splice(idx, 1);
  entry.visible = false;
  entry.position = null;
  entry.items = [];
  if (!entry.host.isDestroyed()) {
    entry.view.setVisible(false);
    windowViewStack(entry.host).removeToastView(entry.view);
  }
  if (!entry.view.webContents.isDestroyed()) {
    entry.view.webContents.close();
  }
}

function applyEntryBounds(entry: BrowserToastEntry): void {
  if (
    entry.disposed ||
    entry.position === null ||
    entry.measuredWidth <= 0 ||
    entry.measuredHeight <= 0 ||
    entry.host.isDestroyed() ||
    entry.view.webContents.isDestroyed()
  ) {
    return;
  }
  const zoom = entry.host.webContents.getZoomFactor();
  entry.view.webContents.setZoomFactor(zoom);
  const [rawWidth, rawHeight] = hostContentSize(entry.host);
  const cssBounds = browserToastBounds({
    contentWidth: rawWidth / zoom,
    contentHeight: rawHeight / zoom,
    position: entry.position,
    boxWidth: entry.measuredWidth,
    boxHeight: entry.measuredHeight,
    ...(latestSync.dockHeightPx === undefined ? {} : { dockHeightPx: latestSync.dockHeightPx }),
    tooltipReserve: entry.tooltipReserve,
  });
  const dipBounds: Rectangle = {
    x: Math.floor(cssBounds.x * zoom),
    y: Math.floor(cssBounds.y * zoom),
    width: Math.max(1, Math.ceil((cssBounds.x + cssBounds.width) * zoom) - Math.floor(cssBounds.x * zoom)),
    height: Math.max(1, Math.ceil((cssBounds.y + cssBounds.height) * zoom) - Math.floor(cssBounds.y * zoom)),
  };
  const prev = entry.view.getBounds();
  if (
    prev.x !== dipBounds.x ||
    prev.y !== dipBounds.y ||
    prev.width !== dipBounds.width ||
    prev.height !== dipBounds.height
  ) {
    entry.view.setBounds(dipBounds);
  }
  if (!entry.visible) {
    rememberNonToastFocus();
    entry.visible = true;
    entry.view.setVisible(true);
  }
}

function flushEntryConfig(entry: BrowserToastEntry): void {
  if (entry.disposed || !entry.ready || entry.position === null || entry.view.webContents.isDestroyed()) return;
  const zoom = entry.host.webContents.getZoomFactor();
  entry.view.webContents.setZoomFactor(zoom);
  const [rawWidth, rawHeight] = hostContentSize(entry.host);
  const viewportWidth = Math.max(1, Math.round(rawWidth / zoom));
  const viewportHeight = Math.max(1, Math.round(rawHeight / zoom));
  if (!entry.visible && entry.items.length > 0) {
    entry.view.setBounds({
      x: 0,
      y: 0,
      width: Math.max(1, Math.min(rawWidth, Math.ceil(PROVISIONAL_WIDTH * zoom))),
      height: Math.max(1, Math.min(rawHeight, Math.ceil(PROVISIONAL_HEIGHT * zoom))),
    });
  }
  const payload: BrowserToastSurfaceConfig = {
    revision: entry.revision,
    position: entry.position,
    items: entry.items,
    viewportWidth,
    viewportHeight,
    ...(latestSync.dockHeightPx === undefined ? {} : { dockHeightPx: latestSync.dockHeightPx }),
    ...(latestSync.locale === undefined ? {} : { locale: latestSync.locale }),
  };
  entry.view.webContents.send(IPC.browserToastConfig, payload);
}

function createEntry(host: MainWindow): BrowserToastEntry {
  const initialUrl = toastOverlayUrl();
  const view = new WebContentsView({
    webPreferences: {
      preload: join(__dirname, 'browser-toast-preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      focusOnNavigation: false,
    },
  });
  view.setBackgroundColor('#00000000');
  view.setVisible(false);
  view.setBounds({ x: 0, y: 0, width: 1, height: 1 });
  observeBrowserOverlayOutsidePointer(view.webContents);

  const entry: BrowserToastEntry = {
    host,
    view,
    initialUrl,
    loading: false,
    ready: false,
    disposed: false,
    visible: false,
    position: null,
    items: [],
    revision: 0,
    measuredWidth: 0,
    measuredHeight: 0,
    tooltipReserve: false,
    leaveTimer: null,
  };
  entries.push(entry);
  syncRegisteredViews(host);

  view.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  view.webContents.on('will-navigate', (event, url) => {
    if (url === initialUrl) return;
    event.preventDefault();
  });
  view.webContents.once('destroyed', () => destroyEntry(entry));
  view.webContents.on('render-process-gone', () => destroyEntry(entry));
  return entry;
}

function loadEntry(entry: BrowserToastEntry): void {
  if (entry.loading || entry.disposed || entry.view.webContents.isDestroyed()) return;
  entry.loading = true;
  void entry.view.webContents.loadURL(entry.initialUrl).catch((error: unknown) => {
    log.error(`[kimi-desktop] browser toast surface failed to load: ${String(error)}`);
    destroyEntry(entry);
  });
}

function acquireEntryForPosition(host: MainWindow, position: BrowserToastPosition): BrowserToastEntry {
  const existing = entries.find((candidate) => !candidate.disposed && candidate.position === position);
  if (existing !== undefined) return existing;
  const idle = entries.find((candidate) => !candidate.disposed && candidate.position === null);
  if (idle !== undefined) {
    idle.position = position;
    loadEntry(idle);
    return idle;
  }
  const created = createEntry(host);
  created.position = position;
  loadEntry(created);
  return created;
}

function refreshActiveLayouts(): void {
  const host = liveHost();
  if (host === null) return;
  for (const entry of entries) {
    if (entry.disposed || entry.position === null) continue;
    if (entry.items.length > 0) {
      entry.revision = ++nextRevision;
      flushEntryConfig(entry);
    }
    if (entry.visible) applyEntryBounds(entry);
  }
}

export function attachBrowserToastWindow(win: MainWindow, warmUp: (create: () => void) => void = (create) => create()): void {
  if (hostWindow === win) return;
  if (hostWindow !== null) destroyBrowserToast();
  hostWindow = win;
  hostEpoch += 1;
  latestSync = { groups: [] };
  if (entries.length === 0) createEntry(win);
  warmUp(() => {
    if (hostWindow !== win || win.isDestroyed()) return;
    if (entries.length === 0) createEntry(win);
    for (const entry of entries.slice()) loadEntry(entry);
  });

  const trackHostFocus = (): void => {
    if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
      lastNonToastFocused = win.webContents;
    }
  };
  win.webContents.on('focus', trackHostFocus);
  win.webContents.on('zoom-changed', refreshActiveLayouts);
  win.webContents.on('did-start-navigation', (details) => {
    if (!details.isMainFrame || details.isSameDocument) return;
    hostEpoch += 1;
    latestSync = { groups: [] };
    for (const entry of entries.slice()) finishHideEntry(entry, true);
  });
  win.contentView.on('bounds-changed', refreshActiveLayouts);
  for (const event of RESIZE_EVENTS) {
    win.on(event as 'resize', refreshActiveLayouts);
  }
  win.once('closed', () => {
    if (hostWindow !== win) return;
    destroyBrowserToast();
  });
}

export function syncBrowserToast(payload: BrowserToastSync): void {
  const host = liveHost();
  if (host === null) return;
  rememberNonToastFocus();
  latestSync = payload;
  const activeGroups = new Map<BrowserToastPosition, BrowserToastItem[]>();
  for (const group of payload.groups) {
    if (group.items.length > 0) activeGroups.set(group.position, scopedItems(group.items));
  }

  for (const entry of entries.slice()) {
    if (entry.disposed || entry.position === null) continue;
    if (activeGroups.has(entry.position)) continue;
    entry.items = [];
    entry.revision = ++nextRevision;
    if (!entry.ready || !entry.visible || entry.view.webContents.isDestroyed()) {
      finishHideEntry(entry, true);
      continue;
    }
    flushEntryConfig(entry);
    clearLeaveTimer(entry);
    entry.leaveTimer = setTimeout(() => finishHideEntry(entry, true), LEAVE_FALLBACK_MS);
    entry.leaveTimer.unref?.();
  }

  for (const [position, items] of activeGroups) {
    const entry = acquireEntryForPosition(host, position);
    clearLeaveTimer(entry);
    entry.items = items;
    entry.revision = ++nextRevision;
    flushEntryConfig(entry);
  }
}

export function isBrowserToastSender(contents: WebContents): boolean {
  return isToastContents(contents);
}

export function markBrowserToastReady(contents: WebContents): void {
  const entry = entries.find((candidate) => !candidate.disposed && candidate.view.webContents === contents);
  if (entry === undefined) return;
  entry.ready = true;
  if (entry.position !== null) flushEntryConfig(entry);
}

export function showBrowserToastMeasured(contents: WebContents, measured: BrowserToastMeasured): void {
  const entry = entries.find((candidate) => !candidate.disposed && candidate.view.webContents === contents);
  if (entry === undefined || entry.position === null || measured.revision < entry.revision) return;
  if (measured.width <= 0 || measured.height <= 0) {
    if (entry.items.length === 0) finishHideEntry(entry);
    return;
  }
  if (entry.items.length === 0 && !entry.visible) return;
  entry.measuredWidth = measured.width;
  entry.measuredHeight = measured.height;
  entry.tooltipReserve = measured.tooltipReserve === true;
  applyEntryBounds(entry);
}

export function forwardBrowserToastEvent(contents: WebContents, payload: BrowserToastEvent): void {
  if (!isBrowserToastSender(contents)) return;
  const host = liveHost();
  if (host === null || host.webContents.isDestroyed()) return;
  const prefix = epochPrefix();
  const unscopedKey = payload.key.startsWith(prefix)
    ? payload.key.slice(prefix.length)
    : payload.key.includes(':')
      ? null
      : payload.key;
  if (unscopedKey === null || unscopedKey.length === 0) return;
  host.webContents.send(
    IPC.browserToastEvent,
    payload.type === 'close'
      ? { type: 'close', key: unscopedKey }
      : { type: 'action', key: unscopedKey, actionIndex: payload.actionIndex },
  );
}

export function destroyBrowserToast(): void {
  latestSync = { groups: [] };
  lastNonToastFocused = null;
  for (const entry of entries.slice()) destroyEntry(entry);
  hostWindow = null;
}

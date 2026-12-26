import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { app, BaseWindow, ipcMain, type Rectangle, type WebContentsView } from 'electron';

import type { ModelSelectMenuPayload } from '../../../src/renderer/core/modelSelectMenu';
import type { BrowserState } from '../../../src/shared/browser';
import type { BrowserAnnotationDetails } from '../../../src/shared/browser-annotation-details';
import type { BrowserControlConfig, BrowserControlSurface } from '../../../src/shared/browser-control';
import type { BrowserOverlayShown } from '../../../src/shared/browser-overlay';
import type { BrowserToastEvent, BrowserToastMeasured } from '../../../src/shared/browser-toast';
import { attachBrowserAnnotationWindow } from '../../../src/main/browser/browser-annotations';
import { setBrowserControls } from '../../../src/main/browser/browser-control';
import { attachBrowserOverlayWindow, destroyBrowserOverlay } from '../../../src/main/browser/browser-overlay';
import { attachBrowserToastWindow, destroyBrowserToast } from '../../../src/main/browser/browser-toast';
import {
  attachBrowserWindow,
  destroyBrowserView,
  isBrowserOccluded,
  isBrowserOcclusionCapturingFocus,
  keepBrowserPageRendering,
} from '../../../src/main/browser/browser-view';
import { registerBrowserIpc } from '../../../src/main/ipc/handlers/browserIpc';
import {
  createMainWindow,
  focusMainRendererOnWindowFocus,
  setMainWindow,
  type MainWindow,
} from '../../../src/main/window/main-window';
import type { HostInspectorSnapshot, HostSurfaceKind } from './window-view-stack-e2e-host-app';

const bundleDir = process.argv[2]!;
const serverOrigin = process.argv[3]!;

app.setPath('userData', mkdtempSync(path.join(tmpdir(), 'kimi-view-stack-e2e-')));
if (process.platform === 'darwin') app.setActivationPolicy('prohibited');
app.on('window-all-closed', () => {});

const signals = new EventEmitter();
signals.setMaxListeners(100);

let latestOverlayShown: BrowserOverlayShown | null = null;
let latestControlSurface: BrowserControlSurface | null = null;

ipcMain.on('e2e:overlay-shown', (_event, payload: BrowserOverlayShown) => {
  latestOverlayShown = payload;
  signals.emit('overlay-shown', payload);
});

ipcMain.on('e2e:control-surface', (_event, payload: BrowserControlSurface | null) => {
  latestControlSurface = payload;
  signals.emit('control-surface', payload);
});

function waitForSignal<T>(eventName: string, predicate: (payload: T) => boolean): Promise<T> {
  return new Promise<T>((resolve) => {
    const handler = (payload: T): void => {
      if (predicate(payload)) {
        signals.removeListener(eventName, handler);
        resolve(payload);
      }
    };
    signals.on(eventName, handler);
  });
}

function showQuiet(win: MainWindow): void {
  win.setOpacity(0);
  win.setIgnoreMouseEvents(true);
  win.setSkipTaskbar(true);
  win.showInactive();
  win.setPosition(process.platform === 'win32' ? 0 : -32000, process.platform === 'win32' ? 0 : -32000);
}

function containsPoint(rect: Rectangle, x: number, y: number): boolean {
  return x >= rect.x && y >= rect.y && x < rect.x + rect.width && y < rect.y + rect.height;
}

function rectCenter(rect: Rectangle): { x: number; y: number } {
  return {
    x: rect.x + Math.floor(rect.width / 2),
    y: rect.y + Math.floor(rect.height / 2),
  };
}

function intersectRects(a: Rectangle, b: Rectangle): Rectangle | null {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const right = Math.min(a.x + a.width, b.x + b.width);
  const bottom = Math.min(a.y + a.height, b.y + b.height);
  if (right <= x || bottom <= y) return null;
  return { x, y, width: right - x, height: bottom - y };
}

function cssRectToDip(rect: Rectangle, zoom: number): Rectangle {
  const x = Math.round(rect.x * zoom);
  const y = Math.round(rect.y * zoom);
  const right = Math.round((rect.x + rect.width) * zoom);
  const bottom = Math.round((rect.y + rect.height) * zoom);
  return {
    x,
    y,
    width: Math.max(1, right - x),
    height: Math.max(1, bottom - y),
  };
}

function classifyView(win: MainWindow, view: WebContentsView): string {
  if (view === win.hostView) return 'host';
  const url = !view.webContents.isDestroyed() ? view.webContents.getURL() : '';
  if (url.includes('surface=toast')) return 'toast';
  if (url.includes('/browser-overlay.html')) return 'overlay';
  if (url.includes('/browser-control.html')) return 'control';
  if (url.includes('/page-fg')) return 'page:tab-fg';
  if (url.includes('/page-bg')) return 'page:tab-bg';
  if (url.includes('/page-unseen')) return 'page:tab-unseen';
  return `unknown:${url}`;
}

function resolveCompositeInteractiveTopAt(
  win: MainWindow,
  snapshot: HostInspectorSnapshot,
  dipX: number,
  dipY: number,
  zoom: number,
): string {
  const children = win.contentView.children as WebContentsView[];
  for (let i = children.length - 1; i >= 0; i--) {
    const child = children[i]!;
    if (!child.getVisible() || !containsPoint(child.getBounds(), dipX, dipY)) continue;
    const role = classifyView(win, child);
    if (role !== 'host') return role;
    const cssX = dipX / zoom;
    const cssY = dipY / zoom;
    if (
      snapshot.submenuRect !== null &&
      containsPoint(snapshot.submenuRect, cssX, cssY) &&
      snapshot.submenuHit !== null &&
      !snapshot.submenuHit.clippedByAppMask
    ) {
      return `host:${snapshot.submenuHit.role}`;
    }
    if (
      snapshot.primaryTargetRect !== null &&
      snapshot.primaryTargetRole !== null &&
      containsPoint(snapshot.primaryTargetRect, cssX, cssY)
    ) {
      return `host:${snapshot.primaryTargetRole}`;
    }
    if (snapshot.parentRect !== null && containsPoint(snapshot.parentRect, cssX, cssY)) {
      return 'host:parent-surface';
    }
    return 'host:backdrop';
  }
  return 'none';
}

function resolveCompositeVisualPixelOwnerAt(
  win: MainWindow,
  snapshot: HostInspectorSnapshot,
  dipX: number,
  dipY: number,
  zoom: number,
): string {
  const children = win.contentView.children as WebContentsView[];
  for (let i = children.length - 1; i >= 0; i--) {
    const child = children[i]!;
    if (!child.getVisible() || !containsPoint(child.getBounds(), dipX, dipY)) continue;
    const role = classifyView(win, child);
    if (role !== 'host') return role;
    const cssX = dipX / zoom;
    const cssY = dipY / zoom;
    if (
      snapshot.submenuRect !== null &&
      containsPoint(snapshot.submenuRect, cssX, cssY) &&
      snapshot.submenuHit !== null &&
      !snapshot.submenuHit.clippedByAppMask
    ) {
      return `host:${snapshot.submenuHit.role}`;
    }
    if (
      snapshot.primaryTargetRect !== null &&
      snapshot.primaryTargetRole !== null &&
      containsPoint(snapshot.primaryTargetRect, cssX, cssY)
    ) {
      return `host:${snapshot.primaryTargetRole}`;
    }
    if (snapshot.parentRect !== null && containsPoint(snapshot.parentRect, cssX, cssY)) {
      return 'host:parent-surface';
    }
    if (
      snapshot.hasSeeThroughClass &&
      snapshot.appHasMaskImage &&
      snapshot.holeRect !== null &&
      containsPoint(snapshot.holeRect, cssX, cssY)
    ) {
      continue;
    }
    return 'host:app';
  }
  return 'none';
}

function findBackgroundWindow(mainWin: MainWindow): BaseWindow | null {
  return BaseWindow.getAllWindows().find((candidate) => candidate !== mainWin && !candidate.isDestroyed()) ?? null;
}

const CONTROL_LABELS: BrowserControlConfig['labels'] = {
  running: 'Agent is in control',
  elapsed: '{time}',
  takeover: 'Take over',
  takeoverHint: 'Click to take over',
  pointer: 'Agent',
  typing: 'Typing',
  key: 'Pressing keys',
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
};

const ANNOTATION_LABELS: BrowserAnnotationDetails['labels'] = {
  annotation: 'Annotation',
  classes: 'Classes',
  geometry: 'Geometry',
  semantics: 'Semantics',
  data: 'Data',
  source: 'Source',
  pageTitle: 'Page title',
  url: 'URL',
  capturedAt: 'Captured at',
  viewport: 'Viewport',
  width: 'Width',
  height: 'Height',
  zoom: 'Zoom',
  pixelRatio: 'Pixel ratio',
  size: 'Size',
  position: 'Position',
  copy: 'Copy',
  insert: 'Insert',
  more: 'More',
  less: 'Less',
  items: 'items',
  item: 'item',
  base: 'Base',
  interaction: 'Interaction',
  responsive: 'Responsive',
  theme: 'Theme',
  truncated: 'Truncated',
  copied: 'Copied',
  copyFailed: 'Copy failed',
};

function buildAnnotationDetails(pageUrl: string): BrowserAnnotationDetails {
  return {
    locale: 'en-US',
    labels: ANNOTATION_LABELS,
    capture: {
      version: 1,
      id: 'bc_stack_e2e_1',
      ordinal: 1,
      label: 'Submit button',
      capturedAt: '2026-12-19T10:00:00.000Z',
      page: { url: pageUrl, title: 'Foreground Page' },
      target: {
        kind: 'element',
        tagName: 'button',
        role: 'button',
        accessibleName: 'Submit',
        text: 'Submit',
        bounds: { x: 320, y: 140, width: 120, height: 36 },
      },
      viewport: {
        width: 700,
        height: 520,
        scrollX: 0,
        scrollY: 0,
        zoomFactor: 1,
        devicePixelRatio: 2,
      },
    },
  };
}

function buildModelSelectPayload(): ModelSelectMenuPayload {
  const model = {
    id: 'kimi-k2',
    provider: 'kimi',
    model: 'kimi-k2',
    displayName: 'Kimi K2',
    maxContextSize: 262144,
    supportEfforts: ['low', 'medium', 'high'],
    defaultEffort: 'medium',
  };
  return {
    models: [model],
    recentModels: [model],
    providerModels: [model],
    providers: [{ id: 'kimi', label: 'Kimi' }],
    activeProvider: 'kimi',
    activeProviderLabel: 'Kimi',
    currentModelId: 'kimi-k2',
    currentEffort: 'medium',
    options: [
      {
        id: 'thinking',
        label: 'Extended thinking',
        placement: 'top',
        selected: true,
      },
    ],
  };
}

const WINDOW_ENVIRONMENTS = [
  'normal-zoom-100',
  'zoomed-125',
  'narrow-chat-wide-browser',
  'lent-capture-restored',
] as const;

const PAGE_MODES = [
  'parked-unseen',
  'single-desktop-page',
  'multi-tab-device-emulation',
] as const;

const CONTROL_STATES = ['control-idle', 'control-running'] as const;

const HOST_SURFACES: readonly HostSurfaceKind[] = [
  'host-clean',
  'host-top-right-warning-toast',
  'host-browser-ref-tooltip',
  'host-hover-card-tooltip-bubble',
  'host-table-context-parent',
  'host-table-context-submenu',
  'host-file-context-flipped-submenu',
  'host-teleport-popover-select',
  'host-modal-dialog',
  'host-modal-with-nested-flyout',
];

const MENU_SURFACES = [
  'none',
  'toolbar-zoom-menu',
  'address-suggestions-menu',
  'site-permissions-choices-menu',
  'device-toolbar-flip-menu',
  'panel-tab-and-downloads-menu',
  'composer-model-select-menu',
  'anchored-popover-dialog',
  'anchored-annotation-dialog',
  'viewport-bounded-modal-dialog',
  'full-window-global-confirm-dialog',
] as const;

const WINDOW_SIZE = { width: 1280, height: 820 };

function panelBoundsForEnv(windowEnv: (typeof WINDOW_ENVIRONMENTS)[number]): Rectangle {
  if (windowEnv === 'narrow-chat-wide-browser') {
    return { x: 180, y: 56, width: 820, height: 540 };
  }
  if (windowEnv === 'zoomed-125') {
    return { x: 260, y: 56, width: 700, height: 520 };
  }
  return { x: 320, y: 56, width: 700, height: 540 };
}

function isNativeOverlayMenuSurface(surface: (typeof MENU_SURFACES)[number]): boolean {
  return (
    surface === 'toolbar-zoom-menu' ||
    surface === 'address-suggestions-menu' ||
    surface === 'site-permissions-choices-menu' ||
    surface === 'device-toolbar-flip-menu' ||
    surface === 'panel-tab-and-downloads-menu' ||
    surface === 'composer-model-select-menu'
  );
}

interface OverlayActionEvent {
  itemId: string;
  modelAction?: { type: string };
}

interface OverlayDialogActionEvent {
  value?: string;
}

async function run(): Promise<void> {
  const startedAt = Date.now();
  await app.whenReady();
  registerBrowserIpc();
  ipcMain.on('kimi:browser-overlay-hidden', (_event, payload: unknown) => {
    signals.emit('overlay-hidden', payload);
  });
  ipcMain.on('kimi:browser-toast-measured', (_event, payload: BrowserToastMeasured) => {
    signals.emit('toast-measured', payload);
  });

  const win = createMainWindow(
    {
      ...WINDOW_SIZE,
      show: false,
      enableLargerThanScreen: true,
      frame: false,
      backgroundColor: '#00000000',
    },
    {
      preload: path.join(bundleDir, 'preload.cjs'),
      additionalArguments: ['--kimi-native-overlay-host'],
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  );
  setMainWindow(win);
  showQuiet(win);
  win.setContentSize(WINDOW_SIZE.width, WINDOW_SIZE.height);
  assert.deepEqual(win.getContentSize(), [WINDOW_SIZE.width, WINDOW_SIZE.height], 'the layout needs its full window size, also on a smaller screen');
  focusMainRendererOnWindowFocus(win, isBrowserOcclusionCapturingFocus);
  attachBrowserWindow(win);
  attachBrowserAnnotationWindow(win);
  attachBrowserToastWindow(win);
  attachBrowserOverlayWindow(win);

  const overlayReadyPromise = new Promise<void>((resolve) => {
    ipcMain.once('kimi:browser-overlay-ready', () => resolve());
  });
  const toastReadyPromise = new Promise<void>((resolve) => {
    ipcMain.once('kimi:browser-toast-ready', () => resolve());
  });
  await Promise.all([
    win.loadURL(`${serverOrigin}host.html`),
    overlayReadyPromise,
    toastReadyPromise,
  ]);

  const mountedView = (role: 'overlay' | 'toast'): WebContentsView | undefined =>
    (win.contentView.children as WebContentsView[]).find((child) => classifyView(win, child) === role);
  const callBridge = (code: string): Promise<unknown> => win.webContents.executeJavaScript(`void window.kimiDesktop.${code}`, true);
  assert.equal(mountedView('overlay'), undefined, 'the overlay page must stay out of the window until its first use');
  assert.equal(mountedView('toast'), undefined, 'the toast page must stay out of the window until its first use');
  const firstMenuShown = waitForSignal<BrowserOverlayShown>('overlay-shown', () => true);
  await callBridge(`browserOverlayOpenMenu({ menuId: 'first-use', anchor: { x: 400, y: 40, width: 32, height: 32 }, items: [{ kind: 'item', id: 'first', label: 'First' }] })`);
  await firstMenuShown;
  const firstMenuHidden = waitForSignal('overlay-hidden', () => true);
  await callBridge(`browserOverlayCloseMenu('first-use')`);
  await firstMenuHidden;
  const firstToastShown = waitForSignal<BrowserToastMeasured>('toast-measured', (m) => m.width > 0);
  await callBridge(`browserToastSync({ groups: [{ position: 'top-right', items: [{ key: 'first-use', title: 'First', duration: 0 }] }] })`);
  await firstToastShown;
  const firstToastHidden = waitForSignal<BrowserToastMeasured>('toast-measured', (m) => m.width === 0);
  await callBridge(`browserToastSync({ groups: [] })`);
  await firstToastHidden;

  const overlayView = mountedView('overlay');
  const toastView = mountedView('toast');
  assert.ok(overlayView, 'Expected native browser overlay WebContentsView to be mounted');
  assert.ok(toastView, 'Expected surface-scoped browser toast WebContentsView to be mounted');

  let overlayRemoveCount = 0;
  let toastRemoveCount = 0;
  const originalRemoveChildView = win.contentView.removeChildView.bind(win.contentView);
  win.contentView.removeChildView = (child) => {
    if (child === overlayView) overlayRemoveCount += 1;
    if (child === toastView) toastRemoveCount += 1;
    originalRemoveChildView(child);
  };

  let overlayFocusCalls = 0;
  const originalOverlayFocus = overlayView.webContents.focus.bind(overlayView.webContents);
  overlayView.webContents.focus = () => {
    overlayFocusCalls += 1;
    originalOverlayFocus();
  };

  let toastFocusCalls = 0;
  const originalToastFocus = toastView.webContents.focus.bind(toastView.webContents);
  toastView.webContents.focus = () => {
    toastFocusCalls += 1;
    originalToastFocus();
  };

  const hostEval = <T = unknown>(code: string): Promise<T> =>
    win.webContents.executeJavaScript(code, true) as Promise<T>;
  const overlayEval = <T = unknown>(code: string): Promise<T> =>
    overlayView.webContents.executeJavaScript(code, true) as Promise<T>;
  const toastEval = <T = unknown>(code: string): Promise<T> =>
    toastView.webContents.executeJavaScript(code, true) as Promise<T>;

  const counts = {
    totalCells: 0,
    byWindowEnv: {} as Record<string, number>,
    byPageMode: {} as Record<string, number>,
    byControlState: {} as Record<string, number>,
    byHostSurface: {} as Record<string, number>,
    byMenuSurface: {} as Record<string, number>,
    submenuCollapseReopenChecks: 0,
    seeThroughMaskEscapeChecks: 0,
    externalMenuNonOcclusionChecks: 0,
    tooltipFocusPreservationChecks: 0,
    toastFocusPreservationChecks: 0,
    toastNativePagePassthroughChecks: 0,
    toastActionRoundTrips: 0,
    actionRoundTrips: 0,
    preserveFocusChecks: 0,
    flippedPlacements: 0,
    modelFlyoutLayouts: 0,
  };

  let activeMenuKind: 'none' | 'menu' | 'dialog' = 'none';
  let activeMenuId = '';

  let externalFlagState = false;

  async function closeActiveOverlayToNone(): Promise<void> {
    if (activeMenuKind === 'none') {
      if (externalFlagState) {
        externalFlagState = false;
        await hostEval(`window.__hostHarness.setExternalNativeMenuOpen(false)`);
      }
      return;
    }
    if (!overlayView!.getVisible()) {
      if (externalFlagState) {
        externalFlagState = false;
        await hostEval(`window.__hostHarness.setExternalNativeMenuOpen(false)`);
      }
      activeMenuKind = 'none';
      activeMenuId = '';
      return;
    }
    const waitHidden = waitForSignal('overlay-hidden', () => true);
    externalFlagState = false;
    if (activeMenuKind === 'dialog') {
      await hostEval(`(async () => {
        await window.__hostHarness.setExternalNativeMenuOpen(false);
        window.kimiDesktop.browserOverlayCloseDialog(${JSON.stringify(activeMenuId)});
      })()`);
    } else {
      await hostEval(`(async () => {
        await window.__hostHarness.setExternalNativeMenuOpen(false);
        window.kimiDesktop.browserOverlayCloseMenu(${JSON.stringify(activeMenuId)});
      })()`);
    }
    await waitHidden;
    activeMenuKind = 'none';
    activeMenuId = '';
  }

  async function applyMenuSurface(
    surface: (typeof MENU_SURFACES)[number],
    activeTabId: string,
    fgPageBounds: Rectangle | null,
    verifyRoundTrip: boolean,
  ): Promise<{ receipt?: BrowserOverlayShown; boundary?: Rectangle }> {
    if (surface === 'none') {
      await closeActiveOverlayToNone();
      return {};
    }

    const isExternalMenu = isNativeOverlayMenuSurface(surface);
    externalFlagState = isExternalMenu;
    const runWithExternalFlag = (stmt: string): Promise<unknown> =>
      hostEval(`(async () => {
        await window.__hostHarness.setExternalNativeMenuOpen(${isExternalMenu});
        ${stmt};
      })()`);

    const zoom = win.webContents.getZoomFactor();
    const overlapAnchor = fgPageBounds
      ? {
          x: Math.round((fgPageBounds.x + 20) / zoom),
          y: Math.round((fgPageBounds.y + 16) / zoom),
          width: 120,
          height: 32,
        }
      : { x: 420, y: 80, width: 120, height: 32 };

    if (surface === 'toolbar-zoom-menu') {
      const targetId = (latestOverlayShown?.requestId ?? 0) + 1;
      const shown = waitForSignal<BrowserOverlayShown>('overlay-shown', (p) => p.requestId >= targetId);
      activeMenuKind = 'menu';
      activeMenuId = `browser.toolbar.${activeTabId}`;
      await runWithExternalFlag(`window.kimiDesktop.browserOverlayOpenMenu(${JSON.stringify({
        menuId: activeMenuId,
        anchor: overlapAnchor,
        placement: 'bottom-end',
        width: 240,
        autoWidth: true,
        items: [
          { kind: 'item', id: 'find', label: 'Find in page', icon: 'search' },
          { kind: 'separator' },
          {
            kind: 'zoom',
            id: 'zoom',
            label: 'Zoom',
            icon: 'zoom-scan',
            value: '100%',
            decreaseAction: 'zoom-out',
            decreaseLabel: 'Zoom out',
            increaseAction: 'zoom-in',
            increaseLabel: 'Zoom in',
            resetAction: 'zoom-reset',
            resetLabel: 'Reset zoom',
          },
        ],
      })})`);
      const receipt = await shown;
      if (verifyRoundTrip) {
        const nextCount = (await hostEval<number>(`window.__overlayActions.length`)) + 1;
        const deliveredPromise = hostEval<OverlayActionEvent>(`window.__waitOverlayAction(${nextCount})`);
        await overlayEval(`window.kimiBrowserOverlay.activate({ requestId: ${receipt.requestId}, itemId: 'zoom-in' })`);
        const delivered = await deliveredPromise;
        assert.equal(delivered.itemId, 'zoom-in', 'Toolbar zoom action did not reach host renderer');
        counts.actionRoundTrips += 1;
      }
      return { receipt };
    }

    if (surface === 'address-suggestions-menu') {
      const focusBefore = overlayFocusCalls;
      const targetId = (latestOverlayShown?.requestId ?? 0) + 1;
      const shown1 = waitForSignal<BrowserOverlayShown>('overlay-shown', (p) => p.requestId >= targetId);
      activeMenuKind = 'menu';
      activeMenuId = `browser.address.${activeTabId}`;
      const addressAnchor = { ...overlapAnchor, width: 380 };
      await runWithExternalFlag(`window.kimiDesktop.browserOverlayOpenMenu(${JSON.stringify({
        menuId: activeMenuId,
        anchor: addressAnchor,
        placement: 'bottom-start',
        width: 380,
        preserveFocus: true,
        query: 'exam',
        items: [
          { kind: 'item', id: 'sug-1', label: 'https://example.com/docs', description: 'Docs', selected: true, labelRanges: [{ start: 8, end: 12 }] },
          { kind: 'item', id: 'sug-2', label: 'https://example.com/api', description: 'API' },
          { kind: 'item', id: 'sug-3', label: 'https://example.com/pricing', description: 'Pricing' },
          { kind: 'item', id: 'sug-4', label: 'https://example.com/blog', description: 'Blog' },
        ],
      })})`);
      const firstReceipt = await shown1;

      const shown2 = waitForSignal<BrowserOverlayShown>('overlay-shown', (p) => p.requestId === firstReceipt.requestId);
      await runWithExternalFlag(`window.kimiDesktop.browserOverlayOpenMenu(${JSON.stringify({
        menuId: activeMenuId,
        anchor: addressAnchor,
        placement: 'bottom-start',
        width: 380,
        preserveFocus: true,
        refresh: true,
        query: 'example/d',
        items: [
          { kind: 'item', id: 'sug-1', label: 'https://example.com/docs', description: 'Docs', selected: true },
        ],
      })})`);
      const refreshedReceipt = await shown2;
      assert.equal(overlayFocusCalls, focusBefore, 'preserveFocus address menu stole focus');
      counts.preserveFocusChecks += 1;
      return { receipt: refreshedReceipt };
    }

    if (surface === 'site-permissions-choices-menu') {
      const targetId = (latestOverlayShown?.requestId ?? 0) + 1;
      const shown = waitForSignal<BrowserOverlayShown>('overlay-shown', (p) => p.requestId >= targetId);
      activeMenuKind = 'menu';
      activeMenuId = `browser.site.${activeTabId}`;
      await runWithExternalFlag(`window.kimiDesktop.browserOverlayOpenMenu(${JSON.stringify({
        menuId: activeMenuId,
        anchor: overlapAnchor,
        placement: 'bottom-start',
        width: 280,
        items: [
          { kind: 'section', id: 'sec-perm', label: 'Permissions' },
          {
            kind: 'choices',
            id: 'location',
            label: 'Location',
            value: 'ask',
            options: [
              { id: 'ask', label: 'Ask' },
              { id: 'allow', label: 'Allow' },
              { id: 'block', label: 'Block' },
            ],
            notice: { message: 'System permission active', linkLabel: 'Open Settings', action: 'open-sys' },
          },
          { kind: 'note', id: 'site-note', label: 'Saved per site origin', size: 'xs' },
        ],
      })})`);
      const receipt = await shown;
      if (verifyRoundTrip) {
        const nextCount = (await hostEval<number>(`window.__overlayActions.length`)) + 1;
        const deliveredPromise = hostEval<OverlayActionEvent>(`window.__waitOverlayAction(${nextCount})`);
        await overlayEval(`window.kimiBrowserOverlay.activate({ requestId: ${receipt.requestId}, itemId: 'allow' })`);
        const delivered = await deliveredPromise;
        assert.equal(delivered.itemId, 'allow', 'Site permission choice action did not reach host renderer');
        counts.actionRoundTrips += 1;
      }
      return { receipt };
    }

    if (surface === 'device-toolbar-flip-menu') {
      const [winWidth = 1280, winHeight = 820] = win.getContentSize();
      const contentWidth = Math.floor(winWidth / zoom);
      const contentHeight = Math.floor(winHeight / zoom);
      const bottomEdgeAnchor = {
        x: Math.min(overlapAnchor.x, contentWidth - 260),
        y: contentHeight - 36,
        width: 140,
        height: 28,
      };
      const targetId = (latestOverlayShown?.requestId ?? 0) + 1;
      const shown = waitForSignal<BrowserOverlayShown>('overlay-shown', (p) => p.requestId >= targetId);
      activeMenuKind = 'menu';
      activeMenuId = `browser.device.${activeTabId}`;
      await runWithExternalFlag(`window.kimiDesktop.browserOverlayOpenMenu(${JSON.stringify({
        menuId: activeMenuId,
        anchor: bottomEdgeAnchor,
        placement: 'bottom-start',
        width: 220,
        items: [
          { kind: 'item', id: 'responsive', label: 'Responsive', selected: true },
          { kind: 'item', id: 'iphone-14-pro', label: 'iPhone 14 Pro' },
          { kind: 'item', id: 'iphone-se', label: 'iPhone SE' },
          { kind: 'item', id: 'pixel-7', label: 'Pixel 7' },
        ],
      })})`);
      const receipt = await shown;
      assert.equal(receipt.placement, 'top-start', 'Bottom-edge device menu did not flip upward to top-start');
      counts.flippedPlacements += 1;
      return { receipt };
    }

    if (surface === 'panel-tab-and-downloads-menu') {
      const targetId = (latestOverlayShown?.requestId ?? 0) + 1;
      const shown = waitForSignal<BrowserOverlayShown>('overlay-shown', (p) => p.requestId >= targetId);
      activeMenuKind = 'menu';
      activeMenuId = 'panel.downloads.and.tab';
      await runWithExternalFlag(`window.kimiDesktop.browserOverlayOpenMenu(${JSON.stringify({
        menuId: activeMenuId,
        anchor: overlapAnchor,
        placement: 'bottom-end',
        width: 300,
        items: [
          {
            kind: 'item',
            id: 'dl-1',
            label: 'archive.tar.gz',
            progress: { label: '64% · 12.8 MB', value: 0.64 },
            actions: [
              { id: 'show-in-folder', label: 'Show in folder', icon: 'folder', keepOpen: true },
            ],
          },
          { kind: 'separator' },
          { kind: 'item', id: 'close-other-tabs', label: 'Close other tabs', danger: true },
        ],
      })})`);
      const receipt = await shown;
      return { receipt };
    }

    if (surface === 'composer-model-select-menu') {
      const [, winHeight = 820] = win.getContentSize();
      const composerAnchor = {
        x: overlapAnchor.x + 120,
        y: Math.min(Math.floor(winHeight / zoom) - 48, 560),
        width: 160,
        height: 30,
      };
      const targetId = (latestOverlayShown?.requestId ?? 0) + 1;
      const shown = waitForSignal<BrowserOverlayShown>('overlay-shown', (p) => p.requestId >= targetId);
      activeMenuKind = 'menu';
      activeMenuId = 'composer.model.picker';
      await runWithExternalFlag(`window.kimiDesktop.browserOverlayOpenMenu(${JSON.stringify({
        menuId: activeMenuId,
        anchor: composerAnchor,
        placement: 'top-end',
        items: [],
        modelMenu: buildModelSelectPayload(),
      })})`);
      const receipt = await shown;
      assert.equal(receipt.placement, 'top-end', 'Model select menu must use top-end placement');
      assert.ok(receipt.menuOffset && receipt.menuFrame, 'Model select menu must report flyout offset and frame');
      if (verifyRoundTrip) {
        const nextCount = (await hostEval<number>(`window.__overlayActions.length`)) + 1;
        const deliveredPromise = hostEval<OverlayActionEvent>(`window.__waitOverlayAction(${nextCount})`);
        await overlayEval(`window.kimiBrowserOverlay.activate({ requestId: ${receipt.requestId}, itemId: 'model-menu', modelAction: { type: 'select-effort', effort: 'high' } })`);
        const delivered = await deliveredPromise;
        assert.equal(delivered.modelAction?.type, 'select-effort', 'Model select action did not reach host renderer');
        counts.actionRoundTrips += 1;
      }
      counts.modelFlyoutLayouts += 1;
      return { receipt };
    }

    if (surface === 'anchored-popover-dialog') {
      const targetId = (latestOverlayShown?.requestId ?? 0) + 1;
      const shown = waitForSignal<BrowserOverlayShown>('overlay-shown', (p) => p.requestId >= targetId);
      activeMenuKind = 'dialog';
      activeMenuId = 'browser.anchored.popover';
      await runWithExternalFlag(`window.kimiDesktop.browserOverlayOpenDialog(${JSON.stringify({
        dialogId: activeMenuId,
        title: 'Clear site cookies?',
        message: 'This signs you out of the current site.',
        confirmLabel: 'Clear',
        cancelLabel: 'Cancel',
        closeLabel: 'Close',
        variant: 'danger',
        anchor: fgPageBounds
          ? { x: fgPageBounds.x + 24, y: fgPageBounds.y + 20, width: 100, height: 32 }
          : { x: 420, y: 120, width: 100, height: 32 },
      })})`);
      const receipt = await shown;
      return { receipt };
    }

    if (surface === 'anchored-annotation-dialog') {
      const targetId = (latestOverlayShown?.requestId ?? 0) + 1;
      const shown = waitForSignal<BrowserOverlayShown>('overlay-shown', (p) => p.requestId >= targetId);
      activeMenuKind = 'dialog';
      activeMenuId = 'browser.annotation.card';
      await runWithExternalFlag(`window.kimiDesktop.browserOverlayOpenDialog(${JSON.stringify({
        dialogId: activeMenuId,
        title: 'Captured Element',
        confirmLabel: 'Add to chat',
        cancelLabel: 'Cancel',
        closeLabel: 'Close',
        variant: 'primary',
        anchor: fgPageBounds
          ? { x: fgPageBounds.x + 28, y: fgPageBounds.y + 24, width: 96, height: 32 }
          : { x: 440, y: 140, width: 96, height: 32 },
        annotation: buildAnnotationDetails(`${serverOrigin}page-fg`),
        input: { label: 'Note', value: 'Fix button alignment', placeholder: 'Describe issue' },
      })})`);
      const receipt = await shown;
      return { receipt };
    }

    if (surface === 'viewport-bounded-modal-dialog') {
      const targetId = (latestOverlayShown?.requestId ?? 0) + 1;
      const shown = waitForSignal<BrowserOverlayShown>('overlay-shown', (p) => p.requestId >= targetId);
      activeMenuKind = 'dialog';
      activeMenuId = 'browser.page.confirm.dialog';
      const boundary: Rectangle = fgPageBounds ?? { x: 260, y: 56, width: 700, height: 520 };
      await runWithExternalFlag(`window.kimiDesktop.browserOverlayOpenDialog(${JSON.stringify({
        dialogId: activeMenuId,
        title: 'Confirm navigation',
        message: 'Changes you made may not be saved.',
        confirmLabel: 'Leave',
        cancelLabel: 'Stay',
        closeLabel: 'Close',
        boundary,
        viewport: { width: 1280, height: 820 },
        input: { label: 'Tab title', value: 'Docs', singleLine: true },
        checkbox: { label: 'Remember decision', checked: false },
        agent: { label: 'Agent in control', hint: 'You can answer directly' },
      })})`);
      const receipt = await shown;
      if (verifyRoundTrip) {
        const nextDialogs = (await hostEval<number>(`window.__overlayDialogActions.length`)) + 1;
        const dialogPromise = hostEval<OverlayDialogActionEvent>(`window.__waitOverlayDialogAction(${nextDialogs})`);
        await overlayEval(`window.kimiBrowserOverlay.submitForm({ requestId: ${receipt.requestId}, action: 'confirm', value: 'Docs Updated', checked: true })`);
        const dialogDelivered = await dialogPromise;
        assert.equal(dialogDelivered.value, 'Docs Updated', 'Modal overlay form submission did not reach host renderer');
        counts.actionRoundTrips += 1;
      }
      return { receipt, boundary };
    }

    const targetId = (latestOverlayShown?.requestId ?? 0) + 1;
    const shown = waitForSignal<BrowserOverlayShown>('overlay-shown', (p) => p.requestId >= targetId);
    activeMenuKind = 'dialog';
    activeMenuId = 'global.restart.confirm';
    await runWithExternalFlag(`window.kimiDesktop.browserOverlayOpenDialog(${JSON.stringify({
      dialogId: activeMenuId,
      title: 'Restart application?',
      message: 'Active browser tabs will be restored on relaunch.',
      confirmLabel: 'Restart',
      cancelLabel: 'Cancel',
      closeLabel: 'Close',
      variant: 'danger',
    })})`);
    const receipt = await shown;
    return { receipt };
  }

  for (const windowEnv of WINDOW_ENVIRONMENTS) {
    showQuiet(win);
    const targetZoom = windowEnv === 'zoomed-125' ? 1.25 : 1;
    win.webContents.setZoomFactor(targetZoom);
    await hostEval(`window.kimiE2eSetZoom(${targetZoom})`);
    const activeZoom = win.webContents.getZoomFactor();
    const panelBounds = panelBoundsForEnv(windowEnv);

    for (const pageMode of PAGE_MODES) {
      const sessionId = `sess-${windowEnv}-${pageMode}`;
      await closeActiveOverlayToNone();
      const waitCleanToast = toastView.getVisible()
        ? waitForSignal<BrowserToastMeasured>('toast-measured', (m) => m.width === 0)
        : Promise.resolve(null);
      await hostEval(`window.__hostHarness.applyHostSurface('host-clean')`);
      await waitCleanToast;
      await hostEval(`window.__hostHarness.bindBrowserViewport(null, null, undefined)`);

      const waitClearedControl = latestControlSurface !== null
        ? waitForSignal<BrowserControlSurface | null>('control-surface', (payload) => payload === null)
        : Promise.resolve(null);
      await hostEval(`window.kimiDesktop.browserSetControls(${JSON.stringify({
        controls: [],
        labels: CONTROL_LABELS,
        colorScheme: 'light',
        reducedMotion: true,
      })})`);
      await waitClearedControl;

      for (const id of ['tab-unseen', 'tab-fg', 'tab-bg']) {
        await hostEval(`window.kimiDesktop.browserClose(${JSON.stringify(id)})`);
      }

      let activeTabId = 'tab-fg';
      if (pageMode === 'parked-unseen') {
        activeTabId = 'tab-unseen';
        await hostEval(`window.kimiDesktop.browserNavigate('tab-unseen', ${JSON.stringify(`${serverOrigin}page-unseen`)})`);
        await hostEval(`window.__hostHarness.bindBrowserViewport('tab-unseen', null, undefined)`);
      } else if (pageMode === 'single-desktop-page') {
        activeTabId = 'tab-fg';
        await hostEval(`window.kimiDesktop.browserNavigate('tab-fg', ${JSON.stringify(`${serverOrigin}page-fg`)})`);
        await hostEval(`(() => {
          window.kimiDesktop.browserSetBounds('tab-fg', ${JSON.stringify(panelBounds)});
          window.kimiDesktop.browserSetVisible('tab-fg', true);
        })()`);
        await hostEval(`window.__hostHarness.bindBrowserViewport('tab-fg', ${JSON.stringify(panelBounds)}, undefined)`);
      } else {
        activeTabId = 'tab-fg';
        await hostEval(`window.kimiDesktop.browserNavigate('tab-bg', ${JSON.stringify(`${serverOrigin}page-bg`)})`);
        await hostEval(`(() => {
          window.kimiDesktop.browserSetBounds('tab-bg', ${JSON.stringify(panelBounds)});
          window.kimiDesktop.browserSetVisible('tab-bg', true);
        })()`);
        await hostEval(`window.kimiDesktop.browserNavigate('tab-fg', ${JSON.stringify(`${serverOrigin}page-fg`)})`);
        await hostEval(`(() => {
          window.kimiDesktop.browserSetVisible('tab-bg', false);
          window.kimiDesktop.browserSetBounds('tab-fg', ${JSON.stringify(panelBounds)});
          window.kimiDesktop.browserSetVisible('tab-fg', true);
        })()`);
        const deviceState = await hostEval<BrowserState>(`window.kimiDesktop.browserSetDeviceMode('tab-fg', {
          enabled: true,
          profileId: 'iphone-14-pro',
          orientation: 'portrait',
          scaleMode: 'fit',
        })`);
        await hostEval(`window.__hostHarness.bindBrowserViewport('tab-fg', ${JSON.stringify(panelBounds)}, ${JSON.stringify(deviceState.device)})`);
      }

      for (const controlState of CONTROL_STATES) {
        const expectsVisibleControl = controlState === 'control-running' && pageMode !== 'parked-unseen';
        const controlList: BrowserControlConfig['controls'] = controlState === 'control-running'
          ? [{ browserId: activeTabId, sessionId, turnId: 'turn-e2e', status: 'running' }]
          : [];

        if (windowEnv === 'lent-capture-restored' && pageMode !== 'parked-unseen') {
          const childrenBefore = win.contentView.children as WebContentsView[];
          const fgViewBefore = childrenBefore.find((child) => classifyView(win, child) === 'page:tab-fg');
          assert.ok(fgViewBefore, 'Expected foreground page view before lending');
          win.hide();
          const releaseCapture = keepBrowserPageRendering(fgViewBefore.webContents);
          assert.ok(
            !win.contentView.children.includes(fgViewBefore),
            'Foreground page should move out to backgroundWindow while hidden window is captured',
          );
          const waitControlSurface = expectsVisibleControl
            ? waitForSignal<BrowserControlSurface | null>('control-surface', (payload) => payload !== null && payload.browserId === activeTabId)
            : latestControlSurface !== null
              ? waitForSignal<BrowserControlSurface | null>('control-surface', (payload) => payload === null)
              : Promise.resolve(null);
          setBrowserControls({
            controls: controlList,
            labels: CONTROL_LABELS,
            colorScheme: 'light',
            reducedMotion: true,
          });
          releaseCapture();
          showQuiet(win);
          await waitControlSurface;
        } else {
          const waitSurface = expectsVisibleControl
            ? waitForSignal<BrowserControlSurface | null>('control-surface', (payload) => payload !== null && payload.browserId === activeTabId)
            : latestControlSurface !== null
              ? waitForSignal<BrowserControlSurface | null>('control-surface', (payload) => payload === null)
              : Promise.resolve(null);
          await hostEval(`window.kimiDesktop.browserSetControls(${JSON.stringify({
            controls: controlList,
            labels: CONTROL_LABELS,
            colorScheme: 'light',
            reducedMotion: true,
          })})`);
          await waitSurface;
        }

        for (const hostSurface of HOST_SURFACES) {
          await closeActiveOverlayToNone();
          const expectsToastSurface = hostSurface === 'host-top-right-warning-toast';
          const waitToastTransition = expectsToastSurface
            ? waitForSignal<BrowserToastMeasured>('toast-measured', (m) => m.width > 0)
            : toastView.getVisible()
              ? waitForSignal<BrowserToastMeasured>('toast-measured', (m) => m.width === 0)
              : Promise.resolve(null);
          let hostSnapshot = await hostEval<HostInspectorSnapshot>(
            `window.__hostHarness.applyHostSurface(${JSON.stringify(hostSurface)})`,
          );
          await waitToastTransition;
          const expectsOccluded =
            hostSurface !== 'host-clean' && hostSurface !== 'host-top-right-warning-toast';
          const expectsFocusCapture =
            hostSurface === 'host-modal-dialog' || hostSurface === 'host-modal-with-nested-flyout';
          const setupTag = `[env=${windowEnv} | page=${pageMode} | ctrl=${controlState} | host=${hostSurface}]`;

          assert.equal(
            hostSnapshot.computedOccluded,
            expectsOccluded,
            `${setupTag} isBrowserHostOccluded mismatch`,
          );
          assert.equal(
            isBrowserOccluded(),
            expectsOccluded,
            `${setupTag} main-process isBrowserOccluded() did not sync automatically from renderer state`,
          );
          if (pageMode !== 'parked-unseen') {
            assert.equal(
              isBrowserOcclusionCapturingFocus(),
              expectsFocusCapture,
              `${setupTag} focus-capture state mismatch for ${hostSurface}`,
            );
          }
          if (hostSurface === 'host-browser-ref-tooltip' || hostSurface === 'host-hover-card-tooltip-bubble') {
            assert.equal(hostSnapshot.inAppTooltipOpen, true, `${setupTag} expected inAppTooltipOpen=true`);
            assert.equal(hostSnapshot.inAppToastOpen, false, `${setupTag} tooltip must not raise inAppToastOpen`);
            assert.equal(hostSnapshot.inAppMenuOpen, false, `${setupTag} tooltip must not raise inAppMenuOpen`);
            assert.equal(hostSnapshot.anyMenuOpen, false, `${setupTag} tooltip must not raise anyMenuOpen`);
            assert.equal(hostSnapshot.sentPreserveFocus, true, `${setupTag} tooltip must request preserveFocus`);
            counts.tooltipFocusPreservationChecks += 1;
          }
          if (hostSurface === 'host-top-right-warning-toast') {
            assert.equal(hostSnapshot.inAppToastOpen, true, `${setupTag} expected inAppToastOpen=true`);
            assert.equal(hostSnapshot.inAppTooltipOpen, false, `${setupTag} toast must not raise inAppTooltipOpen`);
            assert.equal(hostSnapshot.inAppMenuOpen, false, `${setupTag} toast must not raise inAppMenuOpen`);
            assert.equal(hostSnapshot.anyMenuOpen, false, `${setupTag} toast must not raise anyMenuOpen`);
            assert.equal(hostSnapshot.sentOccluded, false, `${setupTag} surface-scoped toast must not raise full-window hostView`);
            assert.equal(isBrowserOccluded(), false, `${setupTag} surface-scoped toast must leave browser unoccluded`);
            assert.equal(toastView.getVisible(), true, `${setupTag} toastView must be visible when warning toast is active`);
            assert.equal(toastFocusCalls, 0, `${setupTag} passive toastView must never steal WebContents focus`);
            counts.toastFocusPreservationChecks += 1;
          } else {
            assert.equal(toastView.getVisible(), false, `${setupTag} toastView must be hidden when no toast is active`);
          }

          if (pageMode !== 'parked-unseen') {
            assert.equal(hostSnapshot.hasSeeThroughClass, true, `${setupTag} missing browser-see-through class on <html>`);
            assert.equal(hostSnapshot.appHasMaskImage, true, `${setupTag} #app missing browser-see-through CSS mask-image`);
            if (hostSnapshot.uncoveredHoleHit !== null) {
              assert.equal(
                hostSnapshot.uncoveredHoleHit.clippedByAppMask,
                true,
                `${setupTag} uncovered #app hole point must be clipped transparent by CSS mask`,
              );
            }
          } else {
            assert.equal(hostSnapshot.hasSeeThroughClass, false, `${setupTag} unseen tab must not punch browser-see-through hole`);
          }

          if (hostSnapshot.parentHit !== null) {
            assert.equal(hostSnapshot.parentHit.insideAppTree, false, `${setupTag} parent surface must Teleport outside #app`);
            assert.equal(hostSnapshot.parentHit.clippedByAppMask, false, `${setupTag} parent surface must escape #app see-through mask`);
            counts.seeThroughMaskEscapeChecks += 1;
          }
          if (hostSnapshot.submenuHit !== null) {
            const expectedSubRole =
              hostSurface === 'host-modal-with-nested-flyout'
                ? 'nested-flyout'
                : hostSurface === 'host-hover-card-tooltip-bubble'
                  ? 'tooltip-bubble'
                  : 'submenu';
            assert.equal(hostSnapshot.submenuHit.role, expectedSubRole, `${setupTag} 2nd-level submenu lost DOM hit-test`);
            assert.equal(hostSnapshot.submenuHit.insideAppTree, false, `${setupTag} 2nd-level submenu must Teleport outside #app`);
            assert.equal(hostSnapshot.submenuHit.clippedByAppMask, false, `${setupTag} 2nd-level submenu must escape #app see-through mask`);
            counts.seeThroughMaskEscapeChecks += 1;
          }

          if (
            hostSurface === 'host-hover-card-tooltip-bubble' ||
            hostSurface === 'host-table-context-submenu' ||
            hostSurface === 'host-file-context-flipped-submenu' ||
            hostSurface === 'host-modal-with-nested-flyout'
          ) {
            const transition = await hostEval<{
              whileCollapsed: HostInspectorSnapshot;
              afterReopen: HostInspectorSnapshot;
            }>(`window.__hostHarness.collapseAndReopenSecondaryLayer(${JSON.stringify(hostSurface)})`);
            assert.equal(
              transition.whileCollapsed.computedOccluded,
              true,
              `${setupTag} closing 2nd-level submenu prematurely dropped computedOccluded while parent remained open`,
            );
            assert.equal(
              isBrowserOccluded(),
              true,
              `${setupTag} closing 2nd-level submenu prematurely lowered hostView in main process`,
            );
            const rolesMid = (win.contentView.children as WebContentsView[]).map((c) => classifyView(win, c));
            const midToastIdx = rolesMid.indexOf('toast');
            assert.equal(
              rolesMid.indexOf('host'),
              (midToastIdx !== -1 ? midToastIdx : rolesMid.indexOf('overlay')) - 1,
              `${setupTag} hostView dropped below page/control when 2nd-level submenu closed`,
            );
            hostSnapshot = transition.afterReopen;
            counts.submenuCollapseReopenChecks += 1;
          }

          const verifyRoundTrip =
            controlState === 'control-running' &&
            (hostSurface === 'host-clean' || hostSurface === 'host-table-context-submenu');

          for (const menuSurface of MENU_SURFACES) {
            const currentChildren = win.contentView.children as WebContentsView[];
            const fgPageView = currentChildren.find((child) => classifyView(win, child) === 'page:tab-fg') ?? null;
            const fgPageBounds = fgPageView ? fgPageView.getBounds() : null;

            const menuOutcome = await applyMenuSurface(menuSurface, activeTabId, fgPageBounds, verifyRoundTrip);

            if (hostSurface === 'host-clean' && isNativeOverlayMenuSurface(menuSurface)) {
              assert.equal(
                isBrowserOccluded(),
                false,
                `[env=${windowEnv} | page=${pageMode} | ctrl=${controlState} | menu=${menuSurface}] registerExternalMenuSurface must not occlude hostView`,
              );
              counts.externalMenuNonOcclusionChecks += 1;
            }

            const childrenAfter = win.contentView.children as WebContentsView[];
            const roles = childrenAfter.map((child) => classifyView(win, child));
            const contextTag = `[env=${windowEnv} | page=${pageMode} | ctrl=${controlState} | host=${hostSurface} | menu=${menuSurface}]`;

            assert.equal(
              roles.some((role) => role.startsWith('unknown:')),
              false,
              `${contextTag} Unexpected view in win.contentView.children: ${roles.join(', ')}`,
            );
            assert.equal(
              new Set(roles).size,
              roles.length,
              `${contextTag} Duplicate views in win.contentView.children: ${roles.join(', ')}`,
            );
            assert.equal(
              roles.at(-1),
              'overlay',
              `${contextTag} overlayView must always be topmost, got [${roles.join(', ')}]`,
            );

            const hostIdx = roles.indexOf('host');
            const toastIdx = roles.indexOf('toast');
            const overlayIdx = roles.indexOf('overlay');
            const controlIdx = roles.indexOf('control');
            const pageIndices = roles
              .map((role, idx) => (role.startsWith('page:') ? idx : -1))
              .filter((idx) => idx !== -1);

            assert.ok(hostIdx >= 0, `${contextTag} hostView missing`);
            assert.equal(
              toastIdx,
              overlayIdx - 1,
              `${contextTag} toastView must sit immediately below overlayView, got [${roles.join(', ')}]`,
            );
            if (!expectsOccluded) {
              assert.equal(hostIdx, 0, `${contextTag} hostView must be at index 0 when unoccluded, got [${roles.join(', ')}]`);
              for (const pIdx of pageIndices) {
                assert.ok(pIdx > hostIdx && pIdx < toastIdx, `${contextTag} page index out of bounds in [${roles.join(', ')}]`);
                if (controlIdx !== -1) {
                  assert.ok(pIdx < controlIdx, `${contextTag} page must stay below controlView in [${roles.join(', ')}]`);
                }
              }
              if (controlIdx !== -1) {
                assert.ok(controlIdx > hostIdx && controlIdx < toastIdx, `${contextTag} controlView must sit between host/pages and toastView in [${roles.join(', ')}]`);
              }
            } else {
              assert.equal(
                hostIdx,
                toastIdx - 1,
                `${contextTag} hostView must sit immediately below toastView/overlayView when host menu/submenu/modal is open, got [${roles.join(', ')}]`,
              );
              for (const pIdx of pageIndices) {
                assert.ok(pIdx < hostIdx, `${contextTag} page must stay below occluded hostView in [${roles.join(', ')}]`);
                if (controlIdx !== -1) {
                  assert.ok(pIdx < controlIdx, `${contextTag} page must stay below controlView while occluded in [${roles.join(', ')}]`);
                }
              }
              if (controlIdx !== -1) {
                assert.ok(controlIdx < hostIdx, `${contextTag} controlView must stay below occluded hostView in [${roles.join(', ')}]`);
              }
            }

            const bgWin = findBackgroundWindow(win);
            const bgChildren = bgWin ? (bgWin.contentView.children as WebContentsView[]) : [];
            const bgRoles = bgChildren.map((child) => classifyView(win, child));
            if (pageMode === 'parked-unseen') {
              assert.equal(pageIndices.length, 0, `${contextTag} unseen page must not attach to main window`);
              assert.deepEqual(bgRoles, ['page:tab-unseen'], `${contextTag} unseen page must reside in backgroundWindow`);
              assert.equal(bgChildren[0]?.getVisible(), true, `${contextTag} parked unseen page must keep visible=true`);
            } else if (pageMode === 'single-desktop-page') {
              assert.deepEqual(
                pageIndices.map((i) => roles[i]),
                ['page:tab-fg'],
                `${contextTag} expected single foreground page in main window`,
              );
              assert.equal(fgPageView?.getVisible(), true, `${contextTag} foreground page must be visible`);
              assert.equal(bgRoles.length, 0, `${contextTag} backgroundWindow must be empty`);
            } else {
              const pageRoleSet = new Set(pageIndices.map((i) => roles[i]));
              assert.deepEqual(
                pageRoleSet,
                new Set(['page:tab-fg', 'page:tab-bg']),
                `${contextTag} expected both foreground and hidden tabs resident in main window`,
              );
              const bgTabView = childrenAfter.find((c) => classifyView(win, c) === 'page:tab-bg');
              assert.equal(fgPageView?.getVisible(), true, `${contextTag} active device-mode tab must be visible`);
              assert.equal(bgTabView?.getVisible(), false, `${contextTag} inactive resident tab must have visible=false`);
              assert.ok(
                fgPageView !== null && fgPageView.getBounds().width < Math.ceil(panelBounds.width * activeZoom),
                `${contextTag} iPhone device emulation must narrow page bounds inside panel`,
              );
              assert.equal(bgRoles.length, 0, `${contextTag} backgroundWindow must be empty`);
            }

            const controlView = childrenAfter.find((child) => classifyView(win, child) === 'control') ?? null;
            if (expectsVisibleControl) {
              assert.ok(controlView && fgPageView, `${contextTag} controlView must exist when control is running on visible page`);
              assert.equal(controlView.getVisible(), true, `${contextTag} controlView must be visible`);
              assert.deepEqual(
                controlView.getBounds(),
                fgPageView.getBounds(),
                `${contextTag} controlView bounds must exactly match foreground page bounds`,
              );
            } else if (controlView !== null) {
              assert.equal(controlView.getVisible(), false, `${contextTag} controlView must be hidden when idle or page is unseen`);
            }

            if (fgPageView !== null && hostSnapshot.primaryTargetRect !== null && hostSnapshot.primaryTargetRole !== null) {
              const targetDipRect = cssRectToDip(hostSnapshot.primaryTargetRect, activeZoom);
              const targetCenter = rectCenter(targetDipRect);
              assert.equal(
                containsPoint(fgPageView.getBounds(), targetCenter.x, targetCenter.y),
                true,
                `${contextTag} host surface/submenu target center (${targetCenter.x},${targetCenter.y}) must overlap pageView bounds ${JSON.stringify(fgPageView.getBounds())}`,
              );
              const interactiveHit = resolveCompositeInteractiveTopAt(
                win,
                hostSnapshot,
                targetCenter.x,
                targetCenter.y,
                activeZoom,
              );
              const visualOwner = resolveCompositeVisualPixelOwnerAt(
                win,
                hostSnapshot,
                targetCenter.x,
                targetCenter.y,
                activeZoom,
              );
              const coveredByNativeOverlay: boolean =
                overlayView.getVisible() && containsPoint(overlayView.getBounds(), targetCenter.x, targetCenter.y);
              const expectedSurfaceWinner: string = coveredByNativeOverlay
                ? 'overlay'
                : `host:${hostSnapshot.primaryTargetRole}`;
              assert.equal(
                interactiveHit,
                expectedSurfaceWinner,
                `${contextTag} wrong interactive hit winner at host menu/submenu center over browser page`,
              );
              assert.equal(
                visualOwner,
                expectedSurfaceWinner,
                `${contextTag} wrong visual pixel owner at host menu/submenu center over browser page`,
              );
            }

            if (fgPageView !== null && hostSnapshot.uncoveredHoleHit !== null && menuSurface === 'none') {
              const uncoveredDipX = Math.round(hostSnapshot.uncoveredHoleHit.x * activeZoom);
              const uncoveredDipY = Math.round(hostSnapshot.uncoveredHoleHit.y * activeZoom);
              if (containsPoint(fgPageView.getBounds(), uncoveredDipX, uncoveredDipY)) {
                const visualHoleOwner = resolveCompositeVisualPixelOwnerAt(
                  win,
                  hostSnapshot,
                  uncoveredDipX,
                  uncoveredDipY,
                  activeZoom,
                );
                const expectedUnderlying = expectsVisibleControl ? 'control' : 'page:tab-fg';
                assert.equal(
                  visualHoleOwner,
                  expectedUnderlying,
                  `${contextTag} uncovered #app see-through hole must visually reveal ${expectedUnderlying} underneath raised hostView`,
                );
              }
            }

            if (expectsToastSurface) {
              const tb: Rectangle = toastView.getBounds();
              assert.ok(
                tb.width > 0 && tb.width <= Math.ceil(380 * activeZoom) && tb.height > 0 && tb.height <= Math.ceil(120 * activeZoom),
                `${contextTag} toastView bounds must tightly wrap top-right toast card, got ${JSON.stringify(tb)}`,
              );
              const toastCenter = rectCenter(tb);
              const coveredByOverlay: boolean =
                overlayView.getVisible() && containsPoint(overlayView.getBounds(), toastCenter.x, toastCenter.y);
              const expectedToastWinner: string = coveredByOverlay ? 'overlay' : 'toast';
              assert.equal(
                resolveCompositeInteractiveTopAt(win, hostSnapshot, toastCenter.x, toastCenter.y, activeZoom),
                expectedToastWinner,
                `${contextTag} toastView must win interactive hit-test at its center unless covered by topmost overlayView`,
              );
              assert.equal(
                resolveCompositeVisualPixelOwnerAt(win, hostSnapshot, toastCenter.x, toastCenter.y, activeZoom),
                expectedToastWinner,
                `${contextTag} toastView must own visual pixels at its center unless covered by topmost overlayView`,
              );
              if (fgPageView !== null) {
                const overlap = intersectRects(tb, fgPageView.getBounds());
                if (pageMode === 'single-desktop-page') {
                  assert.ok(
                    overlap !== null && overlap.width >= 40 && overlap.height >= 40,
                    `${contextTag} top-right toastView ${JSON.stringify(tb)} must overlap desktop pageView ${JSON.stringify(fgPageView.getBounds())}`,
                  );
                }
                if (overlap !== null) {
                  const overlapPt = rectCenter(overlap);
                  const overlapCoveredByOverlay: boolean =
                    overlayView.getVisible() && containsPoint(overlayView.getBounds(), overlapPt.x, overlapPt.y);
                  assert.equal(
                    resolveCompositeInteractiveTopAt(win, hostSnapshot, overlapPt.x, overlapPt.y, activeZoom),
                    overlapCoveredByOverlay ? 'overlay' : 'toast',
                    `${contextTag} toastView must sit above pageView and controlView inside their overlap`,
                  );
                }
                if (menuSurface === 'none') {
                  const pageCenter = rectCenter(fgPageView.getBounds());
                  assert.equal(
                    containsPoint(tb, pageCenter.x, pageCenter.y),
                    false,
                    `${contextTag} surface-scoped toastView must not cover the center of pageView`,
                  );
                  const expectedPageOwner = expectsVisibleControl ? 'control' : 'page:tab-fg';
                  assert.equal(
                    resolveCompositeInteractiveTopAt(win, hostSnapshot, pageCenter.x, pageCenter.y, activeZoom),
                    expectedPageOwner,
                    `${contextTag} persistent warning toast must leave uncovered pageView natively interactive`,
                  );
                  counts.toastNativePagePassthroughChecks += 1;
                }
              }
              if (controlState === 'control-running' && menuSurface === 'none') {
                const nextToastEvents = (await hostEval<number>(`window.__toastEvents.length`)) + 1;
                const deliveredPromise = hostEval<BrowserToastEvent>(`window.__waitToastEvent(${nextToastEvents})`);
                await toastEval(`window.kimiBrowserToast.emitEvent({ type: 'action', key: 'n1', actionIndex: 0 })`);
                const delivered = await deliveredPromise;
                assert.equal(delivered.type, 'action', `${contextTag} toast action event did not reach host renderer`);
                counts.toastActionRoundTrips += 1;
              }
            }

            if (menuSurface === 'none') {
              assert.equal(overlayView.getVisible(), false, `${contextTag} overlayView must be hidden when menu=none`);
              if (fgPageView !== null && hostSurface === 'host-clean') {
                const center = rectCenter(fgPageView.getBounds());
                const hit = resolveCompositeInteractiveTopAt(win, hostSnapshot, center.x, center.y, activeZoom);
                const expectedTop = expectsVisibleControl ? 'control' : 'page:tab-fg';
                assert.equal(hit, expectedTop, `${contextTag} wrong topmost interactive layer at page center`);
              }
            } else {
              assert.equal(overlayView.getVisible(), true, `${contextTag} overlayView must be visible for ${menuSurface}`);
              const ob = overlayView.getBounds();
              assert.ok(ob.width > 0 && ob.height > 0, `${contextTag} overlayView must have positive bounds`);
              if (menuSurface === 'viewport-bounded-modal-dialog' && menuOutcome.boundary) {
                assert.deepEqual(ob, menuOutcome.boundary, `${contextTag} bounded modal dialog must match viewport boundary`);
              }
              if (menuSurface === 'full-window-global-confirm-dialog') {
                const [cw = 1280, ch = 820] = win.getContentSize();
                assert.deepEqual(ob, { x: 0, y: 0, width: cw, height: ch }, `${contextTag} global confirm dialog must cover full window content area`);
              }
              const menuCenter = rectCenter(ob);
              assert.equal(
                resolveCompositeInteractiveTopAt(win, hostSnapshot, menuCenter.x, menuCenter.y, activeZoom),
                'overlay',
                `${contextTag} overlayView must win hit-top over every other layer at its center`,
              );
            }

            assert.equal(
              overlayRemoveCount,
              0,
              `${contextTag} overlayView was detached via removeChildView (${overlayRemoveCount} times)`,
            );
            assert.equal(
              toastRemoveCount,
              0,
              `${contextTag} toastView was detached via removeChildView (${toastRemoveCount} times)`,
            );

            counts.totalCells += 1;
            counts.byWindowEnv[windowEnv] = (counts.byWindowEnv[windowEnv] ?? 0) + 1;
            counts.byPageMode[pageMode] = (counts.byPageMode[pageMode] ?? 0) + 1;
            counts.byControlState[controlState] = (counts.byControlState[controlState] ?? 0) + 1;
            counts.byHostSurface[hostSurface] = (counts.byHostSurface[hostSurface] ?? 0) + 1;
            counts.byMenuSurface[menuSurface] = (counts.byMenuSurface[menuSurface] ?? 0) + 1;
          }
        }
      }
    }
  }

  await closeActiveOverlayToNone();
  const waitFinalToast = toastView.getVisible()
    ? waitForSignal<BrowserToastMeasured>('toast-measured', (m) => m.width === 0)
    : Promise.resolve(null);
  await hostEval(`window.__hostHarness.applyHostSurface('host-clean')`);
  await waitFinalToast;
  setBrowserControls(null);
  destroyBrowserToast();
  destroyBrowserOverlay();
  destroyBrowserView();
  win.destroy();

  const harnessElapsedMs = Date.now() - startedAt;
  console.log(
    JSON.stringify({
      ok: true,
      harnessElapsedMs,
      overlayRemoveCountAfterDestroy: overlayRemoveCount,
      toastRemoveCountAfterDestroy: toastRemoveCount,
      counts,
    }),
  );
  app.exit(0);
}

void (async () => {
  try {
    await run();
  } catch (error: unknown) {
    console.error(error instanceof Error && error.stack ? error.stack : String(error));
    app.exit(1);
  }
})();

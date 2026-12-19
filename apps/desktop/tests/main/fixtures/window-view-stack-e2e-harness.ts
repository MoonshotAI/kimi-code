import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { app, BaseWindow, ipcMain, type Rectangle, type WebContentsView } from 'electron';

import type { BrowserAnnotationDetails } from '../../../src/shared/browser-annotation-details';
import type { BrowserControlConfig, BrowserControlSurface } from '../../../src/shared/browser-control';
import type { BrowserOverlayShown } from '../../../src/shared/browser-overlay';
import type { ModelSelectMenuPayload } from '@moonshot-ai/app-core/model-select-menu';
import { attachBrowserAnnotationWindow } from '../../../src/main/browser/browser-annotations';
import { setBrowserControls } from '../../../src/main/browser/browser-control';
import { attachBrowserOverlayWindow, destroyBrowserOverlay } from '../../../src/main/browser/browser-overlay';
import {
  attachBrowserWindow,
  destroyBrowserView,
  isBrowserOccluded,
  keepBrowserPageRendering,
} from '../../../src/main/browser/browser-view';
import { registerBrowserIpc } from '../../../src/main/ipc/handlers/browserIpc';
import {
  createMainWindow,
  focusMainRendererOnWindowFocus,
  setMainWindow,
  type MainWindow,
} from '../../../src/main/window/main-window';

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

function classifyView(win: MainWindow, view: WebContentsView): string {
  if (view === win.hostView) return 'host';
  const url = !view.webContents.isDestroyed() ? view.webContents.getURL() : '';
  if (url.includes('/browser-overlay.html')) return 'overlay';
  if (url.includes('/browser-control.html')) return 'control';
  if (url.includes('/page-fg')) return 'page:tab-fg';
  if (url.includes('/page-bg')) return 'page:tab-bg';
  if (url.includes('/page-unseen')) return 'page:tab-unseen';
  return `unknown:${url}`;
}

function topmostVisibleAt(win: MainWindow, x: number, y: number): string {
  const children = win.contentView.children as WebContentsView[];
  for (let i = children.length - 1; i >= 0; i--) {
    const child = children[i]!;
    if (child.getVisible() && containsPoint(child.getBounds(), x, y)) {
      return classifyView(win, child);
    }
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
        width: 720,
        height: 560,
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

const WINDOW_ENVIRONMENTS = [
  'normal-zoom-100',
  'zoomed-125',
  'lent-capture-restored',
] as const;

const PAGE_MODES = [
  'parked-unseen',
  'single-desktop-page',
  'multi-tab-device-emulation',
] as const;

const CONTROL_STATES = ['control-idle', 'control-running'] as const;
const OCCLUSION_STATES = ['host-unoccluded', 'host-occluded'] as const;

const PANEL_BOUNDS: Rectangle = { x: 260, y: 56, width: 720, height: 560 };

interface OverlayActionEvent {
  itemId: string;
  modelAction?: { type: string };
}

interface OverlayDialogActionEvent {
  value?: string;
}

async function run(): Promise<void> {
  await app.whenReady();
  registerBrowserIpc();
  ipcMain.on('kimi:browser-overlay-hidden', (_event, payload: unknown) => {
    signals.emit('overlay-hidden', payload);
  });

  const win = createMainWindow(
    {
      width: 1280,
      height: 820,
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
  focusMainRendererOnWindowFocus(win, isBrowserOccluded);
  attachBrowserWindow(win);
  attachBrowserAnnotationWindow(win);
  attachBrowserOverlayWindow(win);

  const overlayReadyPromise = new Promise<void>((resolve) => {
    ipcMain.once('kimi:browser-overlay-ready', () => resolve());
  });
  await Promise.all([
    win.loadURL(`${serverOrigin}host.html`),
    overlayReadyPromise,
  ]);

  const initialChildren = win.contentView.children as WebContentsView[];
  const overlayView = initialChildren.find((child) => classifyView(win, child) === 'overlay');
  assert.ok(overlayView, 'Expected native browser overlay WebContentsView to be mounted');

  let overlayRemoveCount = 0;
  const originalRemoveChildView = win.contentView.removeChildView.bind(win.contentView);
  win.contentView.removeChildView = (child) => {
    if (child === overlayView) overlayRemoveCount += 1;
    originalRemoveChildView(child);
  };

  let overlayFocusCalls = 0;
  const originalOverlayFocus = overlayView.webContents.focus.bind(overlayView.webContents);
  overlayView.webContents.focus = () => {
    overlayFocusCalls += 1;
    originalOverlayFocus();
  };

  const hostEval = <T = unknown>(code: string): Promise<T> =>
    win.webContents.executeJavaScript(code, true) as Promise<T>;
  const overlayEval = <T = unknown>(code: string): Promise<T> =>
    overlayView.webContents.executeJavaScript(code, true) as Promise<T>;

  await hostEval(`(() => {
    window.__overlayActions = [];
    window.__overlayActionWaiters = [];
    window.__overlayDialogActions = [];
    window.__overlayDialogWaiters = [];
    window.__waitOverlayAction = (targetCount) => {
      if (window.__overlayActions.length >= targetCount) return Promise.resolve(window.__overlayActions.at(-1));
      return new Promise((resolve) => {
        window.__overlayActionWaiters.push({ targetCount, resolve });
      });
    };
    window.__waitOverlayDialogAction = (targetCount) => {
      if (window.__overlayDialogActions.length >= targetCount) return Promise.resolve(window.__overlayDialogActions.at(-1));
      return new Promise((resolve) => {
        window.__overlayDialogWaiters.push({ targetCount, resolve });
      });
    };
    window.kimiDesktop.onBrowserOverlayAction((payload) => {
      window.__overlayActions.push(payload);
      const remaining = [];
      for (const waiter of window.__overlayActionWaiters) {
        if (window.__overlayActions.length >= waiter.targetCount) waiter.resolve(payload);
        else remaining.push(waiter);
      }
      window.__overlayActionWaiters = remaining;
    });
    window.kimiDesktop.onBrowserOverlayDialogAction((payload) => {
      window.__overlayDialogActions.push(payload);
      const remaining = [];
      for (const waiter of window.__overlayDialogWaiters) {
        if (window.__overlayDialogActions.length >= waiter.targetCount) waiter.resolve(payload);
        else remaining.push(waiter);
      }
      window.__overlayDialogWaiters = remaining;
    });
  })()`);

  const counts = {
    totalCells: 0,
    byWindowEnv: {} as Record<string, number>,
    byPageMode: {} as Record<string, number>,
    byControlState: {} as Record<string, number>,
    byOcclusionState: {} as Record<string, number>,
    byMenuSurface: {} as Record<string, number>,
    actionRoundTrips: 0,
    preserveFocusChecks: 0,
    flippedPlacements: 0,
    modelFlyoutLayouts: 0,
  };

  let activeMenuKind: 'none' | 'menu' | 'dialog' = 'none';
  let activeMenuId = '';

  async function closeActiveOverlayToNone(): Promise<void> {
    if (activeMenuKind === 'none') return;
    if (!overlayView!.getVisible()) {
      activeMenuKind = 'none';
      activeMenuId = '';
      return;
    }
    const waitHidden = waitForSignal('overlay-hidden', () => true);
    if (activeMenuKind === 'dialog') {
      await hostEval(`window.kimiDesktop.browserOverlayCloseDialog(${JSON.stringify(activeMenuId)})`);
    } else {
      await hostEval(`window.kimiDesktop.browserOverlayCloseMenu(${JSON.stringify(activeMenuId)})`);
    }
    await waitHidden;
    activeMenuKind = 'none';
    activeMenuId = '';
  }

  async function applyMenuSurface(
    surface: (typeof MENU_SURFACES)[number],
    activeTabId: string,
    fgPageBounds: Rectangle | null,
  ): Promise<{ receipt?: BrowserOverlayShown; boundary?: Rectangle }> {
    if (surface === 'none') {
      await closeActiveOverlayToNone();
      return {};
    }

    const zoom = win.webContents.getZoomFactor();
    const overlapAnchor = fgPageBounds
      ? {
          x: Math.round((fgPageBounds.x + 24) / zoom),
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
      await hostEval(`window.kimiDesktop.browserOverlayOpenMenu(${JSON.stringify({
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
      const nextCount = (await hostEval<number>(`window.__overlayActions.length`)) + 1;
      const deliveredPromise = hostEval<OverlayActionEvent>(`window.__waitOverlayAction(${nextCount})`);
      await overlayEval(`window.kimiBrowserOverlay.activate({ requestId: ${receipt.requestId}, itemId: 'zoom-in' })`);
      const delivered = await deliveredPromise;
      assert.equal(delivered.itemId, 'zoom-in', 'Toolbar zoom action did not reach host renderer');
      counts.actionRoundTrips += 1;
      return { receipt };
    }

    if (surface === 'address-suggestions-menu') {
      const focusBefore = overlayFocusCalls;
      const targetId = (latestOverlayShown?.requestId ?? 0) + 1;
      const shown1 = waitForSignal<BrowserOverlayShown>('overlay-shown', (p) => p.requestId >= targetId);
      activeMenuKind = 'menu';
      activeMenuId = `browser.address.${activeTabId}`;
      const addressAnchor = { ...overlapAnchor, width: 420 };
      await hostEval(`window.kimiDesktop.browserOverlayOpenMenu(${JSON.stringify({
        menuId: activeMenuId,
        anchor: addressAnchor,
        placement: 'bottom-start',
        width: 420,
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
      await hostEval(`window.kimiDesktop.browserOverlayOpenMenu(${JSON.stringify({
        menuId: activeMenuId,
        anchor: addressAnchor,
        placement: 'bottom-start',
        width: 420,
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
      await hostEval(`window.kimiDesktop.browserOverlayOpenMenu(${JSON.stringify({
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
      const nextCount = (await hostEval<number>(`window.__overlayActions.length`)) + 1;
      const deliveredPromise = hostEval<OverlayActionEvent>(`window.__waitOverlayAction(${nextCount})`);
      await overlayEval(`window.kimiBrowserOverlay.activate({ requestId: ${receipt.requestId}, itemId: 'allow' })`);
      const delivered = await deliveredPromise;
      assert.equal(delivered.itemId, 'allow', 'Site permission choice action did not reach host renderer');
      counts.actionRoundTrips += 1;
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
      await hostEval(`window.kimiDesktop.browserOverlayOpenMenu(${JSON.stringify({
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
      await hostEval(`window.kimiDesktop.browserOverlayOpenMenu(${JSON.stringify({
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
      await hostEval(`window.kimiDesktop.browserOverlayOpenMenu(${JSON.stringify({
        menuId: activeMenuId,
        anchor: composerAnchor,
        placement: 'top-end',
        items: [],
        modelMenu: buildModelSelectPayload(),
      })})`);
      const receipt = await shown;
      assert.equal(receipt.placement, 'top-end', 'Model select menu must use top-end placement');
      assert.ok(receipt.menuOffset && receipt.menuFrame, 'Model select menu must report flyout offset and frame');
      const nextCount = (await hostEval<number>(`window.__overlayActions.length`)) + 1;
      const deliveredPromise = hostEval<OverlayActionEvent>(`window.__waitOverlayAction(${nextCount})`);
      await overlayEval(`window.kimiBrowserOverlay.activate({ requestId: ${receipt.requestId}, itemId: 'model-menu', modelAction: { type: 'select-effort', effort: 'high' } })`);
      const delivered = await deliveredPromise;
      assert.equal(delivered.modelAction?.type, 'select-effort', 'Model select action did not reach host renderer');
      counts.actionRoundTrips += 1;
      counts.modelFlyoutLayouts += 1;
      return { receipt };
    }

    if (surface === 'anchored-popover-dialog') {
      const targetId = (latestOverlayShown?.requestId ?? 0) + 1;
      const shown = waitForSignal<BrowserOverlayShown>('overlay-shown', (p) => p.requestId >= targetId);
      activeMenuKind = 'dialog';
      activeMenuId = 'browser.anchored.popover';
      await hostEval(`window.kimiDesktop.browserOverlayOpenDialog(${JSON.stringify({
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
      await hostEval(`window.kimiDesktop.browserOverlayOpenDialog(${JSON.stringify({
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
      const boundary: Rectangle = fgPageBounds ?? { x: 260, y: 56, width: 720, height: 560 };
      await hostEval(`window.kimiDesktop.browserOverlayOpenDialog(${JSON.stringify({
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
      const nextDialogs = (await hostEval<number>(`window.__overlayDialogActions.length`)) + 1;
      const dialogPromise = hostEval<OverlayDialogActionEvent>(`window.__waitOverlayDialogAction(${nextDialogs})`);
      await overlayEval(`window.kimiBrowserOverlay.submitForm({ requestId: ${receipt.requestId}, action: 'confirm', value: 'Docs Updated', checked: true })`);
      const dialogDelivered = await dialogPromise;
      assert.equal(dialogDelivered.value, 'Docs Updated', 'Modal overlay form submission did not reach host renderer');
      counts.actionRoundTrips += 1;
      return { receipt, boundary };
    }

    const targetId = (latestOverlayShown?.requestId ?? 0) + 1;
    const shown = waitForSignal<BrowserOverlayShown>('overlay-shown', (p) => p.requestId >= targetId);
    activeMenuKind = 'dialog';
    activeMenuId = 'global.restart.confirm';
    await hostEval(`window.kimiDesktop.browserOverlayOpenDialog(${JSON.stringify({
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

    for (const pageMode of PAGE_MODES) {
      const sessionId = `sess-${windowEnv}-${pageMode}`;
      await closeActiveOverlayToNone();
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
        await hostEval(`window.kimiDesktop.browserSetOccluded(${JSON.stringify(id)}, false)`);
        await hostEval(`window.kimiDesktop.browserClose(${JSON.stringify(id)})`);
      }

      let activeTabId = 'tab-fg';
      if (pageMode === 'parked-unseen') {
        activeTabId = 'tab-unseen';
        await hostEval(`window.kimiDesktop.browserNavigate('tab-unseen', ${JSON.stringify(`${serverOrigin}page-unseen`)})`);
      } else if (pageMode === 'single-desktop-page') {
        activeTabId = 'tab-fg';
        await hostEval(`window.kimiDesktop.browserNavigate('tab-fg', ${JSON.stringify(`${serverOrigin}page-fg`)})`);
        await hostEval(`(() => {
          window.kimiDesktop.browserSetBounds('tab-fg', ${JSON.stringify(PANEL_BOUNDS)});
          window.kimiDesktop.browserSetVisible('tab-fg', true);
        })()`);
      } else {
        activeTabId = 'tab-fg';
        await hostEval(`window.kimiDesktop.browserNavigate('tab-bg', ${JSON.stringify(`${serverOrigin}page-bg`)})`);
        await hostEval(`(() => {
          window.kimiDesktop.browserSetBounds('tab-bg', ${JSON.stringify(PANEL_BOUNDS)});
          window.kimiDesktop.browserSetVisible('tab-bg', true);
        })()`);
        await hostEval(`window.kimiDesktop.browserNavigate('tab-fg', ${JSON.stringify(`${serverOrigin}page-fg`)})`);
        await hostEval(`(() => {
          window.kimiDesktop.browserSetVisible('tab-bg', false);
          window.kimiDesktop.browserSetBounds('tab-fg', ${JSON.stringify(PANEL_BOUNDS)});
          window.kimiDesktop.browserSetVisible('tab-fg', true);
        })()`);
        await hostEval(`window.kimiDesktop.browserSetDeviceMode('tab-fg', {
          enabled: true,
          profileId: 'iphone-14-pro',
          orientation: 'portrait',
          scaleMode: 'fit',
        })`);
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

        for (const occlusionState of OCCLUSION_STATES) {
          const isOccluded = occlusionState === 'host-occluded';
          await hostEval(`window.kimiDesktop.browserSetOccluded(${JSON.stringify(activeTabId)}, ${isOccluded})`);

          for (const menuSurface of MENU_SURFACES) {
            const currentChildren = win.contentView.children as WebContentsView[];
            const fgPageView = currentChildren.find((child) => classifyView(win, child) === 'page:tab-fg') ?? null;
            const fgPageBounds = fgPageView ? fgPageView.getBounds() : null;

            const menuOutcome = await applyMenuSurface(menuSurface, activeTabId, fgPageBounds);

            const childrenAfter = win.contentView.children as WebContentsView[];
            const roles = childrenAfter.map((child) => classifyView(win, child));
            const contextTag = `[env=${windowEnv} | page=${pageMode} | ctrl=${controlState} | occ=${occlusionState} | menu=${menuSurface}]`;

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
            const overlayIdx = roles.indexOf('overlay');
            const controlIdx = roles.indexOf('control');
            const pageIndices = roles
              .map((role, idx) => (role.startsWith('page:') ? idx : -1))
              .filter((idx) => idx !== -1);

            assert.ok(hostIdx >= 0, `${contextTag} hostView missing`);
            if (!isOccluded) {
              assert.equal(hostIdx, 0, `${contextTag} hostView must be at index 0 when unoccluded, got [${roles.join(', ')}]`);
              for (const pIdx of pageIndices) {
                assert.ok(pIdx > hostIdx && pIdx < overlayIdx, `${contextTag} page index out of bounds in [${roles.join(', ')}]`);
                if (controlIdx !== -1) {
                  assert.ok(pIdx < controlIdx, `${contextTag} page must stay below controlView in [${roles.join(', ')}]`);
                }
              }
              if (controlIdx !== -1) {
                assert.ok(controlIdx > hostIdx && controlIdx < overlayIdx, `${contextTag} controlView must sit between host/pages and overlay in [${roles.join(', ')}]`);
              }
            } else {
              assert.equal(
                hostIdx,
                overlayIdx - 1,
                `${contextTag} hostView must sit immediately below overlayView when occluded, got [${roles.join(', ')}]`,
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
                fgPageView !== null && fgPageView.getBounds().width < Math.ceil(PANEL_BOUNDS.width * targetZoom),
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

            if (menuSurface === 'none') {
              assert.equal(overlayView.getVisible(), false, `${contextTag} overlayView must be hidden when menu=none`);
              if (fgPageView !== null) {
                const center = rectCenter(fgPageView.getBounds());
                const hit = topmostVisibleAt(win, center.x, center.y);
                const expectedTop = isOccluded
                  ? 'host'
                  : expectsVisibleControl
                    ? 'control'
                    : 'page:tab-fg';
                assert.equal(hit, expectedTop, `${contextTag} wrong topmost visible layer at page center`);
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
                topmostVisibleAt(win, menuCenter.x, menuCenter.y),
                'overlay',
                `${contextTag} overlayView must win hit-top over every other layer at its center`,
              );
            }

            assert.equal(
              overlayRemoveCount,
              0,
              `${contextTag} overlayView was detached via removeChildView (${overlayRemoveCount} times)`,
            );

            counts.totalCells += 1;
            counts.byWindowEnv[windowEnv] = (counts.byWindowEnv[windowEnv] ?? 0) + 1;
            counts.byPageMode[pageMode] = (counts.byPageMode[pageMode] ?? 0) + 1;
            counts.byControlState[controlState] = (counts.byControlState[controlState] ?? 0) + 1;
            counts.byOcclusionState[occlusionState] = (counts.byOcclusionState[occlusionState] ?? 0) + 1;
            counts.byMenuSurface[menuSurface] = (counts.byMenuSurface[menuSurface] ?? 0) + 1;
          }
        }
      }
    }
  }

  await closeActiveOverlayToNone();
  setBrowserControls(null);
  destroyBrowserOverlay();
  destroyBrowserView();
  win.destroy();

  console.log(JSON.stringify({ ok: true, overlayRemoveCountAfterDestroy: overlayRemoveCount, counts }));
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

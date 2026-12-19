import { nextTick, ref, watchEffect } from 'vue';
import {
  anyMenuOpen,
  inAppMenuOpen,
  openInAppMenuCount,
  openMenuCount,
  registerExternalMenuSurface,
  registerMenuSurface,
  trackMenuSurface,
  type MenuSurfaceElement,
} from '@moonshot-ai/app-ui/menu-stack';
import { openDialogCount, pushDialog, removeDialog } from '@moonshot-ai/app-ui/dialog-stack';
import { isBrowserHostOccluded } from '../../../src/renderer/lib/browserHostOcclusion';
import { hasBrowserSeeThrough, setBrowserSeeThrough } from '../../../src/renderer/lib/browserSeeThrough';
import { browserDeviceViewBounds, type BrowserDeviceState } from '../../../src/shared/browser-device';
import type { BrowserOverlayAction, BrowserOverlayDialogAction } from '../../../src/shared/browser-overlay';

interface DomRectLike {
  x: number;
  y: number;
  width: number;
  height: number;
  left: number;
  top: number;
  right: number;
  bottom: number;
}

interface DomStyleDeclaration {
  cssText: string;
  webkitMaskImage?: string;
  maskImage?: string;
  webkitMaskComposite?: string;
  maskComposite?: string;
  getPropertyValue: (prop: string) => string;
}

interface DomElement extends MenuSurfaceElement {
  id: string;
  tagName: string;
  style: DomStyleDeclaration;
  dataset: Record<string, string | undefined>;
  parentElement: DomElement | null;
  appendChild: (child: DomElement) => void;
  remove: () => void;
  getBoundingClientRect: () => DomRectLike;
  getAttribute: (name: string) => string | null;
  setAttribute: (name: string, value: string) => void;
  classList: { contains: (cls: string) => boolean };
}

interface DomDocument {
  documentElement: DomElement;
  body: DomElement;
  getElementById: (id: string) => DomElement | null;
  createElement: (tag: string) => DomElement;
  elementFromPoint: (x: number, y: number) => DomElement | null;
}

interface HostBridge {
  browserSetOccluded: (browserId: string, occluded: boolean) => Promise<void>;
  onBrowserOverlayAction: (cb: (payload: BrowserOverlayAction) => void) => () => void;
  onBrowserOverlayDialogAction: (cb: (payload: BrowserOverlayDialogAction) => void) => () => void;
}

export type HostSurfaceKind =
  | 'host-clean'
  | 'host-table-context-parent'
  | 'host-table-context-submenu'
  | 'host-file-context-flipped-submenu'
  | 'host-teleport-popover-select'
  | 'host-modal-dialog'
  | 'host-modal-with-nested-flyout';

interface SurfaceBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface HostHitProbe {
  x: number;
  y: number;
  role: string;
  insideAppTree: boolean;
  clippedByAppMask: boolean;
}

export interface HostInspectorSnapshot {
  computedOccluded: boolean;
  sentOccluded: boolean;
  openMenuCount: number;
  openInAppMenuCount: number;
  openDialogCount: number;
  anyMenuOpen: boolean;
  inAppMenuOpen: boolean;
  hasSeeThroughClass: boolean;
  appHasMaskImage: boolean;
  holeRect: SurfaceBox | null;
  parentRect: SurfaceBox | null;
  submenuRect: SurfaceBox | null;
  primaryTargetRole: string | null;
  primaryTargetRect: SurfaceBox | null;
  parentHit: HostHitProbe | null;
  submenuHit: HostHitProbe | null;
  uncoveredHoleHit: HostHitProbe | null;
}

const g = globalThis as unknown as {
  document: DomDocument;
  getComputedStyle: (el: DomElement) => DomStyleDeclaration;
  kimiDesktop: HostBridge;
  __overlayActions: BrowserOverlayAction[];
  __overlayDialogActions: BrowserOverlayDialogAction[];
  __waitOverlayAction: (targetCount: number) => Promise<BrowserOverlayAction>;
  __waitOverlayDialogAction: (targetCount: number) => Promise<BrowserOverlayDialogAction>;
  __hostHarness: {
    bindBrowserViewport: (
      browserId: string | null,
      panelBounds: SurfaceBox | null,
      device: BrowserDeviceState | undefined,
    ) => Promise<void>;
    setExternalNativeMenuOpen: (open: boolean) => Promise<void>;
    applyHostSurface: (kind: HostSurfaceKind) => Promise<HostInspectorSnapshot>;
    collapseAndReopenSecondaryLayer: (kind: HostSurfaceKind) => Promise<{
      whileCollapsed: HostInspectorSnapshot;
      afterReopen: HostInspectorSnapshot;
    }>;
    inspectCurrentState: () => HostInspectorSnapshot;
  };
};

const doc = g.document;

const overlayActionWaiters: Array<{ targetCount: number; resolve: (payload: BrowserOverlayAction) => void }> = [];
const overlayDialogWaiters: Array<{ targetCount: number; resolve: (payload: BrowserOverlayDialogAction) => void }> = [];

g.__overlayActions = [];
g.__overlayDialogActions = [];

g.__waitOverlayAction = (targetCount: number): Promise<BrowserOverlayAction> => {
  if (g.__overlayActions.length >= targetCount) {
    return Promise.resolve(g.__overlayActions.at(-1)!);
  }
  return new Promise((resolve) => {
    overlayActionWaiters.push({ targetCount, resolve });
  });
};

g.__waitOverlayDialogAction = (targetCount: number): Promise<BrowserOverlayDialogAction> => {
  if (g.__overlayDialogActions.length >= targetCount) {
    return Promise.resolve(g.__overlayDialogActions.at(-1)!);
  }
  return new Promise((resolve) => {
    overlayDialogWaiters.push({ targetCount, resolve });
  });
};

g.kimiDesktop.onBrowserOverlayAction((payload) => {
  g.__overlayActions.push(payload);
  const remaining: typeof overlayActionWaiters = [];
  for (const waiter of overlayActionWaiters) {
    if (g.__overlayActions.length >= waiter.targetCount) waiter.resolve(payload);
    else remaining.push(waiter);
  }
  overlayActionWaiters.length = 0;
  overlayActionWaiters.push(...remaining);
});

g.kimiDesktop.onBrowserOverlayDialogAction((payload) => {
  g.__overlayDialogActions.push(payload);
  const remaining: typeof overlayDialogWaiters = [];
  for (const waiter of overlayDialogWaiters) {
    if (g.__overlayDialogActions.length >= waiter.targetCount) waiter.resolve(payload);
    else remaining.push(waiter);
  }
  overlayDialogWaiters.length = 0;
  overlayDialogWaiters.push(...remaining);
});

let activeBrowserId: string | null = null;
let currentHoleRect: SurfaceBox | null = null;
let sentOccluded = false;
let pendingOcclusionSync: Promise<void> = Promise.resolve();

const globalFeedbackOpen = ref(false);

function syncOcclusionToMain(nextOccluded: boolean): void {
  sentOccluded = nextOccluded;
  if (activeBrowserId === null) return;
  const targetBrowserId = activeBrowserId;
  pendingOcclusionSync = pendingOcclusionSync.then(() =>
    g.kimiDesktop.browserSetOccluded(targetBrowserId, nextOccluded),
  );
}

watchEffect(
  () => {
    const next = isBrowserHostOccluded({
      interruptiveOverlayOpen: openDialogCount.value > 0,
      globalFeedbackOpen: globalFeedbackOpen.value,
      inAppMenuOpen: inAppMenuOpen.value,
    });
    if (next !== sentOccluded) {
      syncOcclusionToMain(next);
    }
  },
  { flush: 'sync' },
);

let externalMenuRelease: (() => void) | null = null;
let activeDialogToken: symbol | null = null;
let parentSurfaceEl: DomElement | null = null;
let parentSurfaceRelease: (() => void) | null = null;
let secondarySurfaceEl: DomElement | null = null;
let secondarySurfaceRelease: (() => void) | null = null;
let modalBackdropEl: DomElement | null = null;
const trackedOpen = ref(false);
const trackedEl = ref<unknown>(null);
trackMenuSurface(trackedOpen, trackedEl);

let currentParentRect: SurfaceBox | null = null;
let currentSubmenuRect: SurfaceBox | null = null;
let primaryTargetRole: string | null = null;
let primaryTargetRect: SurfaceBox | null = null;

function toBox(rect: DomRectLike): SurfaceBox {
  return {
    x: Math.round(rect.left),
    y: Math.round(rect.top),
    width: Math.round(rect.width),
    height: Math.round(rect.height),
  };
}

function pointInside(box: SurfaceBox, x: number, y: number): boolean {
  return x >= box.x && y >= box.y && x < box.x + box.width && y < box.y + box.height;
}

function mountFloatingBox(role: string, box: SurfaceBox, zIndex: number): DomElement {
  const el = doc.createElement('div');
  el.setAttribute('data-surface-role', role);
  el.style.cssText = [
    'position: fixed',
    `left: ${box.x}px`,
    `top: ${box.y}px`,
    `width: ${box.width}px`,
    `height: ${box.height}px`,
    `z-index: ${zIndex}`,
    'background: var(--color-menu-bg, #ffffff)',
    'pointer-events: auto',
    'box-sizing: border-box',
  ].join('; ');
  doc.body.appendChild(el);
  return el;
}

function clearHostSurfaces(): void {
  trackedOpen.value = false;
  trackedEl.value = null;
  secondarySurfaceRelease?.();
  secondarySurfaceRelease = null;
  secondarySurfaceEl?.remove();
  secondarySurfaceEl = null;
  parentSurfaceRelease?.();
  parentSurfaceRelease = null;
  parentSurfaceEl?.remove();
  parentSurfaceEl = null;
  modalBackdropEl?.remove();
  modalBackdropEl = null;
  if (activeDialogToken !== null) {
    removeDialog(activeDialogToken);
    activeDialogToken = null;
  }
  globalFeedbackOpen.value = false;
  currentParentRect = null;
  currentSubmenuRect = null;
  primaryTargetRole = null;
  primaryTargetRect = null;
}

function probeAt(x: number, y: number): HostHitProbe {
  const appEl = doc.getElementById('app');
  const hit = doc.elementFromPoint(x, y);
  let role = 'none';
  let cursor: DomElement | null = hit;
  let hasMaskedAncestor = false;
  while (cursor !== null) {
    const r = cursor.getAttribute('data-surface-role');
    if (role === 'none' && r !== null) role = r;
    const style = g.getComputedStyle(cursor);
    const maskImg = style.webkitMaskImage || style.maskImage || style.getPropertyValue('-webkit-mask-image') || style.getPropertyValue('mask-image');
    if (maskImg && maskImg !== 'none') hasMaskedAncestor = true;
    cursor = cursor.parentElement;
  }
  if (role === 'none' && hit !== null) {
    if (appEl !== null && appEl.contains(hit)) role = 'app';
    else if (hit === doc.body || hit === doc.documentElement) role = 'body';
    else role = hit.tagName.toLowerCase();
  }
  const insideAppTree = hit !== null && appEl !== null ? appEl.contains(hit) : false;
  const inHole = currentHoleRect !== null && pointInside(currentHoleRect, x, y);
  return {
    x,
    y,
    role,
    insideAppTree,
    clippedByAppMask: hasMaskedAncestor && inHole,
  };
}

function findUncoveredHolePoint(): { x: number; y: number } | null {
  if (currentHoleRect === null) return null;
  const candidates = [
    { x: currentHoleRect.x + currentHoleRect.width - 18, y: currentHoleRect.y + currentHoleRect.height - 18 },
    { x: currentHoleRect.x + 18, y: currentHoleRect.y + currentHoleRect.height - 18 },
    { x: currentHoleRect.x + currentHoleRect.width - 18, y: currentHoleRect.y + 18 },
  ];
  for (const pt of candidates) {
    if (!pointInside(currentHoleRect, pt.x, pt.y)) continue;
    if (currentParentRect !== null && pointInside(currentParentRect, pt.x, pt.y)) continue;
    if (currentSubmenuRect !== null && pointInside(currentSubmenuRect, pt.x, pt.y)) continue;
    return pt;
  }
  return null;
}

function inspectCurrentState(): HostInspectorSnapshot {
  const appEl = doc.getElementById('app');
  const appStyle = appEl !== null ? g.getComputedStyle(appEl) : null;
  const maskImage = appStyle
    ? appStyle.webkitMaskImage || appStyle.maskImage || appStyle.getPropertyValue('-webkit-mask-image') || appStyle.getPropertyValue('mask-image')
    : '';
  const computedOccluded = isBrowserHostOccluded({
    interruptiveOverlayOpen: openDialogCount.value > 0,
    globalFeedbackOpen: globalFeedbackOpen.value,
    inAppMenuOpen: inAppMenuOpen.value,
  });

  let parentHit: HostHitProbe | null = null;
  if (currentParentRect !== null) {
    const px = currentParentRect.x + 24;
    const py = currentParentRect.y + 24;
    parentHit = probeAt(px, py);
  }

  let submenuHit: HostHitProbe | null = null;
  if (currentSubmenuRect !== null) {
    const sx = currentSubmenuRect.x + Math.floor(currentSubmenuRect.width / 2);
    const sy = currentSubmenuRect.y + Math.floor(currentSubmenuRect.height / 2);
    submenuHit = probeAt(sx, sy);
  }

  const uncoveredPt = findUncoveredHolePoint();
  const uncoveredHoleHit = uncoveredPt !== null ? probeAt(uncoveredPt.x, uncoveredPt.y) : null;

  return {
    computedOccluded,
    sentOccluded,
    openMenuCount: openMenuCount.value,
    openInAppMenuCount: openInAppMenuCount.value,
    openDialogCount: openDialogCount.value,
    anyMenuOpen: anyMenuOpen.value,
    inAppMenuOpen: inAppMenuOpen.value,
    hasSeeThroughClass: doc.documentElement.classList.contains('browser-see-through'),
    appHasMaskImage: Boolean(maskImage && maskImage !== 'none'),
    holeRect: currentHoleRect,
    parentRect: currentParentRect,
    submenuRect: currentSubmenuRect,
    primaryTargetRole,
    primaryTargetRect,
    parentHit,
    submenuHit,
    uncoveredHoleHit,
  };
}

function targetRegion(): SurfaceBox {
  return currentHoleRect ?? { x: 320, y: 64, width: 640, height: 480 };
}

function mountSecondaryFor(kind: HostSurfaceKind): void {
  const region = targetRegion();
  if (kind === 'host-table-context-submenu') {
    const parentBox = currentParentRect!;
    const subBox: SurfaceBox = {
      x: parentBox.x + parentBox.width + 4,
      y: parentBox.y + 28,
      width: 156,
      height: 136,
    };
    secondarySurfaceEl = mountFloatingBox('submenu', subBox, 1001);
    secondarySurfaceRelease = registerMenuSurface(secondarySurfaceEl);
    currentSubmenuRect = toBox(secondarySurfaceEl.getBoundingClientRect());
    primaryTargetRole = 'submenu';
    primaryTargetRect = currentSubmenuRect;
    return;
  }
  if (kind === 'host-file-context-flipped-submenu') {
    const parentBox = currentParentRect!;
    const subWidth = 152;
    const subBox: SurfaceBox = {
      x: Math.max(8, parentBox.x - subWidth - 4),
      y: parentBox.y + 12,
      width: subWidth,
      height: 136,
    };
    secondarySurfaceEl = mountFloatingBox('submenu', subBox, 1001);
    secondarySurfaceRelease = registerMenuSurface(secondarySurfaceEl);
    currentSubmenuRect = toBox(secondarySurfaceEl.getBoundingClientRect());
    primaryTargetRole = 'submenu';
    primaryTargetRect = currentSubmenuRect;
    return;
  }
  if (kind === 'host-modal-with-nested-flyout') {
    const pickerBox: SurfaceBox = {
      x: Math.max(16, region.x - 24),
      y: region.y + 44,
      width: 128,
      height: 156,
    };
    parentSurfaceEl = mountFloatingBox('parent-menu', pickerBox, 1300);
    parentSurfaceRelease = registerMenuSurface(parentSurfaceEl);
    currentParentRect = toBox(parentSurfaceEl.getBoundingClientRect());

    const flyoutBox: SurfaceBox = {
      x: currentParentRect.x + currentParentRect.width + 4,
      y: currentParentRect.y + 20,
      width: 112,
      height: 124,
    };
    secondarySurfaceEl = mountFloatingBox('nested-flyout', flyoutBox, 1301);
    currentSubmenuRect = toBox(secondarySurfaceEl.getBoundingClientRect());
    primaryTargetRole = 'nested-flyout';
    primaryTargetRect = currentSubmenuRect;
  }
}

async function applyHostSurface(kind: HostSurfaceKind): Promise<HostInspectorSnapshot> {
  clearHostSurfaces();
  await nextTick();
  const region = targetRegion();

  if (kind === 'host-clean') {
    await pendingOcclusionSync;
    return inspectCurrentState();
  }

  if (kind === 'host-table-context-parent') {
    const parentBox: SurfaceBox = {
      x: Math.max(12, region.x - 64),
      y: region.y + 36,
      width: 192,
      height: 148,
    };
    parentSurfaceEl = mountFloatingBox('parent-menu', parentBox, 1000);
    parentSurfaceRelease = registerMenuSurface(parentSurfaceEl);
    currentParentRect = toBox(parentSurfaceEl.getBoundingClientRect());
    primaryTargetRole = 'parent-menu';
    primaryTargetRect = {
      x: region.x + 8,
      y: currentParentRect.y + 12,
      width: Math.max(24, currentParentRect.x + currentParentRect.width - region.x - 12),
      height: currentParentRect.height - 24,
    };
  } else if (kind === 'host-table-context-submenu') {
    const parentBox: SurfaceBox = {
      x: Math.max(12, region.x - 140),
      y: region.y + 36,
      width: 180,
      height: 152,
    };
    parentSurfaceEl = mountFloatingBox('parent-menu', parentBox, 1000);
    parentSurfaceRelease = registerMenuSurface(parentSurfaceEl);
    currentParentRect = toBox(parentSurfaceEl.getBoundingClientRect());
    mountSecondaryFor(kind);
  } else if (kind === 'host-file-context-flipped-submenu') {
    const parentWidth = Math.min(168, Math.max(120, Math.floor(region.width * 0.45)));
    const parentBox: SurfaceBox = {
      x: region.x + region.width - parentWidth - 8,
      y: region.y + 40,
      width: parentWidth,
      height: 148,
    };
    parentSurfaceEl = mountFloatingBox('parent-menu', parentBox, 1000);
    parentSurfaceRelease = registerMenuSurface(parentSurfaceEl);
    currentParentRect = toBox(parentSurfaceEl.getBoundingClientRect());
    mountSecondaryFor(kind);
  } else if (kind === 'host-teleport-popover-select') {
    const popBox: SurfaceBox = {
      x: Math.max(12, region.x + 16),
      y: region.y + 28,
      width: Math.min(260, Math.max(160, region.width - 32)),
      height: 164,
    };
    parentSurfaceEl = mountFloatingBox('popover-select', popBox, 1000);
    trackedEl.value = parentSurfaceEl;
    trackedOpen.value = true;
    await nextTick();
    currentParentRect = toBox(parentSurfaceEl.getBoundingClientRect());
    primaryTargetRole = 'popover-select';
    primaryTargetRect = currentParentRect;
  } else if (kind === 'host-modal-dialog') {
    activeDialogToken = Symbol('settings-modal');
    pushDialog(activeDialogToken);
    const modalBox: SurfaceBox = {
      x: Math.max(24, region.x - 40),
      y: Math.max(24, region.y + 20),
      width: Math.min(480, region.width + 40),
      height: Math.min(340, region.height - 20),
    };
    modalBackdropEl = mountFloatingBox('modal-dialog', modalBox, 1200);
    currentParentRect = toBox(modalBackdropEl.getBoundingClientRect());
    primaryTargetRole = 'modal-dialog';
    primaryTargetRect = {
      x: Math.max(region.x + 8, currentParentRect.x + 8),
      y: Math.max(region.y + 8, currentParentRect.y + 8),
      width: 96,
      height: 80,
    };
  } else if (kind === 'host-modal-with-nested-flyout') {
    activeDialogToken = Symbol('settings-with-picker');
    pushDialog(activeDialogToken);
    const modalBox: SurfaceBox = {
      x: Math.max(20, region.x - 60),
      y: Math.max(20, region.y + 12),
      width: Math.min(520, region.width + 60),
      height: Math.min(380, region.height - 12),
    };
    modalBackdropEl = mountFloatingBox('modal-dialog', modalBox, 1200);
    mountSecondaryFor(kind);
  }

  await nextTick();
  await pendingOcclusionSync;
  return inspectCurrentState();
}

async function collapseAndReopenSecondaryLayer(kind: HostSurfaceKind): Promise<{
  whileCollapsed: HostInspectorSnapshot;
  afterReopen: HostInspectorSnapshot;
}> {
  if (kind === 'host-table-context-submenu' || kind === 'host-file-context-flipped-submenu') {
    secondarySurfaceRelease?.();
    secondarySurfaceRelease = null;
    secondarySurfaceEl?.remove();
    secondarySurfaceEl = null;
    currentSubmenuRect = null;
    primaryTargetRole = 'parent-menu';
    primaryTargetRect = currentParentRect;
  } else if (kind === 'host-modal-with-nested-flyout') {
    secondarySurfaceEl?.remove();
    secondarySurfaceEl = null;
    currentSubmenuRect = null;
    parentSurfaceRelease?.();
    parentSurfaceRelease = null;
    parentSurfaceEl?.remove();
    parentSurfaceEl = null;
    currentParentRect = modalBackdropEl ? toBox(modalBackdropEl.getBoundingClientRect()) : null;
    primaryTargetRole = 'modal-dialog';
    primaryTargetRect = currentParentRect;
  }
  await nextTick();
  await pendingOcclusionSync;
  const whileCollapsed = inspectCurrentState();

  mountSecondaryFor(kind);
  await nextTick();
  await pendingOcclusionSync;
  const afterReopen = inspectCurrentState();
  return { whileCollapsed, afterReopen };
}

async function bindBrowserViewport(
  browserId: string | null,
  panelBounds: SurfaceBox | null,
  device: BrowserDeviceState | undefined,
): Promise<void> {
  if (activeBrowserId !== null && activeBrowserId !== browserId) {
    setBrowserSeeThrough(activeBrowserId, null);
    await g.kimiDesktop.browserSetOccluded(activeBrowserId, false);
  }
  activeBrowserId = browserId;
  if (browserId === null || panelBounds === null) {
    currentHoleRect = null;
    if (browserId !== null) setBrowserSeeThrough(browserId, null);
    sentOccluded = false;
    return;
  }
  const hole = browserDeviceViewBounds(panelBounds, device);
  currentHoleRect = hole;
  setBrowserSeeThrough(browserId, hole);
  if (!hasBrowserSeeThrough(browserId)) {
    throw new Error(`Expected browserSeeThrough hole to be registered for ${browserId}`);
  }
  const shouldOcclude = isBrowserHostOccluded({
    interruptiveOverlayOpen: openDialogCount.value > 0,
    globalFeedbackOpen: globalFeedbackOpen.value,
    inAppMenuOpen: inAppMenuOpen.value,
  });
  sentOccluded = shouldOcclude;
  await g.kimiDesktop.browserSetOccluded(browserId, shouldOcclude);
}

async function setExternalNativeMenuOpen(open: boolean): Promise<void> {
  if (open) {
    if (externalMenuRelease === null) {
      externalMenuRelease = registerExternalMenuSurface();
    }
  } else if (externalMenuRelease !== null) {
    externalMenuRelease();
    externalMenuRelease = null;
  }
  await nextTick();
  await pendingOcclusionSync;
}

g.__hostHarness = {
  bindBrowserViewport,
  setExternalNativeMenuOpen,
  applyHostSurface,
  collapseAndReopenSecondaryLayer,
  inspectCurrentState,
};

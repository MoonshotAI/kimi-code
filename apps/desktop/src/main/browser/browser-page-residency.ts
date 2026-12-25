import { BaseWindow } from 'electron';
import type { Rectangle, WebContents, WebContentsView } from 'electron';

import type { MainWindow } from '../window/main-window';
import { windowViewStack } from '../window/window-view-stack';

type PagePlacement = 'unplaced' | 'host-visible' | 'host-hidden' | 'parked' | 'parked-lent';

interface PageResidencyState {
  initialized: boolean;
  displayed: boolean;
  placement: PagePlacement;
  bounds: Rectangle;
  activeCaptures: number;
}

const DEFAULT_PARKING_SIZE = { width: 1280, height: 720 } as const;

let backgroundWindow: BaseWindow | null = null;
const residencyStates = new WeakMap<WebContentsView, PageResidencyState>();
const frameHolds = new WeakMap<WebContents, number>();

function ensureState(view: WebContentsView): PageResidencyState {
  const existing = residencyStates.get(view);
  if (existing !== undefined) return existing;
  const created: PageResidencyState = {
    initialized: false,
    displayed: false,
    placement: 'unplaced',
    bounds: { x: 0, y: 0, width: DEFAULT_PARKING_SIZE.width, height: DEFAULT_PARKING_SIZE.height },
    activeCaptures: 0,
  };
  residencyStates.set(view, created);
  return created;
}

function liveBackgroundWindow(): BaseWindow | null {
  if (backgroundWindow !== null && backgroundWindow.isDestroyed()) {
    backgroundWindow = null;
  }
  return backgroundWindow;
}

function parkInBackgroundWindow(view: WebContentsView): BaseWindow {
  let parking = liveBackgroundWindow();
  if (parking === null) {
    parking = new BaseWindow({
      show: false,
      focusable: false,
      skipTaskbar: true,
      frame: false,
      width: DEFAULT_PARKING_SIZE.width,
      height: DEFAULT_PARKING_SIZE.height,
    });
    backgroundWindow = parking;
  }
  if (!parking.contentView.children.includes(view)) {
    parking.contentView.addChildView(view);
  }
  view.setVisible(true);
  return parking;
}

function removeFromBackgroundWindow(view: WebContentsView): void {
  const parking = liveBackgroundWindow();
  if (parking !== null && parking.contentView.children.includes(view)) {
    parking.contentView.removeChildView(view);
  }
}

function applyParkedBounds(view: WebContentsView, bounds: Rectangle): void {
  const parking = liveBackgroundWindow();
  if (parking !== null && parking.contentView.children.includes(view)) {
    const [width = DEFAULT_PARKING_SIZE.width, height = DEFAULT_PARKING_SIZE.height] = parking.getContentSize();
    if (bounds.width > width || bounds.height > height) {
      parking.setContentSize(Math.max(width, bounds.width), Math.max(height, bounds.height));
    }
  }
  view.setBounds({ ...bounds, x: 0, y: 0 });
}

function holdFrames(contents: WebContents): () => void {
  const holds = frameHolds.get(contents) ?? 0;
  frameHolds.set(contents, holds + 1);
  if (holds === 0) contents.beginFrameSubscription(false, () => {});
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const remaining = (frameHolds.get(contents) ?? 1) - 1;
    if (remaining > 0) {
      frameHolds.set(contents, remaining);
      return;
    }
    frameHolds.delete(contents);
    if (!contents.isDestroyed()) contents.endFrameSubscription();
  };
}

export function isBrowserPageDisplayed(view: WebContentsView | null): boolean {
  if (view === null) return false;
  const state = residencyStates.get(view);
  return state !== undefined && state.initialized && state.displayed;
}

export function resetBrowserPageResidency(view: WebContentsView | null): void {
  if (view === null) return;
  const state = residencyStates.get(view);
  if (state === undefined) return;
  state.initialized = false;
  state.displayed = false;
  state.placement = 'unplaced';
}

export function syncBrowserPageResidency(
  host: MainWindow | null,
  view: WebContentsView,
  visible: boolean,
  bounds: Rectangle,
): void {
  liveBackgroundWindow();
  const state = ensureState(view);
  state.bounds = bounds;
  if (host !== null && (!state.initialized || state.displayed !== visible)) {
    state.initialized = true;
    state.displayed = visible;
    const stack = windowViewStack(host);
    if (visible) {
      view.setBounds(bounds);
      removeFromBackgroundWindow(view);
      stack.attachPage(view);
      view.setVisible(true);
      state.placement = 'host-visible';
    } else if (stack.hasPage(view)) {
      const wasFocused = view.webContents.isFocused();
      view.setVisible(false);
      if (wasFocused && host.isFocused()) host.webContents.focus();
      state.placement = 'host-hidden';
    } else {
      parkInBackgroundWindow(view);
      state.placement = 'parked';
    }
  }
  const parking = liveBackgroundWindow();
  const isParked = parking !== null && parking.contentView.children.includes(view);
  if ((state.initialized && !state.displayed) || isParked) {
    applyParkedBounds(view, bounds);
  } else if (state.initialized && state.displayed) {
    view.setBounds(bounds);
  }
}

export function holdBrowserPageRendering(
  host: MainWindow | null,
  view: WebContentsView | null,
  isLiveView: () => boolean,
  onResidencyChanged: () => void,
): () => void {
  if (host === null || view === null || !isLiveView()) return () => {};
  const state = residencyStates.get(view);
  if (state === undefined || !state.initialized) return () => {};
  const stack = windowViewStack(host);
  state.activeCaptures += 1;

  let releaseFrames: (() => void) | null = null;
  const holdOffscreenFrames = (): void => {
    releaseFrames ??= holdFrames(view.webContents);
  };

  const moveOut = (): void => {
    if (!isLiveView()) return;
    holdOffscreenFrames();
    if (!stack.hasPage(view)) return;
    stack.detachPage(view);
    parkInBackgroundWindow(view);
    state.placement = state.displayed ? 'parked-lent' : 'parked';
    applyParkedBounds(view, state.bounds);
    onResidencyChanged();
  };

  const moveBack = (): void => {
    if (state.placement !== 'parked-lent') return;
    if (host.isDestroyed() || !isLiveView() || !state.displayed || stack.hasPage(view)) {
      state.placement = 'parked';
      return;
    }
    view.setBounds(state.bounds);
    removeFromBackgroundWindow(view);
    stack.attachPage(view);
    view.setVisible(true);
    state.placement = 'host-visible';
    onResidencyChanged();
  };

  if (!state.displayed) holdOffscreenFrames();
  if (!host.isVisible()) moveOut();
  host.on('minimize', moveOut);
  host.on('hide', moveOut);
  host.on('restore', moveBack);
  host.on('show', moveBack);

  let released = false;
  return () => {
    if (released) return;
    released = true;
    host.removeListener('minimize', moveOut);
    host.removeListener('hide', moveOut);
    host.removeListener('restore', moveBack);
    host.removeListener('show', moveBack);
    releaseFrames?.();
    state.activeCaptures -= 1;
    if (state.activeCaptures > 0) return;
    moveBack();
  };
}

export function detachBrowserPageView(host: MainWindow | null, view: WebContentsView): void {
  residencyStates.delete(view);
  if (host !== null && !host.isDestroyed()) {
    windowViewStack(host).detachPage(view);
  }
  removeFromBackgroundWindow(view);
}

export function destroyBrowserPageResidency(): void {
  const parking = liveBackgroundWindow();
  if (parking !== null) parking.destroy();
  backgroundWindow = null;
}

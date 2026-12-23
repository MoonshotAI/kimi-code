import { createRenderer, defineComponent, effectScope, nextTick, reactive, ssrContextKey, watchEffect } from 'vue';
import { beforeEach, expect, it, vi } from 'vitest';
import {
  inAppMenuOpen,
  inAppToastOpen,
  inAppTooltipOpen,
  registerExternalMenuSurface,
  registerMenuSurface,
  registerToastSurface,
  registerTooltipSurface,
} from '../../src/renderer/ui';
import {
  isBrowserHostFloatingOccluded,
  isBrowserHostModalOccluded,
} from '../../src/renderer/lib/browserHostOcclusion';
import { asBrowserBounds, EMPTY_BROWSER_STATE, type BrowserState } from '../../src/shared/browser';
import { browserDeviceViewBounds } from '../../src/shared/browser-device';
import { roundedCoverPath, setBrowserSeeThroughCover } from '../../src/renderer/lib/browserSeeThrough';
import { cornerCurvature } from '../../src/renderer/composables/browserSeeThroughCover';

const native = vi.hoisted(() => ({ bridge: null as unknown }));

vi.mock('vue-i18n', async () => {
  const { ref } = await import('vue');
  return { useI18n: () => ({ t: (key: string) => key, locale: ref('en') }) };
});
vi.mock('../../src/renderer/features', () => ({ useComposerBrowserReferenceHost: () => null }));
vi.mock('../../src/renderer/client/composables', () => ({ useConfirmDialog: () => ({ confirm: async () => {} }) }));
vi.mock('../../src/renderer/lib/browserPermissions', async () => {
  const { ref } = await import('vue');
  return { browserPermissionRequests: ref([]), useBrowserPermissionDialog: () => () => {} };
});
vi.mock('../../src/renderer/lib/browserOverlayMenu', async () => {
  const { ref } = await import('vue');
  return { registerBrowserOverlayMenu: () => ({ open: ref(false), toggle: () => {}, close: () => {}, refresh: () => {}, dispose: () => {} }) };
});
vi.mock('../../src/renderer/lib/nativeBrowser', () => ({ getNativeBrowserBridge: () => native.bridge }));

import PanelBrowserTab from '../../src/renderer/components/browser/PanelBrowserTab.vue';
import panelBrowserTabSource from '../../src/renderer/components/browser/PanelBrowserTab.vue?raw';

const renderer = createRenderer<object, object>({
  patchProp() {}, insert() {}, remove() {}, createElement: () => ({}), createText: () => ({}), createComment: () => ({}),
  setText() {}, setElementText() {}, parentNode: () => null, nextSibling: () => null,
});
let frames: Array<() => void> = [];
let root: { classes: Set<string>; properties: Map<string, string>; classList: unknown; style: unknown };
let rect = { x: 320, y: 48, width: 640, height: 480 };

beforeEach(() => {
  frames = [];
  rect = { x: 320, y: 48, width: 640, height: 480 };
  const classes = new Set<string>();
  const properties = new Map<string, string>();
  root = {
    classes,
    properties,
    classList: { add: (name: string) => classes.add(name), remove: (name: string) => classes.delete(name) },
    style: { setProperty: (name: string, value: string) => properties.set(name, value), removeProperty: (name: string) => properties.delete(name) },
  };
  vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn() });
  vi.stubGlobal('document', { addEventListener: vi.fn(), removeEventListener: vi.fn(), visibilityState: 'visible', documentElement: root });
  vi.stubGlobal('getComputedStyle', () => ({ getPropertyValue: () => '' }));
  vi.stubGlobal('requestAnimationFrame', (callback: () => void) => frames.push(callback));
  vi.stubGlobal('cancelAnimationFrame', () => {});
});

async function settle(): Promise<void> {
  for (let round = 0; round < 3; round++) {
    await Promise.resolve();
    await nextTick();
    while (frames.length > 0) for (const callback of frames.splice(0)) callback();
  }
}

const PAGE_STATE: BrowserState = { ...EMPTY_BROWSER_STATE, url: 'https://example.com/', renderable: true };

function mountTab(initial: BrowserState = PAGE_STATE, active = true, browserId = 'browser-1', ownRect: typeof rect | null = null) {
  let release!: () => void;
  let publish: (next: BrowserState) => void = () => {};
  const holeAtRaise: Array<Record<string, string>> = [];
  const bridge = {
    getBrowserState: vi.fn(async () => ({ ...initial })),
    onBrowserState: vi.fn((listener: (browserId: string, next: BrowserState) => void) => { publish = next => listener(browserId, next); return () => {}; }),
    browserSetOccluded: vi.fn((_browserId: string, occluded: boolean) => {
      if (!occluded) return new Promise<void>((resolve) => { release = resolve; });
      holeAtRaise.push(root.classes.has('browser-see-through') ? hole() : {});
      return Promise.resolve();
    }),
    browserSetVisible: vi.fn(),
    browserSetBounds: vi.fn(),
  };
  native.bridge = new Proxy(bridge, { get: (target, key) => (key in target ? target[key as keyof typeof target] : vi.fn()) });
  const props = reactive({ browserId, active, occluded: false, floatingOccluded: false });
  let state!: { viewportEl: { value: unknown } };
  const app = renderer.createApp(defineComponent(() => {
    state = (PanelBrowserTab as unknown as { setup: (props: unknown, context: unknown) => typeof state }).setup(props, { expose() {}, emit() {} });
    return () => null;
  }));
  app.provide(ssrContextKey, {});
  app.mount({});
  state.viewportEl.value = { getBoundingClientRect: () => ownRect ?? rect };
  return { app, props, bridge, holeAtRaise, release: () => release(), publish: (next: BrowserState) => publish(next) };
}

function hole(): Record<string, string> {
  return Object.fromEntries([...root.properties].filter(([name]) => name.startsWith('--browser-hole-')));
}

function cover(): Record<string, string> {
  return Object.fromEntries([...root.properties].filter(([name]) => name.startsWith('--browser-cover-')));
}

const VIEWPORT_HOLE = { '--browser-hole-x': '320px', '--browser-hole-y': '48px', '--browser-hole-w': '640px', '--browser-hole-h': '480px' };

it('keeps the hole over a shown page so the app renderer can rise above it at once', async () => {
  const { app, props, bridge, holeAtRaise } = mountTab();
  await settle();
  expect(root.classes.has('browser-see-through')).toBe(true);
  expect(hole()).toEqual(VIEWPORT_HOLE);
  expect(bridge.browserSetOccluded).not.toHaveBeenCalled();
  bridge.browserSetVisible.mockClear();
  props.occluded = true;
  await nextTick();
  expect(bridge.browserSetOccluded).toHaveBeenCalledExactlyOnceWith('browser-1', true);
  expect(holeAtRaise).toEqual([VIEWPORT_HOLE]);
  await settle();
  expect(bridge.browserSetVisible).not.toHaveBeenCalledWith('browser-1', false);
  app.unmount();
  expect(root.classes.has('browser-see-through')).toBe(false);
  expect(bridge.browserSetOccluded).toHaveBeenLastCalledWith('browser-1', false);
});

it('rises above the page with focus preservation while the app renderer draws the chat card over it', async () => {
  const { app, props, bridge, holeAtRaise, release } = mountTab();
  await settle();
  props.floatingOccluded = isBrowserHostFloatingOccluded({ inAppMenuOpen: false, chatCardOverPage: true });
  await nextTick();
  expect(bridge.browserSetOccluded).toHaveBeenCalledExactlyOnceWith('browser-1', true, true);
  expect(holeAtRaise).toEqual([VIEWPORT_HOLE]);
  props.floatingOccluded = isBrowserHostFloatingOccluded({ inAppMenuOpen: false, chatCardOverPage: false });
  await nextTick();
  expect(bridge.browserSetOccluded).toHaveBeenLastCalledWith('browser-1', false);
  release();
  await settle();
  expect(hole()).toEqual(VIEWPORT_HOLE);
  app.unmount();
});

it('waits two frames before rising when the hole is punched together with the dialog', async () => {
  const { app, props, bridge, holeAtRaise } = mountTab(PAGE_STATE, false);
  await settle();
  expect(root.classes.has('browser-see-through')).toBe(false);
  props.active = true;
  props.occluded = true;
  await nextTick();
  expect(root.classes.has('browser-see-through')).toBe(true);
  expect(bridge.browserSetOccluded).not.toHaveBeenCalled();
  for (const callback of frames.splice(0)) callback();
  expect(bridge.browserSetOccluded).not.toHaveBeenCalled();
  for (const callback of frames.splice(0)) callback();
  expect(bridge.browserSetOccluded).toHaveBeenCalledExactlyOnceWith('browser-1', true);
  expect(holeAtRaise).toEqual([VIEWPORT_HOLE]);
  app.unmount();
});

it('moves the hole with the viewport when the window resizes during the dialog', async () => {
  const { app, props } = mountTab();
  await settle();
  props.occluded = true;
  await settle();
  rect = { x: 400, y: 48, width: 800, height: 560 };
  const resize = (window.addEventListener as ReturnType<typeof vi.fn>).mock.calls.find(([event]) => event === 'resize')![1] as () => void;
  resize();
  await settle();
  expect(hole()).toEqual({ '--browser-hole-x': '400px', '--browser-hole-y': '48px', '--browser-hole-w': '800px', '--browser-hole-h': '560px' });
  app.unmount();
});

it('fits the hole to the emulated device view inside the responsive inset', async () => {
  const device = {
    profileId: 'responsive', orientation: 'portrait', width: 400, height: 300, deviceScaleFactor: 2, mobile: false, touch: false,
    scaleMode: 'fit', requestedScale: 1, displayScale: 1, maxDisplayScale: 1,
  } as const;
  const { app, bridge } = mountTab({ ...PAGE_STATE, device });
  await settle();
  expect(bridge.browserSetBounds).toHaveBeenLastCalledWith('browser-1', { x: 344, y: 72, width: 592, height: 432 });
  expect(hole()).toEqual({ '--browser-hole-x': '440px', '--browser-hole-y': '138px', '--browser-hole-w': '400px', '--browser-hole-h': '300px' });
  app.unmount();
});

function holeEdges(): { left: number; top: number; right: number; bottom: number } {
  const [x, y, w, h] = ['x', 'y', 'w', 'h'].map(key => Number.parseFloat(root.properties.get(`--browser-hole-${key}`) ?? ''));
  return { left: x!, top: y!, right: x! + w!, bottom: y! + h! };
}

function sentBounds(bridge: { browserSetBounds: ReturnType<typeof vi.fn> }): { x: number; y: number; width: number; height: number } {
  return bridge.browserSetBounds.mock.calls.at(-1)![1] as { x: number; y: number; width: number; height: number };
}

it('rounds the hole to the page view bounds when the viewport sits on fractional pixels', async () => {
  for (const fractional of [
    { x: 1106.5, y: 97.5, width: 319.5, height: 967.5 },
    { x: 855.5, y: 97.5, width: 584.5, height: 802.5 },
    { x: 777.2727, y: 88.6364, width: 531.8182, height: 729.5455 },
    { x: 1067.7778, y: 108.3333, width: 532.2222, height: 891.6667 },
    { x: 320.4, y: 48.4, width: 640.2, height: 480.2 },
  ]) {
    rect = fractional;
    const { app, bridge } = mountTab();
    await settle();
    const view = sentBounds(bridge);
    expect(Object.values(view).every(Number.isInteger)).toBe(true);
    expect(view).toEqual(asBrowserBounds(fractional));
    expect(holeEdges()).toEqual({ left: view.x, top: view.y, right: view.x + view.width, bottom: view.y + view.height });
    app.unmount();
  }
});

it('keeps the fractional hole on the emulated device view the main process lays out', async () => {
  const phone = {
    profileId: 'iphone-se', orientation: 'portrait', width: 375, height: 667, deviceScaleFactor: 2, mobile: true, touch: true,
    scaleMode: 'fit', requestedScale: 1, displayScale: 0.75, maxDisplayScale: 0.75,
  } as const;
  const responsive = { ...phone, profileId: 'responsive', width: 401, height: 301, mobile: false, touch: false, displayScale: 1, maxDisplayScale: 1 } as const;
  for (const device of [phone, responsive]) {
    rect = { x: 1106.5, y: 97.5, width: 619.5, height: 967.5 };
    const { app, bridge } = mountTab({ ...PAGE_STATE, device });
    await settle();
    const view = browserDeviceViewBounds(sentBounds(bridge), device);
    const edges = holeEdges();
    expect(Object.values(edges).every(Number.isInteger)).toBe(true);
    expect(edges).toEqual({ left: view.x, top: view.y, right: view.x + view.width, bottom: view.y + view.height });
    app.unmount();
  }
});

it('keeps the hole after the dialog closes and drops it once the hidden page is back below the app renderer', async () => {
  const { app, props, bridge, release } = mountTab();
  await settle();
  props.occluded = true;
  await settle();
  props.occluded = false;
  await settle();
  expect(bridge.browserSetOccluded).toHaveBeenLastCalledWith('browser-1', false);
  expect(hole()).toEqual(VIEWPORT_HOLE);
  release();
  await settle();
  expect(hole()).toEqual(VIEWPORT_HOLE);
  props.occluded = true;
  await settle();
  props.active = false;
  props.occluded = false;
  await settle();
  expect(bridge.browserSetOccluded).toHaveBeenLastCalledWith('browser-1', false);
  expect(root.classes.has('browser-see-through')).toBe(true);
  release();
  await settle();
  expect(root.classes.has('browser-see-through')).toBe(false);
  expect(hole()).toEqual({});
  app.unmount();
});

it('keeps the app renderer raised while the tab is switched away and back under an open dialog', async () => {
  const { app, props, bridge } = mountTab();
  await settle();
  props.occluded = true;
  await settle();
  props.active = false;
  await settle();
  expect(bridge.browserSetVisible).toHaveBeenLastCalledWith('browser-1', false);
  expect(bridge.browserSetOccluded).toHaveBeenCalledExactlyOnceWith('browser-1', true);
  expect(root.classes.has('browser-see-through')).toBe(false);
  props.active = true;
  await settle();
  expect(bridge.browserSetOccluded).toHaveBeenCalledExactlyOnceWith('browser-1', true);
  expect(hole()).toEqual(VIEWPORT_HOLE);
  props.occluded = false;
  await settle();
  expect(bridge.browserSetOccluded).toHaveBeenLastCalledWith('browser-1', false);
  app.unmount();
});

it('follows the shown tab when tabs are switched back and forth before the app renderer is lowered', async () => {
  const first = mountTab(PAGE_STATE, true, 'browser-1');
  const second = mountTab(PAGE_STATE, false, 'browser-2', { x: 40, y: 60, width: 300, height: 200 });
  const secondHole = { '--browser-hole-x': '40px', '--browser-hole-y': '60px', '--browser-hole-w': '300px', '--browser-hole-h': '200px' };
  const show = async (shown: typeof first, hidden: typeof first): Promise<void> => {
    hidden.props.active = false;
    shown.props.active = true;
    await settle();
  };
  await settle();
  first.props.occluded = true;
  second.props.occluded = true;
  await settle();
  await show(second, first);
  await show(first, second);
  expect(first.bridge.browserSetOccluded).toHaveBeenCalledExactlyOnceWith('browser-1', true);
  expect(second.bridge.browserSetOccluded).toHaveBeenCalledExactlyOnceWith('browser-2', true);
  first.props.occluded = false;
  second.props.occluded = false;
  await settle();
  expect(first.bridge.browserSetOccluded).toHaveBeenLastCalledWith('browser-1', false);
  expect(second.bridge.browserSetOccluded).toHaveBeenLastCalledWith('browser-2', false);
  expect(hole()).toEqual(VIEWPORT_HOLE);
  await show(second, first);
  expect(hole()).toEqual(secondHole);
  await show(first, second);
  expect(hole()).toEqual(VIEWPORT_HOLE);
  await show(second, first);
  expect(hole()).toEqual(secondHole);
  first.release();
  second.release();
  await settle();
  expect(hole()).toEqual(secondHole);
  first.app.unmount();
  second.app.unmount();
  expect(root.classes.has('browser-see-through')).toBe(false);
});

it('punches no hole where the app renderer draws the tab itself', async () => {
  for (const initial of [EMPTY_BROWSER_STATE, { ...PAGE_STATE, error: 'net::ERR_FAILED' }]) {
    const { app, props, bridge } = mountTab(initial);
    await settle();
    props.occluded = true;
    await settle();
    expect(bridge.browserSetOccluded).toHaveBeenCalledExactlyOnceWith('browser-1', true);
    expect(root.classes.has('browser-see-through')).toBe(false);
    app.unmount();
  }
});

it('never punches a hole for an inactive tab', async () => {
  const { app, props, bridge } = mountTab(PAGE_STATE, false);
  await settle();
  props.occluded = true;
  await settle();
  expect(bridge.browserSetOccluded).not.toHaveBeenCalled();
  expect(root.classes.has('browser-see-through')).toBe(false);
  app.unmount();
});

it('waits for the native page to become renderable before punching the hole', async () => {
  const restoring = { ...EMPTY_BROWSER_STATE, url: 'https://example.com/', loading: true };
  const { app, props, publish } = mountTab(restoring);
  await settle();
  props.occluded = true;
  await settle();
  expect(root.classes.has('browser-see-through')).toBe(false);
  publish({ ...restoring, renderable: true });
  await settle();
  expect(hole()).toEqual(VIEWPORT_HOLE);
  app.unmount();
});

it('paints the floating chat back over the hole while it covers the browser', async () => {
  const { app } = mountTab();
  await settle();
  expect(cover()).toEqual({ '--browser-cover-x': '0px', '--browser-cover-y': '0px', '--browser-cover-w': '0px', '--browser-cover-h': '0px' });
  setBrowserSeeThroughCover({ x: 699, y: 113.5, width: 420, height: 560 });
  expect(cover()).toEqual({ '--browser-cover-x': '699px', '--browser-cover-y': '113.5px', '--browser-cover-w': '420px', '--browser-cover-h': '560px' });
  expect(hole()).toEqual(VIEWPORT_HOLE);
  setBrowserSeeThroughCover(null);
  expect(cover()['--browser-cover-w']).toBe('0px');
  app.unmount();
  expect(root.properties.size).toBe(0);
});

it('paints a rounded floating chat back with its rounded shape, so the corners show the page', async () => {
  const { app } = mountTab();
  await settle();
  setBrowserSeeThroughCover({ x: 699, y: 113.5, width: 420, height: 560, radius: 32, curvature: 1.5 });
  const image = root.properties.get('--browser-cover-image') ?? '';
  expect(image.startsWith('url("data:image/svg+xml,')).toBe(true);
  expect(decodeURIComponent(image)).toContain(roundedCoverPath(420, 560, 32, 1.5));
  setBrowserSeeThroughCover({ x: 699, y: 113.5, width: 420, height: 560 });
  expect(root.properties.has('--browser-cover-image')).toBe(false);
  setBrowserSeeThroughCover({ x: 699, y: 113.5, width: 420, height: 560, radius: 32 });
  app.unmount();
  expect(root.properties.size).toBe(0);
});

it('traces each corner of the cover along the card corner curve', () => {
  const points = (path: string) => path.slice(1, -1).split('L').map((pair) => pair.split(' ').map(Number) as [number, number]);
  const round = points(roundedCoverPath(100, 80, 20, 1));
  expect(round[0]).toEqual([80, 0]);
  expect(round.at(-1)).toEqual([20, 0]);
  for (const [x, y] of round) {
    expect(x).toBeGreaterThanOrEqual(0);
    expect(x).toBeLessThanOrEqual(100);
    expect(y).toBeGreaterThanOrEqual(0);
    expect(y).toBeLessThanOrEqual(80);
  }
  const middle = (path: string) => points(path)[6]!;
  const [roundX, roundY] = middle(roundedCoverPath(100, 80, 20, 1));
  expect(Math.hypot(roundX - 80, roundY - 20)).toBeCloseTo(20, 1);
  const [squircleX] = middle(roundedCoverPath(100, 80, 20, 2));
  expect(squircleX).toBeGreaterThan(roundX);
  expect(points(roundedCoverPath(100, 30, 40))[0]).toEqual([85, 0]);
});

it('reads the card corner shape as a superellipse curvature', () => {
  expect(cornerCurvature('superellipse(1.5)')).toBe(1.5);
  expect(cornerCurvature('squircle')).toBe(2);
  expect(cornerCurvature('round')).toBe(1);
  expect(cornerCurvature('')).toBe(1);
  expect(cornerCurvature('superellipse(-1)')).toBe(1);
});

it('keeps the native page clear of the expanded panel composer', () => {
  const shellRule = /\.panel-browser \{[^}]*\}/.exec(panelBrowserTabSource)?.[0] ?? '';
  expect(shellRule).toContain('padding-bottom: var(--pfc-host-h, 0px);');
  expect(shellRule).toContain('box-sizing: border-box;');
});

it('raises the host renderer over the browser hole for in-app parent menus and submenus without raising for native overlay menus', async () => {
  const { app, props, bridge, holeAtRaise, release } = mountTab();
  await settle();
  const scope = effectScope();
  scope.run(() => {
    watchEffect(() => {
      props.occluded = isBrowserHostModalOccluded({
        interruptiveOverlayOpen: false,
        globalFeedbackOpen: false,
      });
      props.floatingOccluded = isBrowserHostFloatingOccluded({
        inAppMenuOpen: inAppMenuOpen.value,
        inAppTooltipOpen: inAppTooltipOpen.value,
      });
    });
  });
  await settle();
  expect(bridge.browserSetOccluded).not.toHaveBeenCalled();

  const closeNativeMenu = registerExternalMenuSurface();
  await settle();
  expect(bridge.browserSetOccluded).not.toHaveBeenCalled();
  closeNativeMenu();
  await settle();

  const closeParentMenu = registerMenuSurface({ contains: () => false });
  await settle();
  expect(bridge.browserSetOccluded).toHaveBeenCalledExactlyOnceWith('browser-1', true, true);
  expect(holeAtRaise).toEqual([VIEWPORT_HOLE]);

  const closeSubmenu = registerMenuSurface({ contains: () => false });
  await settle();
  expect(bridge.browserSetOccluded).toHaveBeenCalledTimes(1);

  closeSubmenu();
  await settle();
  expect(bridge.browserSetOccluded).toHaveBeenCalledTimes(1);
  expect(root.classes.has('browser-see-through')).toBe(true);

  closeParentMenu();
  await settle();
  expect(bridge.browserSetOccluded).toHaveBeenLastCalledWith('browser-1', false);
  release();
  await settle();
  scope.stop();
  app.unmount();
});

it('raises the host renderer with focus preservation for tooltips and hover cards and upgrades to modal occlusion cleanly', async () => {
  const { app, props, bridge, holeAtRaise, release } = mountTab();
  await settle();
  const modalState = reactive({ dialogOpen: false });
  const scope = effectScope();
  scope.run(() => {
    watchEffect(() => {
      props.occluded = isBrowserHostModalOccluded({
        interruptiveOverlayOpen: modalState.dialogOpen,
        globalFeedbackOpen: false,
      });
      props.floatingOccluded = isBrowserHostFloatingOccluded({
        inAppMenuOpen: inAppMenuOpen.value,
        inAppTooltipOpen: inAppTooltipOpen.value,
      });
    });
  });
  await settle();
  expect(bridge.browserSetOccluded).not.toHaveBeenCalled();

  const closeBrowserRefTooltip = registerTooltipSurface();
  await settle();
  expect(props.occluded).toBe(false);
  expect(props.floatingOccluded).toBe(true);
  expect(bridge.browserSetOccluded).toHaveBeenCalledExactlyOnceWith('browser-1', true, true);
  expect(holeAtRaise).toEqual([VIEWPORT_HOLE]);

  modalState.dialogOpen = true;
  await settle();
  expect(props.occluded).toBe(true);
  expect(bridge.browserSetOccluded).toHaveBeenLastCalledWith('browser-1', true);

  modalState.dialogOpen = false;
  await settle();
  expect(props.occluded).toBe(false);
  expect(props.floatingOccluded).toBe(true);
  expect(bridge.browserSetOccluded).toHaveBeenLastCalledWith('browser-1', true, true);

  closeBrowserRefTooltip();
  await settle();
  expect(bridge.browserSetOccluded).toHaveBeenLastCalledWith('browser-1', false);
  release();
  await settle();
  scope.stop();
  app.unmount();
});

it('downgrades an inactive tab from focus-capturing modal occlusion to focus-preserving tooltip occlusion', async () => {
  const first = mountTab(PAGE_STATE, true, 'browser-1');
  const second = mountTab(PAGE_STATE, false, 'browser-2', { x: 40, y: 60, width: 300, height: 200 });
  await settle();

  first.props.occluded = true;
  second.props.occluded = true;
  await settle();
  expect(first.bridge.browserSetOccluded).toHaveBeenLastCalledWith('browser-1', true);

  first.props.active = false;
  second.props.active = true;
  await settle();
  expect(second.bridge.browserSetOccluded).toHaveBeenLastCalledWith('browser-2', true);

  first.props.occluded = false;
  second.props.occluded = false;
  first.props.floatingOccluded = true;
  second.props.floatingOccluded = true;
  await settle();
  expect(first.bridge.browserSetOccluded).toHaveBeenLastCalledWith('browser-1', true, true);
  expect(second.bridge.browserSetOccluded).toHaveBeenLastCalledWith('browser-2', true, true);

  first.props.floatingOccluded = false;
  second.props.floatingOccluded = false;
  await settle();
  expect(first.bridge.browserSetOccluded).toHaveBeenLastCalledWith('browser-1', false);
  expect(second.bridge.browserSetOccluded).toHaveBeenLastCalledWith('browser-2', false);

  first.release();
  second.release();
  await settle();
  first.app.unmount();
  second.app.unmount();
});

it('keeps the host renderer lowered when non-modal toasts open so browser pages retain native pointer and wheel interaction', async () => {
  const { app, props, bridge } = mountTab();
  await settle();
  const scope = effectScope();
  scope.run(() => {
    watchEffect(() => {
      props.occluded = isBrowserHostModalOccluded({
        interruptiveOverlayOpen: false,
        globalFeedbackOpen: false,
      });
      props.floatingOccluded = isBrowserHostFloatingOccluded({
        inAppMenuOpen: inAppMenuOpen.value,
        inAppTooltipOpen: inAppTooltipOpen.value,
      });
    });
  });
  await settle();
  expect(bridge.browserSetOccluded).not.toHaveBeenCalled();

  const closeWarningToast = registerToastSurface();
  await settle();
  expect(inAppToastOpen.value).toBe(true);
  expect(props.occluded).toBe(false);
  expect(props.floatingOccluded).toBe(false);
  expect(bridge.browserSetOccluded).not.toHaveBeenCalled();

  closeWarningToast();
  await settle();
  expect(inAppToastOpen.value).toBe(false);
  expect(bridge.browserSetOccluded).not.toHaveBeenCalled();
  scope.stop();
  app.unmount();
});

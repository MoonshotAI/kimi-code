import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick, ref } from 'vue';

import {
  anyMenuOpen,
  inAppMenuOpen,
  isInOpenMenuSurface,
  openInAppMenuCount,
  openMenuCount,
  registerExternalMenuSurface,
  registerMenuSurface,
  trackMenuSurface,
  type MenuSurfaceElement,
} from '../../../src/renderer/ui/composables/menuStack';
import {
  inAppToastOpen,
  inAppTooltipOpen,
  openToastCount,
  openTooltipCount,
  registerToastSurface,
  registerTooltipSurface,
  trackToastSurface,
  trackTooltipSurface,
} from '../../../src/renderer/ui/composables/tooltipStack';

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
});

function fakeEl(children: Set<unknown> = new Set()): MenuSurfaceElement {
  const el: MenuSurfaceElement = {
    contains: (other) => other === el || children.has(other),
  };
  return el;
}

describe('registerMenuSurface', () => {
  it('counts open surfaces and flips anyMenuOpen', () => {
    expect(anyMenuOpen.value).toBe(false);
    const releaseA = registerMenuSurface(fakeEl());
    const releaseB = registerMenuSurface(fakeEl());
    expect(openMenuCount.value).toBe(2);
    expect(anyMenuOpen.value).toBe(true);
    releaseA();
    expect(anyMenuOpen.value).toBe(true);
    releaseB();
    expect(openMenuCount.value).toBe(0);
    expect(anyMenuOpen.value).toBe(false);
  });

  it('release is idempotent', () => {
    const release = registerMenuSurface(fakeEl());
    release();
    release();
    expect(openMenuCount.value).toBe(0);
  });

  it('tracks an external native menu without a local containing surface or raising inAppMenuOpen', () => {
    const release = registerExternalMenuSurface();
    expect(openMenuCount.value).toBe(1);
    expect(anyMenuOpen.value).toBe(true);
    expect(openInAppMenuCount.value).toBe(0);
    expect(inAppMenuOpen.value).toBe(false);
    expect(isInOpenMenuSurface(fakeEl())).toBe(false);
    release();
    release();
    expect(openMenuCount.value).toBe(0);
    expect(openInAppMenuCount.value).toBe(0);
  });

  it('keeps inAppMenuOpen true across parent menu and submenu transitions until the parent menu closes', () => {
    expect(inAppMenuOpen.value).toBe(false);
    const releaseParent = registerMenuSurface(fakeEl());
    expect(openInAppMenuCount.value).toBe(1);
    expect(inAppMenuOpen.value).toBe(true);

    const releaseSubmenu = registerMenuSurface(fakeEl());
    expect(openInAppMenuCount.value).toBe(2);
    expect(inAppMenuOpen.value).toBe(true);

    releaseSubmenu();
    expect(openInAppMenuCount.value).toBe(1);
    expect(inAppMenuOpen.value).toBe(true);

    releaseParent();
    expect(openInAppMenuCount.value).toBe(0);
    expect(inAppMenuOpen.value).toBe(false);
  });
});

describe('isInOpenMenuSurface', () => {
  it('matches the surface itself and its descendants only', () => {
    const child = fakeEl();
    const surface = fakeEl(new Set([child]));
    const outsider = fakeEl();
    const release = registerMenuSurface(surface);
    expect(isInOpenMenuSurface(surface)).toBe(true);
    expect(isInOpenMenuSurface(child)).toBe(true);
    expect(isInOpenMenuSurface(outsider)).toBe(false);
    expect(isInOpenMenuSurface(null)).toBe(false);
    release();
    expect(isInOpenMenuSurface(child)).toBe(false);
  });
});

describe('trackMenuSurface', () => {
  it('registers while open and releases on close', async () => {
    const panel = fakeEl();
    const open = ref(false);
    const el = ref<unknown>(null);
    trackMenuSurface(open, el);

    open.value = true;
    el.value = panel;
    await nextTick();
    expect(openMenuCount.value).toBe(1);

    open.value = false;
    el.value = null;
    await nextTick();
    expect(openMenuCount.value).toBe(0);
  });

  it('follows the panel element when it is replaced mid-open', async () => {
    const first = fakeEl();
    const second = fakeEl();
    const open = ref(true);
    const el = ref<unknown>(first);
    trackMenuSurface(open, el);
    await nextTick();
    expect(isInOpenMenuSurface(first)).toBe(true);

    el.value = second;
    await nextTick();
    expect(openMenuCount.value).toBe(1);
    expect(isInOpenMenuSurface(first)).toBe(false);
    expect(isInOpenMenuSurface(second)).toBe(true);

    open.value = false;
    el.value = null;
    await nextTick();
    expect(openMenuCount.value).toBe(0);
  });

  it('stays closed-tracked when open flips back before the flush', async () => {
    const open = ref(false);
    const el = ref<unknown>(fakeEl());
    trackMenuSurface(open, el);
    open.value = true;
    open.value = false;
    await nextTick();
    expect(openMenuCount.value).toBe(0);
  });

  it('ignores panel values that are not elements', async () => {
    const open = ref(true);
    const el = ref<unknown>({ not: 'an-element' });
    trackMenuSurface(open, el);
    await nextTick();
    expect(openMenuCount.value).toBe(0);
  });
});

describe('registerTooltipSurface and trackTooltipSurface', () => {
  it('raises inAppTooltipOpen without flipping anyMenuOpen or inAppMenuOpen', () => {
    expect(inAppTooltipOpen.value).toBe(false);
    const releaseA = registerTooltipSurface();
    const releaseB = registerTooltipSurface();
    expect(openTooltipCount.value).toBe(2);
    expect(inAppTooltipOpen.value).toBe(true);
    expect(openMenuCount.value).toBe(0);
    expect(anyMenuOpen.value).toBe(false);
    expect(inAppMenuOpen.value).toBe(false);

    releaseA();
    releaseA();
    expect(openTooltipCount.value).toBe(1);
    expect(inAppTooltipOpen.value).toBe(true);

    releaseB();
    expect(openTooltipCount.value).toBe(0);
    expect(inAppTooltipOpen.value).toBe(false);
  });

  it('tracks reactive tooltip open state cleanly', async () => {
    const open = ref(false);
    trackTooltipSurface(open);
    expect(openTooltipCount.value).toBe(0);

    open.value = true;
    await nextTick();
    expect(openTooltipCount.value).toBe(1);
    expect(inAppTooltipOpen.value).toBe(true);
    expect(anyMenuOpen.value).toBe(false);

    open.value = false;
    await nextTick();
    expect(openTooltipCount.value).toBe(0);
    expect(inAppTooltipOpen.value).toBe(false);
  });

  it('tracks multiple concurrently open tooltip surfaces without reactive loops', async () => {
    const openA = ref(false);
    const openB = ref(false);
    let readsA = 0;
    let readsB = 0;
    trackTooltipSurface(() => {
      readsA++;
      return openA.value;
    });
    trackTooltipSurface(() => {
      readsB++;
      return openB.value;
    });
    expect(openTooltipCount.value).toBe(0);

    openA.value = true;
    await nextTick();
    openB.value = true;
    await nextTick();
    expect(openTooltipCount.value).toBe(2);
    expect(inAppTooltipOpen.value).toBe(true);
    expect(readsA).toBe(2);
    expect(readsB).toBe(2);

    openA.value = false;
    await nextTick();
    expect(openTooltipCount.value).toBe(1);
    expect(inAppTooltipOpen.value).toBe(true);

    openB.value = false;
    await nextTick();
    expect(openTooltipCount.value).toBe(0);
    expect(inAppTooltipOpen.value).toBe(false);
  });
});

describe('registerToastSurface, trackToastSurface, and Toast component lifecycle', () => {
  it('raises inAppToastOpen without flipping anyMenuOpen, inAppMenuOpen, or inAppTooltipOpen', async () => {
    expect(inAppToastOpen.value).toBe(false);
    const release = registerToastSurface();
    const reactiveOpen = ref(true);
    trackToastSurface(reactiveOpen);
    await nextTick();

    expect(openToastCount.value).toBe(2);
    expect(inAppToastOpen.value).toBe(true);
    expect(anyMenuOpen.value).toBe(false);
    expect(inAppMenuOpen.value).toBe(false);
    expect(inAppTooltipOpen.value).toBe(false);

    release();
    release();
    expect(openToastCount.value).toBe(1);
    expect(inAppToastOpen.value).toBe(true);

    reactiveOpen.value = false;
    await nextTick();
    expect(openToastCount.value).toBe(0);
    expect(inAppToastOpen.value).toBe(false);
  });
});

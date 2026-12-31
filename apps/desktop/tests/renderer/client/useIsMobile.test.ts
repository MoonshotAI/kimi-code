// @vitest-environment jsdom
import { effectScope } from 'vue';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  isIphoneDuoDevice,
  isMobileDeviceFamily,
  useIsMobile,
  useIsWideMobile,
} from '../../../src/renderer/client/composables/useIsMobile';

const IPHONE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 27_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.1 Mobile/15E148 Safari/604.1';
const PURA_X_MAX_UA =
  'Mozilla/5.0 (Phone; OpenHarmony 7.0; Android 10) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36 ArkWeb/7.0.0.111 Mobile HuaweiBrowser/6.1.8.301';
const HARMONY_PHONE_UA =
  'Mozilla/5.0 (Phone; OpenHarmony 5.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/114.0.0.0 Safari/537.36 ArkWeb/4.1.6.1 Mobile';
const HARMONY_TABLET_UA =
  'Mozilla/5.0 (Tablet; OpenHarmony 7.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36 ArkWeb/7.0.0.111 Mobile';
const HARMONY_PC_UA =
  'Mozilla/5.0 (PC; OpenHarmony 7.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36 ArkWeb/7.0.0.109';
const ANDROID_FOLD_UA =
  'Mozilla/5.0 (Linux; Android 15; SM-F9560) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
const IPAD_UA =
  'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const MAC_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

function evaluateMediaQuery(query: string, width: number, height: number): boolean {
  return query.split(',').some((branch) => {
    const minWidths = [...branch.matchAll(/\(min-width:\s*(\d+)px\)/g)].map((m) => Number(m[1]));
    const minHeights = [...branch.matchAll(/\(min-height:\s*(\d+)px\)/g)].map((m) => Number(m[1]));
    return minWidths.every((w) => width >= w) && minHeights.every((h) => height >= h);
  });
}

describe('isMobileDeviceFamily and isIphoneDuoDevice routing', () => {
  it.each([
    ['iPhone / Duo', { userAgent: IPHONE_UA, maxTouchPoints: 5, hasDesktopBridge: false }, true],
    [
      'Android phone browser',
      {
        userAgent:
          'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
        maxTouchPoints: 5,
        hasDesktopBridge: false,
      },
      true,
    ],
    ['Huawei Pura X Max (HarmonyOS 7)', { userAgent: PURA_X_MAX_UA, maxTouchPoints: 5, hasDesktopBridge: false }, true],
    ['Pure OpenHarmony phone', { userAgent: HARMONY_PHONE_UA, maxTouchPoints: 5, hasDesktopBridge: false }, true],
    ['OpenHarmony tablet with Mobile token', { userAgent: HARMONY_TABLET_UA, maxTouchPoints: 5, hasDesktopBridge: false }, false],
    ['OpenHarmony PC', { userAgent: HARMONY_PC_UA, maxTouchPoints: 0, hasDesktopBridge: false }, false],
    ['iPad UA', { userAgent: IPAD_UA, maxTouchPoints: 5, hasDesktopBridge: false }, false],
    ['iPad masquerading as Mac (Macintosh + touch)', { userAgent: MAC_UA, maxTouchPoints: 5, hasDesktopBridge: false }, false],
    ['Desktop Mac with narrow window (<=640px)', { userAgent: MAC_UA, maxTouchPoints: 0, hasDesktopBridge: false }, false],
    [
      'Windows desktop browser',
      {
        userAgent:
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        maxTouchPoints: 0,
        hasDesktopBridge: false,
      },
      false,
    ],
    [
      'Android tablet without Mobile token',
      {
        userAgent:
          'Mozilla/5.0 (Linux; Android 14; SM-X910) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        maxTouchPoints: 5,
        hasDesktopBridge: false,
      },
      false,
    ],
    ['Desktop Electron bridge present', { userAgent: MAC_UA, maxTouchPoints: 5, hasDesktopBridge: true }, false],
  ])('routes %s as mobileFamily=%s', (_label, env, expected) => {
    expect(isMobileDeviceFamily(env)).toBe(expected);
  });

  it.each([
    ['iPhone Duo outer screen (466x678)', { userAgent: IPHONE_UA, maxTouchPoints: 5, hasDesktopBridge: false, screenWidth: 466, screenHeight: 678 }, true],
    ['iPhone Duo inner screen (669x951)', { userAgent: IPHONE_UA, maxTouchPoints: 5, hasDesktopBridge: false, screenWidth: 669, screenHeight: 951 }, true],
    ['iPhone Duo emulated outer viewport (382x580)', { userAgent: IPHONE_UA, maxTouchPoints: 5, hasDesktopBridge: false, screenWidth: 382, screenHeight: 580 }, true],
    ['iPhone SE (375x667)', { userAgent: IPHONE_UA, maxTouchPoints: 5, hasDesktopBridge: false, screenWidth: 375, screenHeight: 667 }, false],
    ['iPhone 18 Pro (402x874)', { userAgent: IPHONE_UA, maxTouchPoints: 5, hasDesktopBridge: false, screenWidth: 402, screenHeight: 874 }, false],
    ['iPhone 18 Pro Max portrait (440x956)', { userAgent: IPHONE_UA, maxTouchPoints: 5, hasDesktopBridge: false, screenWidth: 440, screenHeight: 956 }, false],
    ['iPhone 18 Pro Max landscape (956x440)', { userAgent: IPHONE_UA, maxTouchPoints: 5, hasDesktopBridge: false, screenWidth: 956, screenHeight: 440 }, false],
    ['Pura X Max unfolded (861x609)', { userAgent: PURA_X_MAX_UA, maxTouchPoints: 5, hasDesktopBridge: false, screenWidth: 861, screenHeight: 609 }, false],
    ['Galaxy Z Fold unfolded (884x1104)', { userAgent: ANDROID_FOLD_UA, maxTouchPoints: 5, hasDesktopBridge: false, screenWidth: 884, screenHeight: 1104 }, false],
    ['iPad (768x1024)', { userAgent: IPAD_UA, maxTouchPoints: 5, hasDesktopBridge: false, screenWidth: 768, screenHeight: 1024 }, false],
  ])('detects %s as isIphoneDuoDevice=%s', (_label, env, expected) => {
    expect(isIphoneDuoDevice(env)).toBe(expected);
  });
});

describe('useIsMobile and useIsWideMobile foldable posture transitions', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function setupViewportEnv(opts: {
    ua: string;
    screenWidth: number;
    screenHeight: number;
    viewportWidth: number;
    viewportHeight: number;
  }) {
    const state = { ...opts };
    vi.stubGlobal('navigator', { userAgent: state.ua, maxTouchPoints: 5 });
    vi.stubGlobal('screen', {
      get width() {
        return state.screenWidth;
      },
      get height() {
        return state.screenHeight;
      },
    });
    const mqlEntries: Array<{
      query: string;
      listeners: Set<(e: { matches: boolean }) => void>;
    }> = [];

    vi.stubGlobal('matchMedia', (query: string) => {
      const entry = {
        query,
        listeners: new Set<(e: { matches: boolean }) => void>(),
      };
      mqlEntries.push(entry);
      return {
        media: query,
        get matches() {
          return evaluateMediaQuery(query, state.viewportWidth, state.viewportHeight);
        },
        addEventListener: (_type: string, fn: (e: { matches: boolean }) => void) => entry.listeners.add(fn),
        removeEventListener: (_type: string, fn: (e: { matches: boolean }) => void) => entry.listeners.delete(fn),
        addListener: (fn: (e: { matches: boolean }) => void) => entry.listeners.add(fn),
        removeListener: (fn: (e: { matches: boolean }) => void) => entry.listeners.delete(fn),
      };
    });

    return {
      update(next: Partial<typeof opts>) {
        Object.assign(state, next);
        for (const entry of mqlEntries) {
          const matches = evaluateMediaQuery(entry.query, state.viewportWidth, state.viewportHeight);
          for (const fn of entry.listeners) fn({ matches });
        }
        window.dispatchEvent(new Event('resize'));
      },
    };
  }

  it('switches iPhone Duo between outer single-column and inner three-column across portrait, landscape, split-view, and keyboard open', () => {
    const env = setupViewportEnv({
      ua: IPHONE_UA,
      screenWidth: 466,
      screenHeight: 678,
      viewportWidth: 382,
      viewportHeight: 580,
    });
    const scope = effectScope();
    const isMobile = scope.run(() => useIsMobile())!;
    const isWide = scope.run(() => useIsWideMobile())!;

    expect(isMobile.value).toBe(true);
    expect(isWide.value).toBe(false);

    env.update({ viewportWidth: 594, viewportHeight: 368 });
    expect(isMobile.value).toBe(true);
    expect(isWide.value).toBe(false);

    env.update({ viewportWidth: 951, viewportHeight: 585 });
    expect(isMobile.value).toBe(true);
    expect(isWide.value).toBe(true);

    env.update({ viewportWidth: 951, viewportHeight: 310 });
    expect(isMobile.value).toBe(true);
    expect(isWide.value).toBe(true);

    env.update({ viewportWidth: 669, viewportHeight: 867 });
    expect(isMobile.value).toBe(true);
    expect(isWide.value).toBe(true);

    env.update({ viewportWidth: 385, viewportHeight: 571 });
    expect(isMobile.value).toBe(true);
    expect(isWide.value).toBe(false);

    scope.stop();
  });

  it('keeps regular slab iPhones in single-column mobile layout even in landscape', () => {
    const env = setupViewportEnv({
      ua: IPHONE_UA,
      screenWidth: 440,
      screenHeight: 956,
      viewportWidth: 440,
      viewportHeight: 796,
    });
    const scope = effectScope();
    const isMobile = scope.run(() => useIsMobile())!;
    const isWide = scope.run(() => useIsWideMobile())!;

    expect(isMobile.value).toBe(true);
    expect(isWide.value).toBe(false);

    env.update({ screenWidth: 956, screenHeight: 440, viewportWidth: 852, viewportHeight: 390 });
    expect(isMobile.value).toBe(true);
    expect(isWide.value).toBe(false);

    scope.stop();
  });

  it('switches Pura X Max and Android foldables to PC layout when unfolded (including portrait and keyboard open) and back to mobile when folded', () => {
    const env = setupViewportEnv({
      ua: PURA_X_MAX_UA,
      screenWidth: 861,
      screenHeight: 609,
      viewportWidth: 861,
      viewportHeight: 540,
    });
    const scope = effectScope();
    const isMobile = scope.run(() => useIsMobile())!;
    const isWide = scope.run(() => useIsWideMobile())!;

    expect(isMobile.value).toBe(false);
    expect(isWide.value).toBe(false);

    env.update({ viewportWidth: 861, viewportHeight: 290 });
    expect(isMobile.value).toBe(false);
    expect(isWide.value).toBe(false);

    env.update({ screenWidth: 609, screenHeight: 861, viewportWidth: 609, viewportHeight: 780 });
    expect(isMobile.value).toBe(false);
    expect(isWide.value).toBe(false);

    env.update({ screenWidth: 421, screenHeight: 616, viewportWidth: 421, viewportHeight: 540 });
    expect(isMobile.value).toBe(true);
    expect(isWide.value).toBe(false);

    env.update({ screenWidth: 616, screenHeight: 421, viewportWidth: 616, viewportHeight: 350 });
    expect(isMobile.value).toBe(true);
    expect(isWide.value).toBe(false);

    scope.stop();
  });

  it('stays false on desktop browsers even if a viewport is both >=700px and >=520px tall', () => {
    setupViewportEnv({
      ua: MAC_UA,
      screenWidth: 1440,
      screenHeight: 900,
      viewportWidth: 1200,
      viewportHeight: 800,
    });
    const scope = effectScope();
    const isMobile = scope.run(() => useIsMobile())!;
    const isWide = scope.run(() => useIsWideMobile())!;
    expect(isMobile.value).toBe(false);
    expect(isWide.value).toBe(false);
    scope.stop();
  });
});

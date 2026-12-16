// @vitest-environment jsdom
import { effectScope } from 'vue';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isMobileDeviceFamily, useIsMobile, useIsWideMobile } from '../src/composables/useIsMobile';

const IPHONE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const IPAD_UA =
  'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const MAC_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

describe('isMobileDeviceFamily device routing', () => {
  it.each([
    ['iPhone portrait / Duo cover', { userAgent: IPHONE_UA, maxTouchPoints: 5, hasDesktopBridge: false }, true],
    ['iPhone landscape (~844px wide)', { userAgent: IPHONE_UA, maxTouchPoints: 5, hasDesktopBridge: false }, true],
    ['Duo unfolded inner (~890px wide)', { userAgent: IPHONE_UA, maxTouchPoints: 5, hasDesktopBridge: false }, true],
    [
      'Android phone browser',
      { userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36', maxTouchPoints: 5, hasDesktopBridge: false },
      true,
    ],
    ['iPad UA', { userAgent: IPAD_UA, maxTouchPoints: 5, hasDesktopBridge: false }, false],
    ['iPad masquerading as Mac (Macintosh + touch)', { userAgent: MAC_UA, maxTouchPoints: 5, hasDesktopBridge: false }, false],
    ['Desktop Mac with narrow window (<=640px)', { userAgent: MAC_UA, maxTouchPoints: 0, hasDesktopBridge: false }, false],
    [
      'Windows desktop browser',
      { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36', maxTouchPoints: 0, hasDesktopBridge: false },
      false,
    ],
    [
      'Android tablet without Mobile token',
      { userAgent: 'Mozilla/5.0 (Linux; Android 14; SM-X910) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36', maxTouchPoints: 5, hasDesktopBridge: false },
      false,
    ],
    ['Desktop Electron bridge present', { userAgent: MAC_UA, maxTouchPoints: 5, hasDesktopBridge: true }, false],
  ])('routes %s as mobile=%s', (_label, env, expected) => {
    expect(isMobileDeviceFamily(env)).toBe(expected);
  });
});

describe('useIsWideMobile threshold for three-column layout', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function setupHookEnv(ua: string, initialWideMatches: boolean) {
    vi.stubGlobal('navigator', { userAgent: ua, maxTouchPoints: 5 });
    const listeners = new Set<(e: { matches: boolean }) => void>();
    const mql = {
      matches: initialWideMatches,
      media: '(min-width: 700px) and (min-height: 520px)',
      addEventListener: (_type: string, fn: (e: { matches: boolean }) => void) => listeners.add(fn),
      removeEventListener: (_type: string, fn: (e: { matches: boolean }) => void) => listeners.delete(fn),
      addListener: (fn: (e: { matches: boolean }) => void) => listeners.add(fn),
      removeListener: (fn: (e: { matches: boolean }) => void) => listeners.delete(fn),
    };
    vi.stubGlobal('matchMedia', (query: string) => ({ ...mql, media: query }));
    return {
      setMatches(matches: boolean) {
        mql.matches = matches;
        for (const fn of listeners) fn({ matches });
      },
    };
  }

  it('only enables wide three-column mode for mobile-family screens with enough width AND height', () => {
    const { setMatches } = setupHookEnv(IPHONE_UA, true);
    const scope = effectScope();
    const isWide = scope.run(() => useIsWideMobile())!;
    expect(isWide.value).toBe(true);

    // Fold back to cover screen / regular phone portrait (<700px wide)
    setMatches(false);
    expect(isWide.value).toBe(false);
    scope.stop();
  });

  it('stays false on desktop browsers even if a viewport is both >=700px and >=520px tall', () => {
    setupHookEnv(MAC_UA, true);
    const scope = effectScope();
    const isMobile = scope.run(() => useIsMobile())!;
    const isWide = scope.run(() => useIsWideMobile())!;
    expect(isMobile.value).toBe(false);
    expect(isWide.value).toBe(false);
    scope.stop();
  });
});

import { hasDesktopBridge } from './desktopFlag';

export const DUO_SCREEN_MIN_SHORT_SIDE = 460;
export const DUO_SCREEN_MAX_ASPECT_RATIO = 1.65;

export const WIDE_DUO_LANDSCAPE_MIN_WIDTH = 700;
export const WIDE_DUO_PORTRAIT_MIN_WIDTH = 620;
export const WIDE_DUO_PORTRAIT_MIN_HEIGHT = 480;

export const UNFOLDED_MOBILE_MIN_WIDTH = 560;
export const UNFOLDED_MOBILE_MIN_HEIGHT = 520;

export const WIDE_DUO_QUERY = `(min-width: ${WIDE_DUO_LANDSCAPE_MIN_WIDTH}px), (min-width: ${WIDE_DUO_PORTRAIT_MIN_WIDTH}px) and (min-height: ${WIDE_DUO_PORTRAIT_MIN_HEIGHT}px)`;
export const UNFOLDED_MOBILE_WIDTH_QUERY = `(min-width: ${UNFOLDED_MOBILE_MIN_WIDTH}px)`;
export const UNFOLDED_MOBILE_SIZE_QUERY = `(min-width: ${UNFOLDED_MOBILE_MIN_WIDTH}px) and (min-height: ${UNFOLDED_MOBILE_MIN_HEIGHT}px)`;

export interface MobileDeviceEnv {
  userAgent: string;
  maxTouchPoints: number;
  hasDesktopBridge: boolean;
  screenWidth?: number;
  screenHeight?: number;
}

export interface MobileLayoutEnv extends MobileDeviceEnv {
  unfoldedWidthMatches: boolean;
  unfoldedSizeMatches: boolean;
}

export function isMobileDeviceFamily(env: MobileDeviceEnv): boolean {
  if (env.hasDesktopBridge) return false;
  const ua = env.userAgent;
  if (/iPad|\bTablet\b/i.test(ua)) return false;
  if (/\(PC;/i.test(ua)) return false;
  if (/Macintosh/i.test(ua) && env.maxTouchPoints > 1) return false;
  if (/iPhone|iPod/i.test(ua)) return true;
  if (/Android/i.test(ua) && /Mobile/i.test(ua)) return true;
  if (/OpenHarmony|HarmonyOS/i.test(ua) && /\b(Phone|Mobile)\b/i.test(ua)) return true;
  return false;
}

export function isIphoneDuoDevice(env: MobileDeviceEnv): boolean {
  if (env.hasDesktopBridge) return false;
  const ua = env.userAgent;
  if (/iPad/i.test(ua) || !/iPhone/i.test(ua)) return false;
  const w = env.screenWidth ?? 0;
  const h = env.screenHeight ?? 0;
  if (w <= 0 || h <= 0) return false;
  const shortSide = Math.min(w, h);
  const longSide = Math.max(w, h);
  return (
    shortSide >= DUO_SCREEN_MIN_SHORT_SIDE ||
    longSide / shortSide < DUO_SCREEN_MAX_ASPECT_RATIO
  );
}

export function shouldUseMobileLayout(env: MobileLayoutEnv): boolean {
  if (!isMobileDeviceFamily(env)) return false;
  if (isIphoneDuoDevice(env)) return true;
  const screenShortSide = Math.min(env.screenWidth ?? 0, env.screenHeight ?? 0);
  const isUnfoldedLargeScreen =
    env.unfoldedSizeMatches ||
    (env.unfoldedWidthMatches && screenShortSide >= UNFOLDED_MOBILE_MIN_HEIGHT);
  return !isUnfoldedLargeScreen;
}

export function currentMobileDeviceEnv(): MobileDeviceEnv {
  if (typeof navigator === 'undefined') {
    return { userAgent: '', maxTouchPoints: 0, hasDesktopBridge: false };
  }
  const scr = typeof window === 'undefined' ? undefined : window.screen;
  return {
    userAgent: navigator.userAgent ?? '',
    maxTouchPoints: navigator.maxTouchPoints ?? 0,
    hasDesktopBridge: hasDesktopBridge(),
    screenWidth: scr?.width ?? 0,
    screenHeight: scr?.height ?? 0,
  };
}

function matchesMediaQuery(query: string): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia(query).matches;
}

export function isCurrentMobileLayout(): boolean {
  return shouldUseMobileLayout({
    ...currentMobileDeviceEnv(),
    unfoldedWidthMatches: matchesMediaQuery(UNFOLDED_MOBILE_WIDTH_QUERY),
    unfoldedSizeMatches: matchesMediaQuery(UNFOLDED_MOBILE_SIZE_QUERY),
  });
}

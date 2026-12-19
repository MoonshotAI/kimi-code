import { computed, getCurrentScope, onScopeDispose, ref, type Ref } from 'vue';
import { hasDesktopBridge } from '@moonshot-ai/app-core/lib';

export const WIDE_MOBILE_MIN_WIDTH = 700;
export const WIDE_MOBILE_MIN_HEIGHT = 520;

const WIDE_MOBILE_QUERY = `(min-width: ${WIDE_MOBILE_MIN_WIDTH}px) and (min-height: ${WIDE_MOBILE_MIN_HEIGHT}px)`;

export interface MobileDeviceEnv {
  userAgent: string;
  maxTouchPoints: number;
  hasDesktopBridge: boolean;
}

export function isMobileDeviceFamily(env: MobileDeviceEnv): boolean {
  if (env.hasDesktopBridge) return false;
  const ua = env.userAgent;
  if (/iPad/i.test(ua)) return false;
  if (/Macintosh/i.test(ua) && env.maxTouchPoints > 1) return false;
  if (/iPhone|iPod/i.test(ua)) return true;
  if (/Android/i.test(ua) && /Mobile/i.test(ua)) return true;
  return false;
}

function currentEnv(): MobileDeviceEnv {
  if (typeof navigator === 'undefined') {
    return { userAgent: '', maxTouchPoints: 0, hasDesktopBridge: false };
  }
  return {
    userAgent: navigator.userAgent ?? '',
    maxTouchPoints: navigator.maxTouchPoints ?? 0,
    hasDesktopBridge: hasDesktopBridge(),
  };
}

export function useIsMobile(): Ref<boolean> {
  return ref(isMobileDeviceFamily(currentEnv()));
}

export function useIsWideMobile(): Ref<boolean> {
  const isMobile = useIsMobile();

  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return ref(false);
  }

  const mql = window.matchMedia(WIDE_MOBILE_QUERY);
  const wide = ref(isMobile.value && mql.matches);
  const sync = (matches: boolean): void => {
    wide.value = isMobile.value && matches;
  };
  const onChange = (e: MediaQueryListEvent | MediaQueryList): void => {
    sync(e.matches);
  };

  if (typeof mql.addEventListener === 'function') {
    mql.addEventListener('change', onChange);
    if (getCurrentScope()) onScopeDispose(() => mql.removeEventListener('change', onChange));
  } else if (typeof mql.addListener === 'function') {
    mql.addListener(onChange);
    if (getCurrentScope()) onScopeDispose(() => mql.removeListener(onChange));
  }

  return computed(() => isMobile.value && wide.value);
}

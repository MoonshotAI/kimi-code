import { computed, getCurrentScope, onScopeDispose, ref, type Ref } from 'vue';
import {
  currentMobileDeviceEnv,
  isIphoneDuoDevice,
  shouldUseMobileLayout,
  UNFOLDED_MOBILE_SIZE_QUERY,
  UNFOLDED_MOBILE_WIDTH_QUERY,
  WIDE_DUO_QUERY,
} from '../../core/lib';

export {
  currentMobileDeviceEnv,
  DUO_SCREEN_MAX_ASPECT_RATIO,
  DUO_SCREEN_MIN_SHORT_SIDE,
  isCurrentMobileLayout,
  isIphoneDuoDevice,
  isMobileDeviceFamily,
  shouldUseMobileLayout,
  UNFOLDED_MOBILE_MIN_HEIGHT,
  UNFOLDED_MOBILE_MIN_WIDTH,
  UNFOLDED_MOBILE_SIZE_QUERY,
  UNFOLDED_MOBILE_WIDTH_QUERY,
  WIDE_DUO_LANDSCAPE_MIN_WIDTH,
  WIDE_DUO_PORTRAIT_MIN_HEIGHT,
  WIDE_DUO_PORTRAIT_MIN_WIDTH,
  WIDE_DUO_QUERY,
  type MobileDeviceEnv,
  type MobileLayoutEnv,
} from '../../core/lib';

function bindMediaQuery(mql: MediaQueryList, onChange: () => void): void {
  if (typeof mql.addEventListener === 'function') {
    mql.addEventListener('change', onChange);
    onScopeDispose(() => mql.removeEventListener('change', onChange));
  } else if (typeof mql.addListener === 'function') {
    mql.addListener(onChange);
    onScopeDispose(() => mql.removeListener(onChange));
  }
}

export function useIsMobile(): Ref<boolean> {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return ref(
      shouldUseMobileLayout({
        ...currentMobileDeviceEnv(),
        unfoldedWidthMatches: false,
        unfoldedSizeMatches: false,
      }),
    );
  }

  const widthMql = window.matchMedia(UNFOLDED_MOBILE_WIDTH_QUERY);
  const sizeMql = window.matchMedia(UNFOLDED_MOBILE_SIZE_QUERY);
  const read = (): boolean =>
    shouldUseMobileLayout({
      ...currentMobileDeviceEnv(),
      unfoldedWidthMatches: widthMql.matches,
      unfoldedSizeMatches: sizeMql.matches,
    });

  const mobile = ref(read());
  if (getCurrentScope()) {
    const sync = (): void => {
      mobile.value = read();
    };
    bindMediaQuery(widthMql, sync);
    bindMediaQuery(sizeMql, sync);
    window.addEventListener('resize', sync);
    onScopeDispose(() => window.removeEventListener('resize', sync));
  }

  return mobile;
}

export function useIsWideMobile(): Ref<boolean> {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return ref(false);
  }

  const mql = window.matchMedia(WIDE_DUO_QUERY);
  const read = (): boolean => isIphoneDuoDevice(currentMobileDeviceEnv()) && mql.matches;
  const wide = ref(read());

  if (getCurrentScope()) {
    const sync = (): void => {
      wide.value = read();
    };
    bindMediaQuery(mql, sync);
    window.addEventListener('resize', sync);
    onScopeDispose(() => window.removeEventListener('resize', sync));
  }

  return computed(() => wide.value);
}

import { computed, readonly, ref } from 'vue';

import type { ExperimentalProfile } from '../api/types';
import { hasDesktopBridge, isDesktop } from '../lib/desktopFlag';

const serverHostProfileState = ref<ExperimentalProfile | null>(null);

export function setServerHostProfile(profile: ExperimentalProfile | null): void {
  serverHostProfileState.value = profile;
}

export function useHostProfile() {
  return {
    serverHostProfile: readonly(serverHostProfileState),
    isDesktopHost: computed(
      () => isDesktop || hasDesktopBridge() || serverHostProfileState.value === 'desktop',
    ),
    setServerHostProfile,
  };
}

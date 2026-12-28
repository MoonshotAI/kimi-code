import { computed, readonly, ref } from 'vue';

import type { AppVisibilityClientKind, ExperimentalProfile } from '../api/types';
import { hasDesktopBridge, isDesktop } from '../lib/desktopFlag';

const serverHostProfileState = ref<ExperimentalProfile | null>(null);

export function setServerHostProfile(profile: ExperimentalProfile | null): void {
  serverHostProfileState.value = profile;
}

export function useHostProfile() {
  const isDesktopHost = computed(
    () => isDesktop || hasDesktopBridge() || serverHostProfileState.value === 'desktop',
  );
  return {
    serverHostProfile: readonly(serverHostProfileState),
    isDesktopHost,
    towerProjectsAvailable: isDesktopHost,
    towerProjectsRuledOut: computed(() => !isDesktopHost.value && serverHostProfileState.value !== null),
    visibilityKind: computed<AppVisibilityClientKind>(() => (isDesktopHost.value ? 'desktop' : 'cli')),
    setServerHostProfile,
  };
}

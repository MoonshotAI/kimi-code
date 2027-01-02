import { computed, ref, watch, type WatchSource } from 'vue';

export const openTooltipCount = ref(0);

export const inAppTooltipOpen = computed(() => openTooltipCount.value > 0);

export function registerTooltipSurface(): () => void {
  openTooltipCount.value++;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    openTooltipCount.value--;
  };
}

export function trackTooltipSurface(open: WatchSource<boolean>): void {
  watch(
    open,
    (isOpen, _prev, onCleanup) => {
      if (!isOpen) return;
      const release = registerTooltipSurface();
      onCleanup(release);
    },
    { immediate: true },
  );
}

export const openToastCount = ref(0);

export const inAppToastOpen = computed(() => openToastCount.value > 0);

export function registerToastSurface(): () => void {
  openToastCount.value++;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    openToastCount.value--;
  };
}

export function trackToastSurface(open: WatchSource<boolean>): void {
  watch(
    open,
    (isOpen, _prev, onCleanup) => {
      if (!isOpen) return;
      const release = registerToastSurface();
      onCleanup(release);
    },
    { immediate: true },
  );
}

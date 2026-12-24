import { onBeforeUnmount, ref, watch, type Ref } from 'vue';

const STEP_MS = 180;

function prefersReducedMotion(): boolean {
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function useSteppedCount(target: () => number, live: () => boolean): { shown: Ref<number>; falling: Ref<boolean> } {
  const shown = ref(target());
  const falling = ref(false);
  let timer: ReturnType<typeof setTimeout> | undefined;

  function snap(): void {
    clearTimeout(timer);
    timer = undefined;
    shown.value = target();
  }

  function step(): void {
    if (timer !== undefined) return;
    const delta = Math.sign(target() - shown.value);
    if (delta === 0) return;
    falling.value = delta < 0;
    shown.value += delta;
    timer = setTimeout(() => {
      timer = undefined;
      step();
    }, STEP_MS);
  }

  watch(
    () => [live(), target()] as const,
    ([isLive], [wasLive]) => {
      if (isLive && wasLive && !prefersReducedMotion()) step();
      else snap();
    },
  );

  onBeforeUnmount(() => clearTimeout(timer));

  return { shown, falling };
}

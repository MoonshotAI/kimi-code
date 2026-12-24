import { nextTick, onScopeDispose, readonly, ref } from 'vue';

export type LayoutMotion = 'animate' | 'snap';

const FINISH_GRACE_MS = 50;

function longestTransitionMs(element: Element): number {
  const durations = getComputedStyle(element).transitionDuration.split(',').map((value) => {
    const duration = value.trim();
    return Number.parseFloat(duration) * (duration.endsWith('ms') ? 1 : 1000);
  });
  return Math.max(0, ...durations.filter(Number.isFinite));
}

export function useLayoutTransition() {
  const moving = ref(false);
  let revision = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let target: { element: Element; property: string } | null = null;

  function finish(): void {
    revision += 1;
    clearTimeout(timer);
    timer = undefined;
    target = null;
    moving.value = false;
  }

  async function start(element: () => Element | null | undefined, property: string): Promise<void> {
    const current = ++revision;
    clearTimeout(timer);
    target = null;
    moving.value = true;
    await nextTick();
    if (current !== revision) return;
    const resolved = element();
    const duration = resolved ? longestTransitionMs(resolved) : 0;
    if (!resolved || duration <= 1) {
      finish();
      return;
    }
    target = { element: resolved, property };
    timer = setTimeout(finish, duration + FINISH_GRACE_MS);
  }

  function onTransitionEnd(event: TransitionEvent): void {
    if (target !== null && event.target === target.element && event.propertyName === target.property) finish();
  }

  onScopeDispose(() => {
    revision += 1;
    clearTimeout(timer);
  });

  return { moving: readonly(moving), start, finish, onTransitionEnd };
}

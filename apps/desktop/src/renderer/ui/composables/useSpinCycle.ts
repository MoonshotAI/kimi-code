import { onBeforeUnmount, onMounted, ref, watch, type Ref } from 'vue';

const DEFAULT_DURATION_MS = 700;

export function useSpinCycle(
  active: Ref<boolean>,
  target: Ref<HTMLElement | null | undefined>,
  durationMs = DEFAULT_DURATION_MS,
) {
  const spinning = ref(false);
  let animation: Animation | undefined;
  let reduceMotion: MediaQueryList | undefined;

  function clearAnimation(): void {
    if (!animation) return;
    animation.onfinish = null;
    animation.oncancel = null;
    animation.cancel();
    animation = undefined;
    spinning.value = false;
  }

  function startOrContinue(): void {
    const el = target.value;
    if (!el || typeof el.animate !== 'function' || reduceMotion?.matches) {
      clearAnimation();
      return;
    }
    if (animation) {
      if (typeof animation.effect?.updateTiming === 'function') {
        animation.effect.updateTiming({ iterations: Infinity });
        spinning.value = true;
        return;
      }
      clearAnimation();
    }
    const next = el.animate(
      [{ transform: 'rotate(0deg)' }, { transform: 'rotate(360deg)' }],
      { duration: durationMs, iterations: Infinity, easing: 'linear' },
    );
    next.onfinish = () => {
      if (animation === next) {
        animation = undefined;
        spinning.value = false;
      }
    };
    next.oncancel = () => {
      if (animation === next) {
        animation = undefined;
        spinning.value = false;
      }
    };
    animation = next;
    spinning.value = true;
  }

  function finishCurrentTurn(): void {
    if (!animation) {
      spinning.value = false;
      return;
    }
    if (reduceMotion?.matches || typeof animation.effect?.updateTiming !== 'function') {
      clearAnimation();
      return;
    }
    const elapsed = Number(animation.currentTime ?? 0);
    const remainingTurns = Number.isFinite(elapsed) && elapsed > 0
      ? Math.max(1, Math.ceil(elapsed / durationMs))
      : 1;
    animation.effect.updateTiming({ iterations: remainingTurns });
  }

  function syncMotion(): void {
    if (reduceMotion?.matches) {
      clearAnimation();
      return;
    }
    if (active.value) {
      startOrContinue();
    }
  }

  watch(active, (isActive) => {
    if (isActive) {
      startOrContinue();
    } else {
      finishCurrentTurn();
    }
  });

  onMounted(() => {
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
      reduceMotion.addEventListener('change', syncMotion);
    }
    syncMotion();
  });

  onBeforeUnmount(() => {
    reduceMotion?.removeEventListener('change', syncMotion);
    reduceMotion = undefined;
    clearAnimation();
  });

  return { spinning };
}

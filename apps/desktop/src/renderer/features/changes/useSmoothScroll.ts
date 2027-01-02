import { onBeforeUnmount, type Ref } from 'vue';
import { durationMs, easingOf, prefersReducedMotion } from './changesMotion';

const FAR_VIEWPORTS = 3;
const SCROLL_KEYS = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ']);

export function useSmoothScroll(container: Ref<HTMLElement | undefined>) {
  let raf = 0;
  let clock: Animation | null = null;

  function stop(): void {
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    clock?.cancel();
    clock = null;
  }

  function scrollTo(goal: () => number | null): void {
    stop();
    const list = container.value;
    if (!list) return;
    const goalNow = (): number | null => {
      const top = goal();
      return top === null ? null : Math.max(0, Math.min(top, list.scrollHeight - list.clientHeight));
    };
    const first = goalNow();
    if (first === null) return;
    const duration = durationMs('--duration-slow');
    if (typeof KeyframeEffect !== 'function' || duration === 0 || prefersReducedMotion()) {
      list.scrollTop = goal() ?? list.scrollTop;
      return;
    }
    const view = list.clientHeight;
    const distance = first - list.scrollTop;
    if (Math.abs(distance) > view * FAR_VIEWPORTS) list.scrollTop = first - Math.sign(distance) * view;
    const from = list.scrollTop;
    const reach = Math.min(2, Math.max(1, Math.abs(first - from) / view));
    const effect = new KeyframeEffect(null, null, { duration: duration * reach, easing: easingOf('--ease-in-out'), fill: 'forwards' });
    clock = new Animation(effect);
    clock.play();
    const step = (): void => {
      const top = goalNow();
      const progress = effect.getComputedTiming().progress ?? 0;
      if (top === null) {
        stop();
        return;
      }
      list.scrollTop = from + (top - from) * progress;
      if (progress >= 1) {
        stop();
        return;
      }
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
  }

  onBeforeUnmount(stop);
  return { scrollTo, stop, isRunning: (): boolean => raf !== 0, isScrollKey: (event: KeyboardEvent): boolean => SCROLL_KEYS.has(event.key) };
}

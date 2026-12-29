import { onBeforeUnmount, ref, watch, type Ref } from 'vue';

export type ScrollFadeEdge = '' | 'top' | 'bottom' | 'both';

export function useScrollFade(
  targetEl: Ref<HTMLElement | null>,
  active: Ref<boolean>,
  prepare?: (el: HTMLElement) => void,
) {
  const fade = ref<ScrollFadeEdge>('');
  const scrollable = ref(false);
  const follow = ref(true);
  let rafId = 0;
  let resizeObserver: ResizeObserver | null = null;

  function applyMeasure(el: HTMLElement | null): void {
    if (!el || !active.value || el.clientHeight === 0) {
      fade.value = '';
      scrollable.value = false;
      return;
    }
    prepare?.(el);
    const overflow = el.scrollHeight > el.clientHeight + 2;
    scrollable.value = overflow;
    const top = overflow && el.scrollTop > 2;
    const bottom = overflow && el.scrollHeight - el.scrollTop - el.clientHeight > 2;
    fade.value = top && bottom ? 'both' : top ? 'top' : bottom ? 'bottom' : '';
  }

  function measure(): void {
    if (typeof requestAnimationFrame !== 'function') {
      applyMeasure(targetEl.value);
      return;
    }
    cancelAnimationFrame(rafId);
    rafId = requestAnimationFrame(() => applyMeasure(targetEl.value));
  }

  function onScroll(): void {
    const el = targetEl.value;
    if (el) follow.value = el.scrollHeight - el.scrollTop - el.clientHeight <= 16;
    applyMeasure(el);
  }

  function followToEnd(force = false): void {
    const el = targetEl.value;
    if (!el || (!force && !follow.value)) return;
    el.scrollTop = el.scrollHeight;
    follow.value = true;
    applyMeasure(el);
  }

  function resetToStart(): void {
    const el = targetEl.value;
    if (!el) return;
    el.scrollTop = 0;
    follow.value = false;
    applyMeasure(el);
  }

  watch(
    [targetEl, active],
    ([el, on], _prev, onCleanup) => {
      resizeObserver?.disconnect();
      resizeObserver = null;
      if (!el || !on) {
        applyMeasure(el);
        return;
      }
      el.addEventListener('scroll', onScroll, { passive: true });
      if (typeof ResizeObserver !== 'undefined') {
        resizeObserver = new ResizeObserver(measure);
        resizeObserver.observe(el);
        if (el.firstElementChild instanceof Element) resizeObserver.observe(el.firstElementChild);
      }
      measure();
      onCleanup(() => {
        el.removeEventListener('scroll', onScroll);
        resizeObserver?.disconnect();
        resizeObserver = null;
      });
    },
    { immediate: true, flush: 'post' },
  );

  onBeforeUnmount(() => {
    if (typeof requestAnimationFrame === 'function') cancelAnimationFrame(rafId);
    resizeObserver?.disconnect();
    resizeObserver = null;
  });

  return { fade, scrollable, follow, measure, followToEnd, resetToStart };
}

export function useFoldScrollReady(
  active: Ref<boolean>,
  bodyEl: Ref<HTMLElement | null>,
  initialDelayMs = 160,
): Ref<boolean> {
  const ready = ref(false);
  let firstRun = true;

  function durationMs(): number {
    const el = bodyEl.value;
    if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return 0;
    const raw = el ? getComputedStyle(el).transitionDuration : '';
    if (!raw) return initialDelayMs;
    let max = 0;
    for (const value of raw.split(',')) {
      const token = value.trim();
      const n = parseFloat(token);
      if (!Number.isFinite(n)) continue;
      max = Math.max(max, token.endsWith('ms') ? n : n * 1000);
    }
    return max;
  }

  watch(
    active,
    (on, _prev, onCleanup) => {
      if (!on) {
        ready.value = false;
        firstRun = false;
        return;
      }
      if (firstRun) {
        firstRun = false;
        ready.value = true;
        return;
      }
      ready.value = false;
      const timer = setTimeout(() => {
        ready.value = active.value;
      }, durationMs());
      onCleanup(() => clearTimeout(timer));
    },
    { immediate: true },
  );

  return ready;
}

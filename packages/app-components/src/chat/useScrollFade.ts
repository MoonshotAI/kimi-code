import { onBeforeUnmount, ref, watch, type Ref } from 'vue';

export type ScrollFadeEdge = '' | 'top' | 'bottom' | 'both';

export function useScrollFade(
  scroller: Ref<HTMLElement | null>,
  enabled: Ref<boolean>,
  onMeasure?: (el: HTMLElement) => void,
) {
  const fade = ref<ScrollFadeEdge>('');
  const scrollable = ref(false);
  const follow = ref(true);
  let frame = 0;
  let observer: ResizeObserver | null = null;

  const measure = () => {
    const el = scroller.value;
    if (!el || !enabled.value || el.clientHeight === 0) {
      fade.value = '';
      scrollable.value = false;
      return;
    }
    onMeasure?.(el);
    const overflow = el.scrollHeight > el.clientHeight + 2;
    scrollable.value = overflow;
    const top = overflow && el.scrollTop > 2;
    const bottom = overflow && el.scrollHeight - el.scrollTop - el.clientHeight > 2;
    fade.value = top && bottom ? 'both' : top ? 'top' : bottom ? 'bottom' : '';
  };

  const scheduleMeasure = () => {
    if (typeof requestAnimationFrame !== 'function') {
      measure();
      return;
    }
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(measure);
  };

  const onScroll = () => {
    const el = scroller.value;
    if (el) follow.value = el.scrollHeight - el.scrollTop - el.clientHeight <= 16;
    measure();
  };

  const followToEnd = (force = false) => {
    const el = scroller.value;
    if (!el || (!force && !follow.value)) return;
    el.scrollTop = el.scrollHeight;
    follow.value = true;
    measure();
  };

  const resetToStart = () => {
    const el = scroller.value;
    if (!el) return;
    el.scrollTop = 0;
    follow.value = false;
    measure();
  };

  watch(
    [scroller, enabled],
    ([el, on], _, onCleanup) => {
      observer?.disconnect();
      observer = null;
      if (!el || !on) {
        measure();
        return;
      }
      el.addEventListener('scroll', onScroll, { passive: true });
      if (typeof ResizeObserver !== 'undefined') {
        observer = new ResizeObserver(scheduleMeasure);
        observer.observe(el);
        if (el.firstElementChild instanceof Element) observer.observe(el.firstElementChild);
      }
      scheduleMeasure();
      onCleanup(() => el.removeEventListener('scroll', onScroll));
    },
    { immediate: true, flush: 'post' },
  );

  onBeforeUnmount(() => {
    if (typeof requestAnimationFrame === 'function') cancelAnimationFrame(frame);
    observer?.disconnect();
  });

  return { fade, scrollable, follow, measure: scheduleMeasure, followToEnd, resetToStart };
}

import { onBeforeUnmount, watch, type Ref, type WatchSource } from 'vue';
import { setBrowserSeeThroughCover } from '../lib/browserSeeThrough';

export function cornerCurvature(shape: string): number {
  const value = shape.trim();
  if (value === 'squircle') return 2;
  const match = /^superellipse\(\s*(-?[\d.]+)\s*\)$/.exec(value);
  const parsed = match === null ? Number.NaN : Number(match[1]);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 1;
}

export function useBrowserSeeThroughCover(target: Ref<HTMLElement | null>, placement: WatchSource): void {
  let observer: ResizeObserver | null = null;

  function measure(): void {
    const el = target.value;
    if (el === null) {
      setBrowserSeeThroughCover(null);
      return;
    }
    const rect = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    setBrowserSeeThroughCover({
      x: rect.left,
      y: rect.top,
      width: rect.width,
      height: rect.height,
      radius: parseFloat(style.borderTopLeftRadius) || 0,
      curvature: cornerCurvature(style.getPropertyValue('corner-top-left-shape')),
    });
  }

  watch(
    target,
    (el) => {
      observer?.disconnect();
      observer = null;
      if (el === null) return;
      observer = new ResizeObserver(measure);
      observer.observe(el);
    },
    { immediate: true, flush: 'post' },
  );
  watch([target, placement], measure, { immediate: true, flush: 'post', deep: true });
  window.addEventListener('resize', measure);
  onBeforeUnmount(() => {
    observer?.disconnect();
    window.removeEventListener('resize', measure);
    setBrowserSeeThroughCover(null);
  });
}

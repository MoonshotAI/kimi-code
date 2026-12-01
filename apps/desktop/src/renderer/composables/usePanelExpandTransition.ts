import { onScopeDispose, watch, type Ref } from 'vue';

const FALLBACK_DURATION_MS = 260;
const FALLBACK_EASING = 'cubic-bezier(0.4, 0, 0.2, 1)';

export interface PanelExpandTransitionOptions {
  expanded: Ref<boolean>;
  enabled: () => boolean;
  element: Ref<HTMLElement | null>;
  shell: Ref<HTMLElement | null>;
  onGeometryChange: () => void;
}

function prefersReducedMotion(): boolean {
  return typeof globalThis.matchMedia === 'function'
    && globalThis.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function durationMs(element: HTMLElement): number {
  const raw = getComputedStyle(element).getPropertyValue('--duration-slow').trim();
  const value = Number.parseFloat(raw);
  if (!Number.isFinite(value)) return FALLBACK_DURATION_MS;
  return raw.endsWith('ms') ? value : value * 1000;
}

function easing(element: HTMLElement): string {
  return getComputedStyle(element).getPropertyValue('--ease-in-out').trim() || FALLBACK_EASING;
}

export function usePanelExpandTransition(options: PanelExpandTransitionOptions) {
  let startWidth: number | null = null;
  let animation: Animation | null = null;
  let frame: number | undefined;

  function stopTracking(): void {
    if (frame !== undefined) cancelAnimationFrame(frame);
    frame = undefined;
  }

  function track(current: Animation): void {
    if (animation !== current) return;
    options.onGeometryChange();
    frame = requestAnimationFrame(() => track(current));
  }

  function release(): void {
    stopTracking();
    animation = null;
    options.element.value?.style.removeProperty('justify-self');
    options.shell.value?.style.removeProperty('width');
    options.onGeometryChange();
  }

  function cancelRunning(): void {
    const running = animation;
    if (running === null) return;
    release();
    running.cancel();
  }

  watch(options.expanded, () => {
    const element = options.element.value;
    startWidth = element !== null && options.enabled() && !prefersReducedMotion() && typeof element.animate === 'function'
      ? element.getBoundingClientRect().width
      : null;
    cancelRunning();
  }, { flush: 'sync' });

  watch(options.expanded, () => {
    const from = startWidth;
    startWidth = null;
    const element = options.element.value;
    if (from === null || element === null || !options.enabled()) return;
    const to = element.getBoundingClientRect().width;
    if (Math.abs(to - from) < 1) return;
    const shell = options.shell.value;
    element.style.justifySelf = 'end';
    shell?.style.setProperty('width', '100%');
    const current = element.animate(
      [{ width: `${from}px` }, { width: `${to}px` }],
      { duration: durationMs(element), easing: easing(element) },
    );
    current.pause();
    animation = current;
    current.addEventListener('finish', () => { if (animation === current) release(); });
    track(current);
    requestAnimationFrame(() => requestAnimationFrame(() => { if (animation === current) current.play(); }));
  }, { flush: 'post' });

  onScopeDispose(() => {
    stopTracking();
    cancelRunning();
  });
}

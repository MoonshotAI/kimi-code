type DurationToken = '--duration-fast' | '--duration-base' | '--duration-slow';
type EasingToken = '--ease-out' | '--ease-in-out';

export type SlideKind = 'height' | 'width' | 'overlay';

export interface SlideOptions {
  kind: SlideKind | (() => SlideKind);
  fade?: boolean;
  enter?: DurationToken;
  leave?: DurationToken;
  easing?: EasingToken;
  skip?: (el: HTMLElement, phase: 'enter' | 'leave') => boolean;
}

export function prefersReducedMotion(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function rootToken(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

export function durationMs(token: DurationToken): number {
  const raw = rootToken(token);
  const value = Number.parseFloat(raw);
  if (!Number.isFinite(value)) return 0;
  return raw.endsWith('ms') ? value : value * 1000;
}

export function easingOf(token: EasingToken): string {
  return rootToken(token) || 'ease';
}

export function isOnScreen(el: Element): boolean {
  const rect = el.getBoundingClientRect();
  return rect.bottom >= 0 && rect.top <= window.innerHeight;
}

interface Running {
  animation: Animation;
  from: number;
  to: number;
}

export function useSlide(options: SlideOptions) {
  const running = new WeakMap<Element, Running>();
  let resumeFrom: number | null = null;

  function shownPart(el: Element): number | null {
    const run = running.get(el);
    if (!run) return null;
    const progress = run.animation.effect?.getComputedTiming().progress ?? 1;
    return run.from + (run.to - run.from) * progress;
  }

  function play(target: Element, phase: 'enter' | 'leave', done: () => void): void {
    const el = target as HTMLElement;
    const to = phase === 'enter' ? 1 : 0;
    const from = shownPart(el) ?? (phase === 'enter' ? resumeFrom ?? 0 : 1);
    resumeFrom = null;
    running.get(el)?.animation.cancel();
    const duration = durationMs((phase === 'enter' ? options.enter : options.leave) ?? '--duration-base');
    if (typeof el.animate !== 'function' || duration === 0 || prefersReducedMotion() || options.skip?.(el, phase)) {
      done();
      return;
    }
    const kind = typeof options.kind === 'function' ? options.kind() : options.kind;
    const full = kind === 'width' ? el.offsetWidth : Math.min(el.offsetHeight, window.innerHeight);
    const frame = (part: number): Keyframe => ({
      ...(kind === 'overlay' ? { transform: `translateX(${(1 - part) * 100}%)` } : { [kind]: `${full * part}px` }),
      ...(options.fade ? { opacity: part } : {}),
    });
    const overflow = el.style.overflow;
    if (kind !== 'overlay') el.style.overflow = 'clip';
    const animation = el.animate([frame(from), frame(to)], {
      duration,
      easing: easingOf(options.easing ?? '--ease-out'),
      fill: phase === 'leave' ? 'forwards' : 'none',
    });
    running.set(el, { animation, from, to });
    const settle = (): void => {
      if (running.get(el)?.animation !== animation) return;
      running.delete(el);
      el.style.overflow = overflow;
      done();
    };
    animation.addEventListener('finish', settle);
    animation.addEventListener('cancel', () => {
      el.style.overflow = overflow;
    });
  }

  return {
    css: false,
    onEnter: (el: Element, done: () => void): void => play(el, 'enter', done),
    onLeave: (el: Element, done: () => void): void => play(el, 'leave', done),
    onAfterLeave: (el: Element): void => {
      const part = shownPart(el);
      resumeFrom = part !== null && part > 0 ? part : null;
      running.delete(el);
    },
  };
}

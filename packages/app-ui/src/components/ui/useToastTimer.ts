import { onUnmounted } from 'vue';

export interface ToastTimer {
  pause: () => void;
  resume: () => void;
  hold: (reason: string) => void;
  release: (reason: string) => void;
  dispose: () => void;
}

export function useToastTimer(options: { duration: () => number; onExpire: () => void }): ToastTimer {
  let handle: ReturnType<typeof setTimeout> | null = null;
  let startedAt = 0;
  let remaining = 0;
  let scheduled = false;
  let disposed = false;
  const holds = new Set<string>();

  function run(): void {
    if (disposed || !scheduled || holds.size > 0 || handle !== null) return;
    startedAt = Date.now();
    handle = setTimeout(() => {
      handle = null;
      if (!disposed) options.onExpire();
    }, Math.max(0, remaining));
  }

  function stop(): void {
    if (handle === null) return;
    clearTimeout(handle);
    handle = null;
    remaining = Math.max(0, remaining - (Date.now() - startedAt));
  }

  function hold(reason: string): void {
    if (disposed || holds.has(reason)) return;
    const shouldStop = holds.size === 0;
    holds.add(reason);
    if (shouldStop) stop();
  }

  function release(reason: string): void {
    if (!holds.delete(reason)) return;
    if (holds.size === 0) run();
  }

  function dispose(): void {
    disposed = true;
    if (handle !== null) clearTimeout(handle);
    handle = null;
    holds.clear();
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibilityChange);
    if (typeof window !== 'undefined') {
      window.removeEventListener('blur', onWindowBlur);
      window.removeEventListener('focus', onWindowFocus);
    }
  }

  function onVisibilityChange(): void {
    if (document.hidden) hold('hidden');
    else release('hidden');
  }
  function onWindowBlur(): void {
    hold('blurred');
  }
  function onWindowFocus(): void {
    release('blurred');
  }

  const duration = options.duration();
  if (duration > 0) {
    const touch = typeof window !== 'undefined' && window.matchMedia?.('(hover: none)').matches;
    remaining = duration + (touch ? 5000 : 0);
    scheduled = true;
    if (typeof document !== 'undefined') {
      if (document.hidden) holds.add('hidden');
    }
    run();
  }
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibilityChange);
  if (typeof window !== 'undefined') {
    window.addEventListener('blur', onWindowBlur);
    window.addEventListener('focus', onWindowFocus);
  }
  onUnmounted(dispose);

  return {
    pause: () => hold('hover'),
    resume: () => release('hover'),
    hold,
    release,
    dispose,
  };
}

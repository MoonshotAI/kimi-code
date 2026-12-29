const BEZIER_X1 = 0.4;
const BEZIER_Y1 = 0;
const BEZIER_X2 = 0.2;
const BEZIER_Y2 = 1;

function curveX(t: number): number {
  const u = 1 - t;
  return 3 * u * u * t * BEZIER_X1 + 3 * u * t * t * BEZIER_X2 + t * t * t;
}

function curveY(t: number): number {
  const u = 1 - t;
  return 3 * u * u * t * BEZIER_Y1 + 3 * u * t * t * BEZIER_Y2 + t * t * t;
}

function curveDerivativeX(t: number): number {
  const u = 1 - t;
  return 3 * u * u * BEZIER_X1 + 6 * u * t * (BEZIER_X2 - BEZIER_X1) + 3 * t * t * (1 - BEZIER_X2);
}

export function easeInOutStandard(x: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  let t = x;
  for (let i = 0; i < 8; i++) {
    const diff = curveX(t) - x;
    if (Math.abs(diff) < 1e-6) return curveY(t);
    const slope = curveDerivativeX(t);
    if (Math.abs(slope) < 1e-6) break;
    t -= diff / slope;
  }
  let low = 0;
  let high = 1;
  t = x;
  for (let i = 0; i < 24; i++) {
    const cx = curveX(t);
    if (Math.abs(cx - x) < 1e-6) break;
    if (cx < x) low = t;
    else high = t;
    t = (low + high) / 2;
  }
  return curveY(t);
}

export function computeInnerRevealBottomGap(input: {
  viewHeight: number;
  groupFadeHeight: number;
  dockVeilTopOffset?: number | null;
  margin?: number;
}): number {
  const margin = input.margin ?? 4;
  const groupClearOffset = input.viewHeight - input.groupFadeHeight;
  const dockClearOffset = input.dockVeilTopOffset ?? Infinity;
  const clearBottomOffset = Math.min(groupClearOffset, dockClearOffset);
  return Math.max(0, input.viewHeight - (clearBottomOffset - margin));
}

export function computeInnerRevealScrollTop(input: {
  headContentTop: number;
  rowHeight: number;
  viewHeight: number;
  currentScrollTop: number;
  topGap?: number;
  bottomGap?: number;
}): number {
  const topGap = input.topGap ?? 12;
  const bottomGap = input.bottomGap ?? 24;
  const { headContentTop, rowHeight, viewHeight, currentScrollTop } = input;
  if (viewHeight <= 0) return currentScrollTop;
  const available = viewHeight - topGap - bottomGap;
  let target: number;
  if (rowHeight <= available) {
    const minHeadTop = currentScrollTop + topGap;
    const maxRowBottom = currentScrollTop + viewHeight - bottomGap;
    const rowBottom = headContentTop + rowHeight;
    if (headContentTop >= minHeadTop && rowBottom <= maxRowBottom) {
      target = currentScrollTop;
    } else if (headContentTop < minHeadTop) {
      target = headContentTop - topGap;
    } else {
      target = rowBottom - (viewHeight - bottomGap);
    }
  } else {
    target = headContentTop - topGap;
  }
  return Math.max(0, target);
}

export function animateInnerScroll(
  container: HTMLElement,
  targetScrollTop: number,
  options: {
    durationMs?: number;
    reducedMotion?: boolean;
    now?: () => number;
    requestFrame?: (callback: () => void) => number;
    cancelFrame?: (handle: number) => void;
    beforeFrame?: () => void;
    onDone?: () => void;
  } = {},
): () => void {
  const duration = options.durationMs ?? 160;
  const now = options.now ?? (() => performance.now());
  const raf = options.requestFrame ?? ((cb: () => void) => requestAnimationFrame(cb));
  const caf = options.cancelFrame ?? ((id: number) => cancelAnimationFrame(id));
  const startScrollTop = container.scrollTop;
  let frame = 0;
  let stopped = false;

  function stop(): void {
    if (stopped) return;
    stopped = true;
    if (frame) caf(frame);
    frame = 0;
    container.removeEventListener('wheel', onManualInput);
    container.removeEventListener('touchstart', onManualInput);
    options.onDone?.();
  }

  function onManualInput(): void {
    stop();
  }

  container.addEventListener('wheel', onManualInput, { passive: true });
  container.addEventListener('touchstart', onManualInput, { passive: true });

  if (options.reducedMotion || duration <= 0 || Math.abs(targetScrollTop - startScrollTop) < 0.5) {
    options.beforeFrame?.();
    container.scrollTop = targetScrollTop;
    stop();
    return stop;
  }

  const startTime = now();
  let lastTime = startTime;
  let settleElapsed = 0;

  function tick(): void {
    if (stopped) return;
    options.beforeFrame?.();
    const time = now();
    const elapsed = time - startTime;
    if (elapsed < duration) {
      const progress = easeInOutStandard(elapsed / duration);
      container.scrollTop = startScrollTop + (targetScrollTop - startScrollTop) * progress;
      lastTime = time;
      frame = raf(tick);
      return;
    }
    container.scrollTop = targetScrollTop;
    settleElapsed += Math.max(0, time - lastTime);
    lastTime = time;
    if (settleElapsed < 60) {
      frame = raf(tick);
      return;
    }
    stop();
  }

  frame = raf(tick);
  return stop;
}

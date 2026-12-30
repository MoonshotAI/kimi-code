interface Span {
  top: number;
  bottom: number;
  height: number;
}

export function keepInViewDelta(view: Span, target: Span, gap: number): number {
  const top = target.top - view.top - gap;
  const bottom = target.bottom - view.bottom + gap;
  return top < 0 || target.height > view.height - 2 * gap ? top : Math.max(0, bottom);
}

import type { Rectangle } from 'electron';

type BrowserOverlayBoundsListener = (bounds: Rectangle | null) => void;

const listeners = new Set<BrowserOverlayBoundsListener>();
let current: Rectangle | null = null;

export function reportBrowserOverlayBounds(bounds: Rectangle | null): void {
  if (bounds === current || (bounds !== null && current !== null && bounds.x === current.x && bounds.y === current.y && bounds.width === current.width && bounds.height === current.height)) return;
  current = bounds === null ? null : { ...bounds };
  for (const listener of listeners) listener(current);
}

export function visibleBrowserOverlayBounds(): Rectangle | null {
  return current;
}

export function onBrowserOverlayBounds(listener: BrowserOverlayBoundsListener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

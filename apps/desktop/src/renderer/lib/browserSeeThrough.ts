export interface BrowserSeeThroughHole {
  x: number;
  y: number;
  width: number;
  height: number;
}

export const BROWSER_SEE_THROUGH_CLASS = 'browser-see-through';

const HOLE_PROPERTIES = ['--browser-hole-x', '--browser-hole-y', '--browser-hole-w', '--browser-hole-h'] as const;
const COVER_PROPERTIES = ['--browser-cover-x', '--browser-cover-y', '--browser-cover-w', '--browser-cover-h'] as const;

const holes = new Map<string, BrowserSeeThroughHole>();
let cover: BrowserSeeThroughHole | null = null;

function rectValues(rect: BrowserSeeThroughHole): number[] {
  return [rect.x, rect.y, Math.max(0, rect.width), Math.max(0, rect.height)];
}

function render(): void {
  const root = document.documentElement;
  const hole = [...holes.values()].at(-1);
  if (hole === undefined) {
    root.classList.remove(BROWSER_SEE_THROUGH_CLASS);
    for (const property of [...HOLE_PROPERTIES, ...COVER_PROPERTIES]) root.style.removeProperty(property);
    return;
  }
  const holeValues = rectValues(hole);
  const coverValues = rectValues(cover ?? { x: 0, y: 0, width: 0, height: 0 });
  HOLE_PROPERTIES.forEach((property, index) => root.style.setProperty(property, `${holeValues[index]}px`));
  COVER_PROPERTIES.forEach((property, index) => root.style.setProperty(property, `${coverValues[index]}px`));
  root.classList.add(BROWSER_SEE_THROUGH_CLASS);
}

export function setBrowserSeeThroughCover(rect: BrowserSeeThroughHole | null): void {
  cover = rect;
  render();
}

export function setBrowserSeeThrough(browserId: string, hole: BrowserSeeThroughHole | null): void {
  if (hole === null) {
    if (!holes.delete(browserId)) return;
  } else {
    holes.delete(browserId);
    holes.set(browserId, hole);
  }
  render();
}

export function hasBrowserSeeThrough(browserId: string): boolean {
  return holes.has(browserId);
}

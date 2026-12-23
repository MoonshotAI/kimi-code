export interface BrowserSeeThroughHole {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface BrowserSeeThroughCover extends BrowserSeeThroughHole {
  radius?: number;
  curvature?: number;
}

export const BROWSER_SEE_THROUGH_CLASS = 'browser-see-through';

const HOLE_PROPERTIES = ['--browser-hole-x', '--browser-hole-y', '--browser-hole-w', '--browser-hole-h'] as const;
const COVER_PROPERTIES = ['--browser-cover-x', '--browser-cover-y', '--browser-cover-w', '--browser-cover-h'] as const;
const COVER_IMAGE_PROPERTY = '--browser-cover-image';
const CORNER_STEPS = 12;

const holes = new Map<string, BrowserSeeThroughHole>();
let cover: BrowserSeeThroughCover | null = null;

function rectValues(rect: BrowserSeeThroughHole): number[] {
  return [rect.x, rect.y, Math.max(0, rect.width), Math.max(0, rect.height)];
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}

export function roundedCoverPath(width: number, height: number, radius: number, curvature = 1): string {
  const r = Math.max(0, Math.min(radius, width / 2, height / 2));
  const exponent = 2 / 2 ** (curvature > 0 ? curvature : 1);
  const corners = [
    { cx: width - r, cy: r, from: -Math.PI / 2 },
    { cx: width - r, cy: height - r, from: 0 },
    { cx: r, cy: height - r, from: Math.PI / 2 },
    { cx: r, cy: r, from: Math.PI },
  ];
  const points: string[] = [];
  for (const corner of corners) {
    for (let step = 0; step <= CORNER_STEPS; step++) {
      const angle = corner.from + (step / CORNER_STEPS) * (Math.PI / 2);
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      const x = corner.cx + r * Math.sign(cos) * Math.abs(cos) ** exponent;
      const y = corner.cy + r * Math.sign(sin) * Math.abs(sin) ** exponent;
      points.push(`${round(x)} ${round(y)}`);
    }
  }
  return `M${points.join('L')}Z`;
}

function coverImage(rect: BrowserSeeThroughCover): string | null {
  if (rect.radius === undefined || rect.radius <= 0 || rect.width <= 0 || rect.height <= 0) return null;
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='${round(rect.width)}' height='${round(rect.height)}' viewBox='0 0 ${round(rect.width)} ${round(rect.height)}' preserveAspectRatio='none'><path d='${roundedCoverPath(rect.width, rect.height, rect.radius, rect.curvature)}'/></svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}
let covered = false;

interface SeeThroughElement {
  classList: {
    add: (name: string) => void;
    remove: (name: string) => void;
  };
  style: {
    setProperty: (name: string, value: string) => void;
    removeProperty: (name: string) => void;
  };
}

function documentRoot(): SeeThroughElement | undefined {
  return (globalThis as { document?: { documentElement?: SeeThroughElement } }).document?.documentElement;
}

function render(): void {
  const root = documentRoot();
  if (root === undefined) return;
  const hole = covered ? undefined : [...holes.values()].at(-1);
  if (hole === undefined) {
    root.classList.remove(BROWSER_SEE_THROUGH_CLASS);
    for (const property of [...HOLE_PROPERTIES, ...COVER_PROPERTIES, COVER_IMAGE_PROPERTY]) root.style.removeProperty(property);
    return;
  }
  const holeValues = rectValues(hole);
  const coverValues = rectValues(cover ?? { x: 0, y: 0, width: 0, height: 0 });
  HOLE_PROPERTIES.forEach((property, index) => root.style.setProperty(property, `${holeValues[index]}px`));
  COVER_PROPERTIES.forEach((property, index) => root.style.setProperty(property, `${coverValues[index]}px`));
  const image = cover === null ? null : coverImage(cover);
  if (image === null) root.style.removeProperty(COVER_IMAGE_PROPERTY);
  else root.style.setProperty(COVER_IMAGE_PROPERTY, image);
  root.classList.add(BROWSER_SEE_THROUGH_CLASS);
}

export function setBrowserSeeThroughCover(rect: BrowserSeeThroughCover | null): void {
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

export function setBrowserSeeThroughCovered(next: boolean): void {
  if (covered === next) return;
  covered = next;
  render();
}

export function hasBrowserSeeThrough(browserId: string): boolean {
  return !covered && holes.has(browserId);
}

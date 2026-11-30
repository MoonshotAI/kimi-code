export interface ViewportSize {
  width: number;
  height: number;
}

let readReal: (() => ViewportSize) | null = null;

export function realViewportSize(): ViewportSize {
  return readReal?.() ?? { width: window.innerWidth, height: window.innerHeight };
}

function getter(target: object, key: string): (() => number) | null {
  for (let owner: object | null = target; owner !== null; owner = Object.getPrototypeOf(owner) as object | null) {
    const descriptor = Object.getOwnPropertyDescriptor(owner, key);
    if (descriptor === undefined) continue;
    if (!('get' in descriptor)) return null;
    const original: object = Object.defineProperty({}, key, descriptor);
    return () => Reflect.get(original, key, target) as number;
  }
  return null;
}

function confine(target: object, key: string, real: () => number, visible: () => number | undefined): void {
  Object.defineProperty(target, key, { configurable: true, get: () => visible() ?? real() });
}

export function confineViewport(): (size: ViewportSize | null) => void {
  const innerWidth = getter(window, 'innerWidth');
  const innerHeight = getter(window, 'innerHeight');
  if (innerWidth === null || innerHeight === null) return () => {};
  let visible: ViewportSize | null = null;
  readReal = () => ({ width: innerWidth(), height: innerHeight() });
  confine(window, 'innerWidth', innerWidth, () => visible?.width);
  confine(window, 'innerHeight', innerHeight, () => visible?.height);
  const maybeViewport: VisualViewport | null | undefined = window.visualViewport;
  const vv = maybeViewport ?? null;
  const vvWidth = vv === null ? null : getter(vv, 'width');
  const vvHeight = vv === null ? null : getter(vv, 'height');
  if (vv !== null && vvWidth !== null && vvHeight !== null) {
    confine(vv, 'width', vvWidth, () => (visible === null ? undefined : Math.min(visible.width, vvWidth())));
    confine(vv, 'height', vvHeight, () => (visible === null ? undefined : Math.min(visible.height, vvHeight())));
  }
  return (size) => {
    const changed = size?.width !== visible?.width || size?.height !== visible?.height;
    visible = size;
    if (changed) window.dispatchEvent(new Event('resize'));
  };
}

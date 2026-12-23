import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { dimsFromMedia, openImagePreview, previewPadding } from '../../../src/renderer/client/lib/mediaPreview';
import type { ToolMedia } from '../../../src/renderer/core/client';

const readFrom =
  (tokens: Record<string, string>) =>
  (name: string): string =>
    tokens[name] ?? '';

describe('previewPadding', () => {
  it('clears native window controls without changing the other edges', () => {
    expect(previewPadding(readFrom({ '--media-preview-top-inset': '40px' }))).toEqual({
      top: 96, bottom: 56, left: 24, right: 24,
    });
    expect(previewPadding(readFrom({ '--media-preview-top-inset': '32px' })).top).toBe(88);
  });

  it.each(['0px', '-40px', 'invalid'])('ignores an unusable native inset: %s', (inset) => {
    expect(previewPadding(readFrom({ '--media-preview-top-inset': inset })).top).toBe(56);
  });

  it('derives the inset from the spacing tokens', () => {
    expect(previewPadding(readFrom({ '--space-6': '24px', '--space-8': '32px' }))).toEqual({
      top: 56,
      bottom: 56,
      left: 24,
      right: 24,
    });
  });

  it('follows token changes instead of freezing literals', () => {
    expect(previewPadding(readFrom({ '--space-6': '16px', '--space-8': '40px' }))).toEqual({
      top: 56,
      bottom: 56,
      left: 16,
      right: 16,
    });
  });

  it('falls back to the token scale values when tokens are missing or malformed', () => {
    expect(previewPadding(readFrom({}))).toEqual({ top: 56, bottom: 56, left: 24, right: 24 });
    expect(previewPadding(readFrom({ '--space-6': 'abc', '--space-8': '-4px' }))).toEqual({
      top: 56,
      bottom: 56,
      left: 24,
      right: 24,
    });
  });

  it('reserves horizontal clearance for gallery arrows only when arrows are shown', () => {
    expect(previewPadding(readFrom({}), false)).toEqual({ top: 56, bottom: 56, left: 24, right: 24 });
    expect(previewPadding(readFrom({}), true)).toEqual({ top: 56, bottom: 56, left: 83, right: 83 });
    expect(
      previewPadding(readFrom({ '--space-6': '24px', '--space-2': '12px', '--media-preview-top-inset': '40px' }), true),
    ).toEqual({ top: 96, bottom: 56, left: 87, right: 87 });
  });
});

describe('dimsFromMedia', () => {
  it('parses well-formed dimensions', () => {
    expect(dimsFromMedia({ kind: 'image', url: 'u', dimensions: '800x600' })).toEqual({ w: 800, h: 600 });
  });

  it('rejects missing, malformed, zero and absurd dimensions', () => {
    expect(dimsFromMedia({ kind: 'image', url: 'u' })).toBeNull();
    expect(dimsFromMedia({ kind: 'image', url: 'u', dimensions: 'abc' })).toBeNull();
    expect(dimsFromMedia({ kind: 'image', url: 'u', dimensions: '0x10' })).toBeNull();
    expect(dimsFromMedia({ kind: 'image', url: 'u', dimensions: '999999999999x10' })).toBeNull();
  });
});

interface FakePswp {
  options: Record<string, unknown>;
  handlers: Map<string, Array<(arg?: unknown) => void>>;
  currIndex: number;
  refreshes: number[];
  emit(evt: string, arg?: unknown): void;
  getItemData(i: number): Record<string, unknown>;
  currSlide: {
    currZoomLevel: number;
    zoomLevels: { fit: number; min: number; max: number };
    pan: { x: number; y: number };
  };
  zoomCalls: Array<{ level: number; point?: { x: number; y: number }; duration?: number | false }>;
  panCalls: Array<{ x: number; y: number }>;
}

const hoisted = vi.hoisted(() => ({
  instances: [] as unknown[],
  pendingBlobs: [] as Array<() => void>,
  revoked: [] as string[],
  created: [] as string[],
  imageSizes: new Map<string, { w: number; h: number }>(),
}));

vi.mock('photoswipe', () => {
  class FakePhotoSwipe {
    options: { dataSource: Array<Record<string, unknown>>; index?: number; zoomAnimationDuration: number };
    handlers = new Map<string, Array<(arg?: unknown) => void>>();
    mainScroll = { itemHolders: [{ slide: null }, { slide: null }, { slide: null }] };
    refreshes: number[] = [];
    currIndex: number;
    hasMouse = true;
    ui: unknown;
    element: unknown;
    viewportSize = { x: 1280, y: 800 };
    zoomCalls: Array<{ level: number; point?: { x: number; y: number }; duration?: number | false }> = [];
    panCalls: Array<{ x: number; y: number }> = [];
    animations = { stopAllPan: () => {} };
    currSlide = {
      currZoomLevel: 0.5,
      zoomLevels: { fit: 0.5, min: 0.5, max: 4 },
      pan: { x: 0, y: 0 },
      isPannable: () => this.currSlide.currZoomLevel > this.currSlide.zoomLevels.fit,
      zoomTo: (level: number, point?: { x: number; y: number }, duration?: number | false) => {
        this.zoomCalls.push({ level, point, duration });
        const zl = this.currSlide.zoomLevels;
        this.currSlide.currZoomLevel = Math.min(zl.max, Math.max(zl.min, level));
        if (!duration) this.emit('zoomPanUpdate');
      },
      panTo: (x: number, y: number) => {
        this.panCalls.push({ x, y });
        this.currSlide.pan.x = x;
        this.currSlide.pan.y = y;
        this.emit('zoomPanUpdate');
      },
    };
    constructor(options: { dataSource: Array<Record<string, unknown>>; index?: number }) {
      this.options = { ...options, zoomAnimationDuration: 200 };
      this.currIndex = options.index ?? 0;
      hoisted.instances.push(this);
    }
    addFilter(): void {}
    on(evt: string, cb: (arg?: unknown) => void): void {
      const list = this.handlers.get(evt) ?? [];
      list.push(cb);
      this.handlers.set(evt, list);
    }
    emit(evt: string, arg?: unknown): void {
      for (const cb of this.handlers.get(evt) ?? []) cb(arg);
    }
    getViewportCenterPoint(): { x: number; y: number } {
      return { x: this.viewportSize.x / 2, y: this.viewportSize.y / 2 };
    }
    getItemData(i: number): Record<string, unknown> {
      return this.options.dataSource[i]!;
    }
    refreshSlideContent(i: number): void {
      this.refreshes.push(i);
    }
    init(): void {
      this.emit('uiRegister');
      this.emit('change');
      this.emit('afterInit');
    }
    close(): void {
      this.emit('closingAnimationStart');
      this.emit('destroy');
    }
  }
  return { default: FakePhotoSwipe };
});

const api = {
  getFileBlob: (fileId: string) =>
    new Promise<Blob>((resolve) => {
      hoisted.pendingBlobs.push(() => resolve(new Blob([fileId])));
    }),
  getSessionMediaBlob: (sessionId: string, fileId: string) =>
    new Promise<Blob>((resolve) => {
      hoisted.pendingBlobs.push(() => resolve(new Blob([sessionId, fileId])));
    }),
};

const realCreateObjectURL = URL.createObjectURL.bind(URL);
const realRevokeObjectURL = URL.revokeObjectURL.bind(URL);

beforeEach(() => {
  hoisted.instances.length = 0;
  hoisted.pendingBlobs.length = 0;
  hoisted.revoked.length = 0;
  hoisted.created.length = 0;
  hoisted.imageSizes.clear();
  vi.stubGlobal('Image', class {
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    naturalWidth = 0;
    naturalHeight = 0;
    private currentSrc = '';
    get src(): string {
      return this.currentSrc;
    }
    set src(value: string) {
      this.currentSrc = value;
      if (value === '') return;
      const dims = hoisted.imageSizes.get(value) ?? { w: 640, h: 480 };
      queueMicrotask(() => {
        this.naturalWidth = dims.w;
        this.naturalHeight = dims.h;
        this.onload?.();
      });
    }
  });
  vi.stubGlobal('document', { documentElement: {} });
  vi.stubGlobal('getComputedStyle', () => ({ getPropertyValue: () => '' }));
  URL.createObjectURL = (() => {
    const url = `blob:mock-${hoisted.created.length}`;
    hoisted.created.push(url);
    return url;
  }) as typeof URL.createObjectURL;
  URL.revokeObjectURL = ((url: string) => {
    hoisted.revoked.push(url);
  }) as typeof URL.revokeObjectURL;
});

afterEach(() => {
  URL.createObjectURL = realCreateObjectURL;
  URL.revokeObjectURL = realRevokeObjectURL;
});

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));
const flushBlobs = (): void => {
  while (hoisted.pendingBlobs.length > 0) hoisted.pendingBlobs.shift()!();
};
const pswp = (): FakePswp => hoisted.instances[0] as FakePswp;

const media = (i: number, dimensions = '640x480'): ToolMedia => ({
  kind: 'image',
  url: `app://media/${i}`,
  fileId: `f${i}`,
  dimensions,
});

const thumb = (src: string, w = 640, h = 480): HTMLImageElement =>
  ({ currentSrc: src, naturalWidth: w, naturalHeight: h }) as HTMLImageElement;

describe('openImagePreview slide lifecycle', () => {
  it('resets slide data when a resolved slide is pruned, so revisiting never touches the revoked URL', async () => {
    const images = Array.from({ length: 6 }, (_, i) => media(i));
    openImagePreview({ api, images, index: 0, thumbImg: null, onClose: () => {} });
    flushBlobs();
    await flush();
    const p = pswp();
    flushBlobs();
    await flush();
    const urlBeforePrune = p.getItemData(0).src as string;
    p.currIndex = 3;
    p.emit('change');
    expect(hoisted.revoked).toEqual([urlBeforePrune]);
    expect(p.getItemData(0).src).toBeUndefined();
    expect(p.getItemData(0).w).toBe(640);
    flushBlobs();
    await flush();
    p.currIndex = 0;
    p.emit('change');
    flushBlobs();
    await flush();
    const reResolved = p.getItemData(0).src as string;
    expect(reResolved.startsWith('blob:mock-')).toBe(true);
    expect(reResolved).not.toBe(urlBeforePrune);
    expect(p.refreshes).toEqual([]);
    p.emit('openingAnimationEnd');
    expect(p.refreshes).toEqual([3, 0]);
  });

  it('never refreshes a slide while the preview is closing', async () => {
    const images = Array.from({ length: 3 }, (_, i) => media(i));
    openImagePreview({ api, images, index: 0, thumbImg: thumb('thumb://0'), onClose: () => {} });
    await flush();
    const p = pswp();
    p.emit('openingAnimationEnd');
    p.currIndex = 1;
    p.emit('change');
    p.emit('closingAnimationStart');
    flushBlobs();
    await flush();
    expect(p.refreshes).toEqual([]);
  });

  it('never exposes protected media URLs after authorized image loads fail', async () => {
    const requested: string[] = [];
    vi.stubGlobal('Image', class {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      naturalWidth = 0;
      naturalHeight = 0;
      set src(value: string) {
        requested.push(value);
        queueMicrotask(() => this.onerror?.());
      }
    });
    const failingApi = {
      getFileBlob: vi.fn(async () => { throw new Error('media temporarily unavailable'); }),
      getSessionMediaBlob: vi.fn(),
    };
    const images = Array.from({ length: 3 }, (_, i) => media(i));

    openImagePreview({ api: failingApi, images, index: 0, thumbImg: null, onClose: () => {} });
    await flush();

    expect(requested).toEqual([]);
    for (let i = 0; i < images.length; i++) {
      expect(pswp().getItemData(i).src).toBeUndefined();
    }
  });

  it.each([
    { name: 'wide strip', actual: { w: 2000, h: 120 }, declared: '2000x120' },
    { name: 'cropped wide strip with stale original dimensions', actual: { w: 2872, h: 180 }, declared: '2872x1736' },
    { name: 'tall strip', actual: { w: 200, h: 1800 }, declared: '200x1800' },
    { name: 'landscape', actual: { w: 1600, h: 1000 }, declared: '1600x1000' },
    { name: 'small square', actual: { w: 64, h: 64 }, declared: '64x64' },
  ])('sizes slides from decoded image dimensions for a $name', async ({ actual, declared }) => {
    hoisted.imageSizes.set('blob:mock-0', actual);
    openImagePreview({ api, images: [media(0, declared)], index: 0, thumbImg: null, onClose: () => {} });
    flushBlobs();
    await flush();
    expect(pswp().getItemData(0)).toMatchObject({ w: actual.w, h: actual.h });
  });

  it('keeps real aspect ratios after the opening zoom and across gallery navigation', async () => {
    const images = [media(0, '2872x1736'), media(1, '2872x1736'), media(2, '64x64')];
    hoisted.imageSizes.set('blob:mock-0', { w: 64, h: 64 });
    hoisted.imageSizes.set('blob:mock-1', { w: 300, h: 1600 });
    hoisted.imageSizes.set('blob:mock-2', { w: 2872, h: 180 });
    openImagePreview({ api, images, index: 0, thumbImg: thumb('thumb://0', 2872, 180), onClose: () => {} });
    await flush();
    const p = pswp();
    flushBlobs();
    await flush();
    p.emit('openingAnimationEnd');
    flushBlobs();
    await flush();
    expect(p.getItemData(0)).toMatchObject({ w: 2872, h: 180 });
    expect(p.getItemData(1)).toMatchObject({ w: 300, h: 1600 });
    expect(p.getItemData(2)).toMatchObject({ w: 64, h: 64 });
  });
});


interface FakeWheelPayload {
  originalEvent: WheelEvent;
  defaultPrevented: boolean;
  preventDefault(): void;
}

function fireWheel(
  p: FakePswp,
  init: { ctrlKey?: boolean; deltaMode?: number; deltaX?: number; deltaY: number; clientX?: number; clientY?: number },
): FakeWheelPayload {
  const ev: FakeWheelPayload = {
    originalEvent: {
      ctrlKey: false,
      deltaMode: 0,
      deltaX: 0,
      clientX: 400,
      clientY: 300,
      ...init,
    } as WheelEvent,
    defaultPrevented: false,
    preventDefault() {
      this.defaultPrevented = true;
    },
  };
  for (const cb of p.handlers.get('wheel') ?? []) cb(ev);
  return ev;
}

async function openWheelPreview() {
  const zoomPercents: number[] = [];
  const handle = openImagePreview({
    api,
    images: [media(0, '2400x1600')],
    index: 0,
    thumbImg: null,
    onClose: () => {},
    onZoomChange: (percent) => zoomPercents.push(percent),
  });
  flushBlobs();
  await flush();
  const p = pswp();
  p.currSlide.zoomLevels.fit = 0.5;
  p.currSlide.zoomLevels.min = 0.5;
  p.currSlide.zoomLevels.max = 4;
  p.currSlide.currZoomLevel = 1;
  p.currSlide.pan = { x: 100, y: 200 };
  return { p, handle, zoomPercents };
}

describe('openImagePreview wheel gestures', () => {
  it('disables wheelToZoom and prevents PhotoSwipe default wheel handling', async () => {
    const { p } = await openWheelPreview();
    expect(p.options.wheelToZoom).not.toBe(true);
    const ev = fireWheel(p, { deltaX: 20, deltaY: 12 });
    expect(ev.defaultPrevented).toBe(true);
  });

  it('pans on two-finger trackpad pixel scroll without changing zoom', async () => {
    const { p } = await openWheelPreview();
    fireWheel(p, { deltaX: 30, deltaY: 12 });
    fireWheel(p, { deltaX: 0, deltaY: -16.5 });
    fireWheel(p, { deltaX: 0, deltaY: 24 });
    fireWheel(p, { deltaX: 8, deltaY: 120 });

    expect(p.currSlide.pan.x).toBeCloseTo(62, 6);
    expect(p.currSlide.pan.y).toBeCloseTo(60.5, 6);
    expect(p.currSlide.currZoomLevel).toBe(1);
    expect(p.zoomCalls).toEqual([]);
  });

  it('does not pan or zoom when trackpad scrolls at fit zoom', async () => {
    const { p } = await openWheelPreview();
    p.currSlide.currZoomLevel = 0.5;
    fireWheel(p, { deltaX: 20, deltaY: -30 });
    fireWheel(p, { deltaX: 0, deltaY: 12.5 });

    expect(p.currSlide.pan).toEqual({ x: 100, y: 200 });
    expect(p.currSlide.currZoomLevel).toBe(0.5);
    expect(p.zoomCalls).toEqual([]);
    expect(p.panCalls).toEqual([]);
  });

  it('zooms around the pointer on pinch or ctrl+wheel without panning and clamps extreme deltas', async () => {
    const { p, zoomPercents } = await openWheelPreview();
    const ev = fireWheel(p, { ctrlKey: true, deltaX: 0, deltaY: -20, clientX: 520, clientY: 360 });

    expect(ev.defaultPrevented).toBe(true);
    expect(p.currSlide.currZoomLevel).toBeCloseTo(2 ** 0.2, 6);
    expect(p.currSlide.pan).toEqual({ x: 100, y: 200 });
    expect(p.panCalls).toEqual([]);
    expect(p.zoomCalls.at(-1)?.point).toEqual({ x: 520, y: 360 });
    expect(zoomPercents.at(-1)).toBe(Math.round(p.currSlide.currZoomLevel * 100));

    p.currSlide.currZoomLevel = 1;
    fireWheel(p, { ctrlKey: true, deltaY: -500 });
    expect(p.currSlide.currZoomLevel).toBeCloseTo(2 ** 0.5, 6);
  });

  it('zooms on mouse wheel notches instead of panning', async () => {
    const { p } = await openWheelPreview();
    fireWheel(p, { deltaX: 0, deltaY: -100, clientX: 480, clientY: 320 });
    expect(p.currSlide.currZoomLevel).toBeCloseTo(1.2, 6);
    expect(p.currSlide.pan).toEqual({ x: 100, y: 200 });
    expect(p.panCalls).toEqual([]);
    expect(p.zoomCalls.at(-1)?.point).toEqual({ x: 480, y: 320 });

    fireWheel(p, { deltaX: 0, deltaY: 120 });
    expect(p.currSlide.currZoomLevel).toBeCloseTo(1, 6);

    fireWheel(p, { deltaMode: 1, deltaY: -1 });
    expect(p.currSlide.currZoomLevel).toBeCloseTo(1.2, 6);
    expect(p.panCalls).toEqual([]);
  });

  it('steps zoom from toolbar handle calls at viewport center and reports percentages on zoomPanUpdate', async () => {
    const { p, handle, zoomPercents } = await openWheelPreview();
    p.currSlide.currZoomLevel = 0.5;
    p.emit('zoomPanUpdate');
    expect(zoomPercents.at(-1)).toBe(50);

    handle.zoomIn();
    expect(p.currSlide.currZoomLevel).toBeCloseTo(0.625, 6);
    expect(zoomPercents.at(-1)).toBe(63);

    handle.zoomOut();
    expect(p.currSlide.currZoomLevel).toBeCloseTo(0.5, 6);

    p.currSlide.currZoomLevel = 1.5;
    handle.resetZoom();
    expect(p.currSlide.currZoomLevel).toBe(0.5);
    expect(zoomPercents.at(-1)).toBe(50);

    for (const call of p.zoomCalls.slice(-3)) {
      expect(call.duration).toBe(200);
      expect(call.point).toEqual({ x: 640, y: 400 });
    }
  });
});

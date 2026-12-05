import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { conversationToTurns, type ToolMedia } from '@moonshot-ai/app-core/client';
import type { ConversationTurn } from '@moonshot-ai/app-core/conversation';
import { openImagePreview } from '@moonshot-ai/app-client/lib';

interface FakePhotoSwipeInstance {
  options: {
    dataSource: Array<Record<string, unknown>>;
    arrowPrev: boolean;
    arrowNext: boolean;
    paddingFn: (
      viewport: { x: number; y: number },
      itemData: Record<string, unknown>,
      index: number,
    ) => { top: number; bottom: number; left: number; right: number };
  };
  currIndex: number;
  hasMouse: boolean;
  refreshed: number[];
  emit(name: string): void;
  getItemData(index: number): Record<string, unknown>;
}

const state = vi.hoisted(() => ({
  instances: [] as FakePhotoSwipeInstance[],
  imageSizes: new Map<string, { w: number; h: number }>(),
}));

vi.mock('photoswipe', () => {
  class FakePhotoSwipe {
    currIndex: number;
    hasMouse = true;
    refreshed: number[] = [];
    mainScroll = { itemHolders: [] };
    element = null;
    private handlers = new Map<string, Array<() => void>>();

    constructor(
      public options: FakePhotoSwipeInstance['options'] & {
        dataSource: Array<Record<string, unknown>>;
        index: number;
      },
    ) {
      this.currIndex = options.index;
      state.instances.push(this as unknown as FakePhotoSwipeInstance);
    }

    on(name: string, handler: () => void): void {
      this.handlers.set(name, [...(this.handlers.get(name) ?? []), handler]);
    }

    addFilter(): void {}

    emit(name: string): void {
      for (const handler of this.handlers.get(name) ?? []) handler();
    }

    getItemData(index: number): Record<string, unknown> {
      const item = this.options.dataSource[index];
      if (!item) throw new Error(`missing slide ${index}`);
      return item;
    }

    refreshSlideContent(index: number): void {
      this.refreshed.push(index);
    }

    init(): void {
      this.emit('change');
      this.emit('afterInit');
    }

    close(): void {
      this.emit('destroy');
    }
  }
  return { default: FakePhotoSwipe };
});

const realCreateObjectURL = Object.getOwnPropertyDescriptor(URL, 'createObjectURL');
const realRevokeObjectURL = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL');

beforeEach(() => {
  state.instances.length = 0;
  state.imageSizes.clear();
  vi.stubGlobal('document', { documentElement: {} });
  vi.stubGlobal('getComputedStyle', () => ({ getPropertyValue: () => '' }));
  vi.stubGlobal(
    'Image',
    class {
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
        const dims = state.imageSizes.get(value);
        queueMicrotask(() => {
          if (!dims) {
            this.onerror?.();
            return;
          }
          this.naturalWidth = dims.w;
          this.naturalHeight = dims.h;
          this.onload?.();
        });
      }
    },
  );
  Object.assign(URL, {
    createObjectURL: (blob: Blob & { fileId?: string }) => `blob:${blob.fileId}`,
    revokeObjectURL: () => {},
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  for (const [name, descriptor] of [
    ['createObjectURL', realCreateObjectURL],
    ['revokeObjectURL', realRevokeObjectURL],
  ] as const) {
    if (descriptor) Object.defineProperty(URL, name, descriptor);
    else Reflect.deleteProperty(URL, name);
  }
});

const api = {
  getFileBlob: (fileId: string) => Promise.resolve(Object.assign(new Blob([fileId]), { fileId })),
  getSessionMediaBlob: (_sessionId: string, fileId: string) =>
    Promise.resolve(Object.assign(new Blob([fileId]), { fileId })),
};

async function settle(): Promise<void> {
  for (let round = 0; round < 10; round++) await Promise.resolve();
}

function firstInstance(): FakePhotoSwipeInstance {
  const instance = state.instances[0];
  if (!instance) throw new Error('missing photoswipe instance');
  return instance;
}

const CASES = [
  {
    fileId: 'f_wide',
    path: '/tmp/wide.png',
    note: '<system>Read image file. Mime type: image/png. Size: 900000 bytes. Original dimensions: 4000x240 pixels. The attached image was downsampled to 2000x120 pixels (image/png, 240.0 KB) to fit model limits; fine detail may be lost.</system>',
    delivered: '2000x120',
    actual: { w: 2000, h: 120 },
  },
  {
    fileId: 'f_crop',
    path: '/tmp/cropped-strip.png',
    note: '<system>Read image file. Mime type: image/png. Size: 477502 bytes. Original dimensions: 2872x1736 pixels. Showing region (x=0, y=0, width=2872, height=180) of the original image at native resolution.</system>',
    delivered: '2872x180',
    actual: { w: 2872, h: 180 },
  },
  {
    fileId: 'f_tall',
    path: '/tmp/tall.png',
    note: '<system>Read image file. Mime type: image/png. Size: 12000 bytes. Original dimensions: 200x1800 pixels.</system>',
    delivered: '200x1800',
    actual: { w: 200, h: 1800 },
  },
  {
    fileId: 'f_regular',
    path: '/tmp/regular.png',
    note: '<system>Read image file. Mime type: image/png. Size: 80000 bytes. Original dimensions: 1600x1000 pixels.</system>',
    delivered: '1600x1000',
    actual: { w: 1600, h: 1000 },
  },
  {
    fileId: 'f_small',
    path: '/tmp/small.png',
    note: '<system>Read image file. Mime type: image/png. Size: 900 bytes. Original dimensions: 64x64 pixels.</system>',
    delivered: '64x64',
    actual: { w: 64, h: 64 },
  },
] as const;

function projectReadMedia(notes: readonly { fileId: string; path: string; note: string }[]): ToolMedia[] {
  const turn: ConversationTurn = {
    turn_id: 't0',
    ordinal: 0,
    turn_number: 1,
    kind: 'agent',
    status: 'ended',
    outcome: 'completed',
    started_at: '2026-01-01T00:00:00.000Z',
    steps: [],
    items: notes.map((entry, index) => ({
      type: 'tool_call',
      item_id: `read-${index}`,
      status: 'ended',
      outcome: 'completed',
      step_index: 1,
      created_at: '2026-01-01T00:00:00.000Z',
      started_at: '2026-01-01T00:00:00.000Z',
      name: 'ReadMediaFile',
      input: { path: entry.path },
      output: `<image path="${entry.path}"></image>`,
      note: entry.note,
      media: [{ kind: 'image', file_id: entry.fileId, media_type: 'image/png' }],
    })),
  };
  const turns = conversationToTurns([turn], {
    sessionId: 'session-1',
    getFileUrl: (id) => `/files/${id}`,
    getSessionMediaUrl: (sid, id) => `/sessions/${sid}/media/${id}`,
  });
  return turns.flatMap((chatTurn) => chatTurn.tools?.map((tool) => tool.media!) ?? []);
}

describe('desktop image preview aspect ratios', () => {
  it('keeps extreme, cropped, regular and small images at their real aspect ratio across gallery navigation', async () => {
    for (const entry of CASES) state.imageSizes.set(`blob:${entry.fileId}`, entry.actual);
    const images = projectReadMedia(CASES);
    expect(images.map((media) => media.dimensions)).toEqual(CASES.map((entry) => entry.delivered));

    const handle = openImagePreview({ api, images, index: 0, thumbImg: null, onClose: () => {} });
    await settle();
    const pswp = firstInstance();
    pswp.emit('openingAnimationEnd');

    for (const [i, entry] of CASES.entries()) {
      pswp.currIndex = i;
      pswp.emit('change');
      await settle();
      const data = pswp.getItemData(i);
      expect(data).toMatchObject({ w: entry.actual.w, h: entry.actual.h });
      const padding = pswp.options.paddingFn({ x: 1440, y: 900 }, data, i);
      expect(padding.left).toBeGreaterThanOrEqual(83);
      expect(padding.right).toBeGreaterThanOrEqual(83);
      expect(padding.left).toBe(padding.right);
    }
    expect(pswp.options.arrowPrev).toBe(true);
    expect(pswp.options.arrowNext).toBe(true);
    handle.close();
  });

  it('uses decoded image dimensions even when a legacy note only records the uncropped size', async () => {
    state.imageSizes.set('blob:f_crop', { w: 2872, h: 180 });
    const images = projectReadMedia([
      {
        fileId: 'f_crop',
        path: '/tmp/cropped-strip.png',
        note: '<system>Read image file. Mime type: image/png. Size: 477502 bytes. Original dimensions: 2872x1736 pixels.</system>',
      },
    ]);
    expect(images.map((media) => media.dimensions)).toEqual(['2872x1736']);

    const handle = openImagePreview({ api, images, index: 0, thumbImg: null, onClose: () => {} });
    await settle();
    const pswp = firstInstance();
    expect(pswp.getItemData(0)).toMatchObject({ w: 2872, h: 180 });
    expect(pswp.options.arrowPrev).toBe(false);
    expect(pswp.options.paddingFn({ x: 1440, y: 900 }, pswp.getItemData(0), 0)).toMatchObject({ left: 24, right: 24 });
    handle.close();
  });
});

// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, nextTick, ref, type App, type Ref } from 'vue';
import { openMenuCount } from '../../src/renderer/ui';

import type { BrowserChatLayerEvent } from '../../src/shared/browser-chat-layer';
import { FLOATING_CHAT_DEFAULT, type FloatingChatLayout } from '../../src/renderer/composables/floatingChatLayout';
import { useBrowserChatLayer } from '../../src/renderer/composables/useBrowserChatLayer';

let app: App | undefined;
let emit: (event: BrowserChatLayerEvent) => void = () => undefined;
const onCovered = vi.fn();

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe(): void {} unobserve(): void {} disconnect(): void {} });
  vi.stubGlobal('matchMedia', () => ({ matches: true }));
  Object.assign(window, {
    kimiDesktop: {
      browserChatLayerSet: vi.fn(),
      browserChatLayerCommand: vi.fn(),
      onBrowserChatLayerEvent: (cb: (event: BrowserChatLayerEvent) => void) => {
        emit = cb;
        return () => undefined;
      },
    },
  });
});

afterEach(() => {
  app?.unmount();
  app = undefined;
  vi.unstubAllGlobals();
});

async function mountLayer(initial: Partial<FloatingChatLayout>): Promise<Ref<FloatingChatLayout>> {
  const layout = ref<FloatingChatLayout>({ ...FLOATING_CHAT_DEFAULT, ...initial });
  const area = document.createElement('div');
  area.getBoundingClientRect = () => ({ left: 220, top: 98, width: 915, height: 819, right: 1135, bottom: 917, x: 220, y: 98, toJSON: () => ({}) });
  app = createApp({
    setup() {
      useBrowserChatLayer({
        shown: ref(true),
        active: ref(true),
        parked: ref(false),
        layout,
        resolveArea: () => area,
        title: ref(''),
        sessionId: ref(''),
        session: ref(null),
        running: ref(false),
        onPaneAction: vi.fn(),
        onPaneState: vi.fn(),
        onSessionAction: vi.fn(),
        onSessionRename: vi.fn(),
        onCovered,
        onScroll: vi.fn(),
        onPresented: vi.fn(),
      });
      return () => null;
    },
  });
  app.mount(document.createElement('div'));
  await nextTick();
  return layout;
}

function press(x: number, y: number, offsetX = 200, offsetY = 20): void {
  emit({ type: 'drag-start', x: x, y: y, offsetX, offsetY });
}

function release(x: number, y: number, cancelled = false): void {
  emit({ type: 'pointer-end', x: x, y: y, cancelled });
}

describe('browser chat layer pointer handling', () => {
  it('reports when a native browser menu covers the card', async () => {
    onCovered.mockClear();
    await mountLayer({ state: 'open' });
    emit({ type: 'covered', covered: true });
    emit({ type: 'covered', covered: false });
    expect(onCovered.mock.calls).toEqual([[true], [false]]);
  });

  it('toggles collapsed and open when the header is pressed and released without moving', async () => {
    const layout = await mountLayer({ state: 'open' });
    press(436, 134);
    release(436, 134);
    expect(layout.value.state).toBe('collapsed');
    press(436, 134);
    emit({ type: 'pointer-move', x: 438, y: 135 });
    release(438, 135);
    expect(layout.value.state).toBe('open');
  });

  it('closes open host menus when the card is pressed, without folding the card on that press', async () => {
    const layout = await mountLayer({ state: 'open' });
    const outsidePresses = vi.fn();
    document.addEventListener('mousedown', outsidePresses);
    openMenuCount.value = 1;
    try {
      emit({ type: 'press' });
      press(436, 134);
      release(436, 134);
      expect(outsidePresses).toHaveBeenCalledOnce();
      expect(layout.value.state).toBe('open');
      openMenuCount.value = 0;
      emit({ type: 'press' });
      press(436, 134);
      release(436, 134);
      expect(outsidePresses).toHaveBeenCalledOnce();
      expect(layout.value.state).toBe('collapsed');
    } finally {
      openMenuCount.value = 0;
      document.removeEventListener('mousedown', outsidePresses);
    }
  });

  it('does not toggle after a drag or a cancelled pointer', async () => {
    const layout = await mountLayer({ state: 'open', anchor: { vertical: 'top', horizontal: 'left' } });
    press(436, 134);
    release(436, 134, true);
    expect(layout.value.state).toBe('open');
    press(436, 134);
    emit({ type: 'pointer-move', x: 900, y: 134 });
    release(900, 134);
    expect(layout.value).toMatchObject({ state: 'open', anchor: { vertical: 'top', horizontal: 'right' } });
  });

  it('docks a tall open card to the bottom left where the pointer is released', async () => {
    const layout = await mountLayer({ state: 'open', anchor: { vertical: 'top', horizontal: 'left' } });
    press(436, 134);
    for (const y of [300, 600, 880]) emit({ type: 'pointer-move', x: 300, y: y });
    release(300, 880);
    expect(layout.value).toMatchObject({ state: 'open', anchor: { vertical: 'bottom', horizontal: 'left' } });
  });

  it('keeps the view over the browser area and moves only the card inside it while it is dragged', async () => {
    await mountLayer({ state: 'open', anchor: { vertical: 'top', horizontal: 'left' } });
    const set = vi.mocked((window as unknown as { kimiDesktop: { browserChatLayerSet: (u: unknown) => void } }).kimiDesktop.browserChatLayerSet);
    const last = () => set.mock.calls.at(-1)![0] as { bounds: unknown; view: { frame: { left: number; top: number } } };
    const browserArea = { x: 220, y: 98, width: 915, height: 819 };
    expect(last().bounds).toEqual(browserArea);
    expect(last().view.frame).toMatchObject({ left: 16, top: 16 });
    press(436, 134);
    emit({ type: 'pointer-move', x: 600, y: 300 });
    await nextTick();
    expect(last().bounds).toEqual(browserArea);
    expect(last().view.frame).toMatchObject({ left: 180, top: 182 });
    release(600, 300);
    await nextTick();
    expect(set.mock.calls.every(([update]) => JSON.stringify((update as { bounds: unknown }).bounds) === JSON.stringify(browserArea))).toBe(true);
  });

  it('resizes the card inside the view without ever resizing the view', async () => {
    await mountLayer({ state: 'open', anchor: { vertical: 'top', horizontal: 'left' } });
    const set = vi.mocked((window as unknown as { kimiDesktop: { browserChatLayerSet: (u: unknown) => void } }).kimiDesktop.browserChatLayerSet);
    const last = () => set.mock.calls.at(-1)![0] as { bounds: unknown; view: { frame: { width: number } } };
    const before = last().view.frame.width;
    emit({ type: 'resize-start', x: 656, y: 400, handle: { x: 'right' } });
    emit({ type: 'pointer-move', x: 716, y: 400 });
    await nextTick();
    expect(last().view.frame.width).toBe(before + 60);
    release(716, 400);
    await nextTick();
    expect(set.mock.calls.every(([update]) => (update as { bounds: { width: number } }).bounds.width === 915)).toBe(true);
  });

  it('opens a collapsed card when a menu or composer popup opens, leaving the view as it is', async () => {
    for (const event of [{ type: 'menu-open', open: true }, { type: 'pane-state', composerEmpty: true, insertable: true, popupOpen: true }] as const) {
      const layout = await mountLayer({ state: 'collapsed', anchor: { vertical: 'bottom', horizontal: 'left' } });
      const set = vi.mocked((window as unknown as { kimiDesktop: { browserChatLayerSet: (u: unknown) => void } }).kimiDesktop.browserChatLayerSet);
      set.mockClear();
      emit(event);
      await nextTick();
      expect(layout.value.state).toBe('open');
      for (const [update] of set.mock.calls) expect((update as { bounds: { width: number } }).bounds.width).toBe(915);
      app?.unmount();
      app = undefined;
    }
  });

  it('leaves an open card and its view alone when a menu opens', async () => {
    const layout = await mountLayer({ state: 'open', anchor: { vertical: 'bottom', horizontal: 'left' } });
    const set = vi.mocked((window as unknown as { kimiDesktop: { browserChatLayerSet: (u: unknown) => void } }).kimiDesktop.browserChatLayerSet);
    set.mockClear();
    emit({ type: 'menu-open', open: true });
    emit({ type: 'pane-state', composerEmpty: true, insertable: true, popupOpen: true });
    await nextTick();
    expect(layout.value.state).toBe('open');
    expect(set).not.toHaveBeenCalled();
  });

  it('restores the minimized button on a click and moves it on a drag', async () => {
    const layout = await mountLayer({ state: 'collapsed', minimized: true, anchor: { vertical: 'top', horizontal: 'left' } });
    press(256, 134, 20, 20);
    emit({ type: 'pointer-move', x: 1100, y: 890 });
    release(1100, 890);
    expect(layout.value).toMatchObject({ minimized: true, anchor: { vertical: 'bottom', horizontal: 'right' } });
    press(1095, 881, 20, 20);
    release(1095, 881);
    expect(layout.value).toMatchObject({ minimized: false, state: 'collapsed', anchor: { vertical: 'bottom', horizontal: 'right' } });
  });

  it('keeps the open content while the card folds and shows the bar once the fold ends', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb));
    vi.stubGlobal('cancelAnimationFrame', () => undefined);
    await mountLayer({ state: 'open', anchor: { vertical: 'bottom', horizontal: 'right' } });
    const set = vi.mocked((window as unknown as { kimiDesktop: { browserChatLayerSet: (u: unknown) => void } }).kimiDesktop.browserChatLayerSet);
    const last = () => set.mock.calls.at(-1)![0] as { view: { state: string; frame: { height: number } } };
    const openHeight = last().view.frame.height;
    press(900, 400);
    release(900, 400);
    await nextTick();
    expect(last().view).toMatchObject({ state: 'open', frame: { height: openHeight } });
    const start = performance.now();
    frames.shift()!(start + 110);
    await nextTick();
    expect(last().view.state).toBe('open');
    expect(last().view.frame.height).toBeLessThan(openHeight);
    frames.shift()!(start + 1000);
    await nextTick();
    expect(last().view).toMatchObject({ state: 'collapsed', frame: { height: 38 } });
  });
});

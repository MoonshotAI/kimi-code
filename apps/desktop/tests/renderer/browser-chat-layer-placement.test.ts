// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { createApp, nextTick, ref, type App, type Ref } from 'vue';

import type { BrowserChatLayerViewModel } from '../../src/shared/browser-chat-layer';
import { useBrowserChatLayerPlacement, type BrowserChatLayerPlacement } from '../../src/renderer/composables/browserChatLayerPlacement';

let app: App | undefined;

afterEach(() => {
  app?.unmount();
  app = undefined;
});

function setViewport(width: number, height: number): void {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: height });
}

function model(origin: { x: number; y: number }, viewport: { width: number; height: number }, frame: { left: number; top: number }): BrowserChatLayerViewModel {
  return {
    mode: 'card',
    state: 'open',
    title: '',
    sessionId: '',
    session: null,
    running: false,
    handles: [],
    origin,
    viewport,
    size: viewport,
    content: { width: 420, align: 'right' },
    frame: { ...frame, width: 420, height: 560 },
    parked: false,
  };
}

const CARD = model({ x: 699, y: 341 }, { width: 420, height: 560 }, { left: 0, top: 0 });
const OVERLAY = model({ x: 220, y: 98 }, { width: 915, height: 819 }, { left: 479, top: 243 });

function mount(initial: BrowserChatLayerViewModel): { view: Ref<BrowserChatLayerViewModel | null>; placement: Ref<BrowserChatLayerPlacement | null> } {
  const view = ref<BrowserChatLayerViewModel | null>(initial);
  let placement!: Ref<BrowserChatLayerPlacement | null>;
  app = createApp({
    setup() {
      placement = useBrowserChatLayerPlacement(view);
      return () => null;
    },
  });
  app.mount(document.createElement('div'));
  return { view, placement };
}

describe('browser chat layer placement', () => {
  it('keeps the card where it is until the view has actually grown to the overlay size', async () => {
    setViewport(420, 560);
    const { view, placement } = mount(CARD);
    view.value = OVERLAY;
    await nextTick();
    expect(placement.value).toEqual({ origin: CARD.origin, frame: CARD.frame, size: CARD.size });
    setViewport(915, 819);
    window.dispatchEvent(new Event('resize'));
    expect(placement.value).toEqual({ origin: OVERLAY.origin, frame: OVERLAY.frame, size: OVERLAY.size });
  });

  it('keeps the overlay placement until the view has shrunk back to the card', async () => {
    setViewport(915, 819);
    const { view, placement } = mount(OVERLAY);
    view.value = CARD;
    await nextTick();
    expect(placement.value?.frame).toEqual(OVERLAY.frame);
    setViewport(420, 560);
    window.dispatchEvent(new Event('resize'));
    expect(placement.value?.frame).toEqual(CARD.frame);
  });

  it('applies a move that keeps the view size at once', async () => {
    setViewport(420, 560);
    const { view, placement } = mount(CARD);
    view.value = model({ x: 236, y: 114 }, { width: 420, height: 560 }, { left: 0, top: 0 });
    await nextTick();
    expect(placement.value?.origin).toEqual({ x: 236, y: 114 });
  });
});

// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createApp, nextTick, ref, type App } from 'vue';

import type { BrowserChatLayerUpdate } from '../../src/shared/browser-chat-layer';
import { FLOATING_CHAT_DEFAULT, FLOATING_CHAT_MINIMIZE_MS, floatingChatRectOrigin, type FloatingChatLayout } from '../../src/renderer/composables/floatingChatLayout';
import { useBrowserChatLayer } from '../../src/renderer/composables/useBrowserChatLayer';

let app: App | undefined;
let reducedMotion = false;
const set = vi.fn<(update: BrowserChatLayerUpdate) => void>();

beforeEach(() => {
  vi.useFakeTimers();
  set.mockClear();
  reducedMotion = false;
  vi.stubGlobal('ResizeObserver', class { observe(): void {} unobserve(): void {} disconnect(): void {} });
  vi.stubGlobal('matchMedia', () => ({ matches: reducedMotion }));
  Object.assign(window, {
    kimiDesktop: { browserChatLayerSet: set, browserChatLayerCommand: vi.fn(), onBrowserChatLayerEvent: () => () => undefined },
  });
});

afterEach(() => {
  app?.unmount();
  app = undefined;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function mountLayer(initial: Partial<FloatingChatLayout>) {
  const layout = ref<FloatingChatLayout>({ ...FLOATING_CHAT_DEFAULT, ...initial });
  const area = document.createElement('div');
  area.getBoundingClientRect = () => ({ left: 220, top: 98, width: 915, height: 819, right: 1135, bottom: 917, x: 220, y: 98, toJSON: () => ({}) });
  let api!: ReturnType<typeof useBrowserChatLayer>;
  app = createApp({
    setup() {
      api = useBrowserChatLayer({
        shown: ref(true), active: ref(true), parked: ref(false), layout, resolveArea: () => area,
        title: ref(''), sessionId: ref(''), session: ref(null), running: ref(false),
        onPaneAction: vi.fn(), onPaneState: vi.fn(), onSessionAction: vi.fn(), onSessionRename: vi.fn(),
        onCovered: vi.fn(), onScroll: vi.fn(), onPresented: vi.fn(),
      });
      return () => null;
    },
  });
  app.mount(document.createElement('div'));
  await nextTick();
  return { layout, api };
}

const last = () => set.mock.calls.at(-1)![0].view;

it('keeps the card in place while the layer plays the minimize, then shows the button', async () => {
  const { layout, api } = await mountLayer({ state: 'collapsed' });
  const card = { ...last().frame };

  api.minimize();
  await nextTick();
  expect(layout.value.minimized).toBe(true);
  expect(last().mode).toBe('minimizing');
  expect(last().frame).toEqual(card);

  vi.advanceTimersByTime(FLOATING_CHAT_MINIMIZE_MS);
  await nextTick();
  expect(last().mode).toBe('button');
  expect(last().frame.width).toBeLessThan(card.width);
});

it('shows the card at its dock right away when restored, even mid-minimize', async () => {
  const { layout, api } = await mountLayer({ state: 'open' });
  const card = { ...last().frame };

  api.minimize();
  await nextTick();
  api.restore();
  await nextTick();
  expect(layout.value.minimized).toBe(false);
  expect(last().mode).toBe('card');
  expect(last().frame).toEqual(card);

  vi.advanceTimersByTime(FLOATING_CHAT_MINIMIZE_MS);
  await nextTick();
  expect(last().mode).toBe('card');
});

it('switches straight to the button when motion is reduced', async () => {
  reducedMotion = true;
  const { api } = await mountLayer({ state: 'open' });

  api.minimize();
  await nextTick();
  expect(last().mode).toBe('button');
});

it('scales the card toward the corner it is docked in', () => {
  expect(floatingChatRectOrigin({ left: 500, top: 600, width: 300, height: 120 }, 800, 'right')).toBe('bottom right');
  expect(floatingChatRectOrigin({ left: 16, top: 16, width: 300, height: 120 }, 800, 'left')).toBe('top left');
});

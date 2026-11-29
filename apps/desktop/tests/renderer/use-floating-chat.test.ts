// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, nextTick, ref, type App } from 'vue';

import { FLOATING_CHAT_STORAGE_KEY, useFloatingChat } from '../../src/renderer/composables/useFloatingChat';

type Box = { left: number; top: number; width: number; height: number };

function fakeRect(el: HTMLElement, box: () => Box): void {
  el.getBoundingClientRect = () => {
    const { left, top, width, height } = box();
    return { left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) } as DOMRect;
  };
}

let app: App | undefined;

beforeEach(() => {
  const storage = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => { storage.set(key, value); },
    removeItem: (key: string) => { storage.delete(key); },
  });
  vi.stubGlobal('ResizeObserver', class { observe(): void {} disconnect(): void {} });
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 900 });
});

afterEach(() => {
  app?.unmount();
  app = undefined;
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

function mount(layout: unknown) {
  localStorage.setItem(FLOATING_CHAT_STORAGE_KEY, JSON.stringify(layout));
  const area = document.createElement('div');
  const pane = document.createElement('div');
  const header = document.createElement('div');
  header.className = 'ui-panel-header';
  pane.append(header);
  area.append(pane);
  document.body.append(area);
  fakeRect(area, () => ({ left: 100, top: 50, width: 800, height: 800 }));
  fakeRect(header, () => ({ left: 100, top: 50, width: 800, height: 48 }));
  const areaEl = ref<HTMLElement | null>(area);
  const cardEl = ref<HTMLElement | null>(null);
  let chat: ReturnType<typeof useFloatingChat> | undefined;
  app = createApp(defineComponent({
    setup() {
      chat = useFloatingChat(ref(true), areaEl, cardEl);
      return () => h('div', { ref: cardEl, class: 'card', style: chat!.style.value });
    },
  }));
  app.mount(document.createElement('div'));
  const card = () => cardEl.value!;
  return { card };
}

describe('floating chat over a panel', () => {
  it('keeps a top card below the panel toolbar instead of covering it', async () => {
    const { card } = mount({ state: 'open', anchor: { vertical: 'top', horizontal: 'left' }, size: { width: 400, height: 300 } });
    await nextTick();
    await nextTick();
    expect(card().style.top).toBe(`${50 + 48 + 16}px`);
  });

});

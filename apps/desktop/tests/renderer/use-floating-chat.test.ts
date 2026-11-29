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

function cardBox(card: HTMLElement): Box {
  const px = (value: string) => Number.parseFloat(value);
  const height = px(card.style.height) || 200;
  const top = card.style.top === '' ? window.innerHeight - px(card.style.bottom) - height : px(card.style.top);
  return { left: px(card.style.left), top, width: px(card.style.width), height };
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
  return { chat: chat!, card };
}

function pointer(handle: HTMLElement, x: number, y: number): PointerEvent {
  return { button: 0, pointerId: 1, clientX: x, clientY: y, type: 'pointerup', currentTarget: handle, preventDefault() {} } as unknown as PointerEvent;
}

describe('floating chat over a panel', () => {
  it('keeps a top card below the panel toolbar instead of covering it', async () => {
    const { card } = mount({ state: 'open', anchor: { vertical: 'top', horizontal: 'left' }, size: { width: 400, height: 300 } });
    await nextTick();
    await nextTick();
    expect(card().style.top).toBe(`${50 + 48 + 16}px`);
  });

  it('stays where it was dropped instead of snapping back to the anchor', async () => {
    const { chat, card } = mount({ state: 'open', anchor: { vertical: 'top', horizontal: 'left' }, size: { width: 400, height: 300 } });
    await nextTick();
    await nextTick();
    fakeRect(card(), () => cardBox(card()));
    const handle = document.createElement('div');
    handle.setPointerCapture = () => {};
    const start = cardBox(card());
    chat.startDrag(pointer(handle, start.left + 50, start.top + 10));
    chat.onPointerMove(pointer(handle, start.left + 50 + 150, start.top + 10 + 120));
    await nextTick();
    chat.onPointerUp(pointer(handle, start.left + 50 + 150, start.top + 10 + 120));
    await nextTick();
    await nextTick();
    expect(cardBox(card())).toMatchObject({ left: start.left + 150, top: start.top + 120 });
  });
});

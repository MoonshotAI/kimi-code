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


  it('snaps a tall card to the bottom spot when it is dragged down, though the pointer stays in the upper half', async () => {
    const { chat, card } = mount({ state: 'open', anchor: { vertical: 'top', horizontal: 'left' }, size: { width: 400, height: 660 } });
    await nextTick();
    await nextTick();
    const top = 50 + 48 + 16;
    expect(card().style.top).toBe(`${top}px`);
    card().getBoundingClientRect = () => ({ left: 116, top, width: 400, height: 660, right: 516, bottom: top + 660, x: 116, y: top, toJSON: () => ({}) }) as DOMRect;
    const handle = document.createElement('div');
    handle.setPointerCapture = () => {};
    chat.startDrag(pointer(handle, 300, top + 10));
    chat.onPointerMove(pointer(handle, 300, top + 70));
    await nextTick();
    chat.onPointerUp(pointer(handle, 300, top + 70));
    await nextTick();
    await nextTick();
    expect(top + 70).toBeLessThan(50 + 48 + 752 / 2);
    expect(card().style.top).toBe('');
    expect(card().style.bottom).toBe(`${900 - (50 + 800) + 16}px`);
    expect(card().style.left).toBe('116px');
  });

  it('keeps the open content while the card folds and shows the bar once the fold ends', async () => {
    const { chat, card } = mount({ state: 'open', anchor: { vertical: 'bottom', horizontal: 'right' }, size: { width: 400, height: 500 } });
    await nextTick();
    await nextTick();
    const fold = new EventTarget();
    card().animate = vi.fn(() => fold as Animation);
    let height = 500;
    card().getBoundingClientRect = () => ({ left: 484, top: 334, width: 400, height, right: 884, bottom: 834, x: 484, y: 334, toJSON: () => ({}) }) as DOMRect;
    chat.setState('collapsed');
    height = 44;
    await nextTick();
    await nextTick();
    expect(card().animate).toHaveBeenCalledWith([{ height: '500px' }, { height: '44px' }], expect.anything());
    expect(chat.layout.value.state).toBe('collapsed');
    expect(chat.paneState.value).toBe('open');
    expect(card().style.height).toBe('500px');
    fold.dispatchEvent(new Event('finish'));
    expect(chat.paneState.value).toBe('collapsed');
    await nextTick();
    expect(card().style.height).toBe('');
  });
});

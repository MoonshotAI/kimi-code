// @vitest-environment jsdom
import { createApp, createElementBlock, defineComponent, h, nextTick, normalizeStyle, openBlock, ref, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useTranscriptScrollBinding } from '../../src/renderer/composables/useTranscriptScroll';

const VIEWPORT = 300;
const CONTENT = 1000;
const PATCH_TEXT_AND_STYLE = 1 | 4;

let app: App | null = null;
let notify: ResizeObserverCallback;
let frames: FrameRequestCallback[] = [];
let scrollTop = 0;
const label = ref('');

class FakeResizeObserver {
  constructor(callback: ResizeObserverCallback) {
    notify = callback;
  }
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

function wrap(): HTMLElement {
  return document.querySelector<HTMLElement>('.content-wrap')!;
}

function maxTop(): number {
  return CONTENT + (parseFloat(wrap()?.style.paddingBottom ?? '') || 0) - VIEWPORT;
}

function measureScroller(el: HTMLElement): void {
  Object.defineProperties(el, {
    clientHeight: { get: () => VIEWPORT },
    scrollHeight: { get: () => maxTop() + VIEWPORT },
    scrollTop: {
      get: () => (scrollTop = Math.min(scrollTop, maxTop())),
      set: (value: number) => {
        scrollTop = Math.max(0, Math.min(value, maxTop()));
      },
    },
  });
}

function resizeDock(height: number): void {
  const target = document.querySelector('.dock')!;
  notify(
    [{ target, borderBoxSize: [{ blockSize: height, inlineSize: 600 }], contentRect: { width: 600, height } } as unknown as ResizeObserverEntry],
    {} as ResizeObserver,
  );
}

async function nextFrame(): Promise<void> {
  const pending = frames;
  frames = [];
  for (const callback of pending) callback(performance.now());
  await nextTick();
}

const Pane = defineComponent({
  setup() {
    const binding = useTranscriptScrollBinding({
      sessionId: () => 's1',
      mobile: () => false,
      turns: ref([]),
      hasMoreMessages: ref(false),
      loadingMore: ref(false),
      conversationTocItems: ref([]),
      loadOlderMessages: async () => {},
      keyScrollBlocked: () => false,
    });
    const bindPane = (el: unknown) => {
      if (el instanceof HTMLElement && !Object.hasOwn(el, 'scrollTop')) measureScroller(el);
      binding.bindChatPane(el as HTMLElement | null);
    };
    return () =>
      h('section', [
        h('div', { class: 'pane', ref: bindPane, onScroll: binding.onPanesScroll }, [
          (openBlock(),
          createElementBlock(
            'div',
            { class: 'content-wrap', style: normalizeStyle(binding.contentWrapStyle.value) },
            label.value,
            PATCH_TEXT_AND_STYLE,
          )),
        ]),
        h('div', { class: 'dock', ref: (el) => binding.bindDock(el as HTMLElement | null) }),
      ]);
  },
});

beforeEach(async () => {
  vi.stubGlobal('ResizeObserver', FakeResizeObserver);
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback));
  vi.stubGlobal('cancelAnimationFrame', () => {});
  frames = [];
  scrollTop = 0;
  label.value = 'Working';
  const host = document.createElement('div');
  document.body.append(host);
  app = createApp(Pane);
  app.mount(host);
  await nextTick();
  resizeDock(100);
  await nextTick();
  await nextFrame();
});

afterEach(() => {
  app?.unmount();
  app = null;
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

describe('a dock that grows while the conversation follows its end', () => {
  it('stays at the end when the pane renders again before the next frame', async () => {
    expect(scrollTop).toBe(maxTop());
    const before = maxTop();

    resizeDock(284);
    label.value = 'Running a command';
    await nextTick();
    document.querySelector('.pane')!.dispatchEvent(new Event('scroll'));
    await nextFrame();

    expect(maxTop()).toBe(before + 184);
    expect(scrollTop).toBe(maxTop());
  });
});

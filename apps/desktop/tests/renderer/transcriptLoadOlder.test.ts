// @vitest-environment jsdom
import { createApp, defineComponent, h, nextTick, ref, type App, type Ref } from 'vue';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TranscriptScroll } from '../../src/renderer/client/composables';

const fakeScrollState = {
  scroller: null as HTMLElement | null,
  scrollerRef: null as Ref<HTMLElement | null> | null,
  onScroll: vi.fn(),
};

vi.mock('../../src/renderer/client/composables', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useTranscriptScroll: () => ({
    scroller: fakeScrollState.scrollerRef,
    dock: ref(null),
    following: ref(false),
    showJump: ref(false),
    activeRowKey: ref(null),
    scrolling: ref(false),
    dockHeight: ref(0),
    scrollbarWidth: ref(0),
    bindScroller: (el: HTMLElement | null) => {
      fakeScrollState.scroller = el;
      if (fakeScrollState.scrollerRef) fakeScrollState.scrollerRef.value = el;
    },
    bindDock: () => {},
    onScroll: fakeScrollState.onScroll,
    onInput: () => {},
    follow: () => {},
    navigateToTurn: async () => {},
    revealRange: () => {},
    host: {},
  }) as unknown as TranscriptScroll,
}));

import { useTranscriptScrollBinding } from '../../src/renderer/composables/useTranscriptScroll';

let app: App | null = null;

afterEach(() => {
  app?.unmount();
  app = null;
  fakeScrollState.scroller = null;
  fakeScrollState.scrollerRef = null;
  fakeScrollState.onScroll.mockReset();
});

interface MountOpts {
  mobile: boolean;
  height: number;
  top: number;
  loadingMore?: Ref<boolean>;
  sessionIdRef?: Ref<string>;
  onLoad: (sid: string) => Promise<unknown>;
}

function mountBinding(opts: MountOpts) {
  let handle!: ReturnType<typeof useTranscriptScrollBinding>;
  const host = document.createElement('div');
  document.body.append(host);
  const scrollerEl = document.createElement('div');
  let height = opts.height;
  Object.defineProperty(scrollerEl, 'scrollHeight', {
    get: () => height,
    configurable: true,
  });
  scrollerEl.scrollTop = opts.top;
  fakeScrollState.scrollerRef = ref<HTMLElement | null>(scrollerEl);
  fakeScrollState.scroller = scrollerEl;

  app = createApp(
    defineComponent({
      setup() {
        const viewMode = ref(opts.mobile);
        handle = useTranscriptScrollBinding({
          sessionId: () => opts.sessionIdRef?.value ?? 's1',
          mobile: () => viewMode.value,
          dockOverlaysContent: () => true,
          jumpShowDistance: (height) => height / 2,
          turns: ref([]),
          hasMoreMessages: ref(true),
          loadingMore: opts.loadingMore ?? ref(false),
          conversationTocItems: ref([]),
          loadOlderMessages: opts.onLoad,
          keyScrollBlocked: () => false,
        });
        return () => h('div');
      },
    }),
  );
  app.mount(host);

  return {
    binding: handle,
    el: scrollerEl,
    setHeight: (next: number) => {
      height = next;
    },
    host,
  };
}

describe('handleLoadOlderMessages', () => {
  it('compensates mobile scrollTop by added older height and syncs the scroll controller', async () => {
    const ctx = mountBinding({
      mobile: true,
      height: 1100,
      top: 17,
      onLoad: async () => {
        ctx.setHeight(13000);
      },
    });

    await ctx.binding.handleLoadOlderMessages();

    expect(ctx.el.scrollTop).toBe(17 + (13000 - 1100));
    expect(fakeScrollState.onScroll).toHaveBeenCalledTimes(1);
  });

  it('keeps the desktop scroll handler behavior without height compensation', async () => {
    const ctx = mountBinding({
      mobile: false,
      height: 900,
      top: 12,
      onLoad: async () => {
        ctx.setHeight(6200);
      },
    });

    await ctx.binding.handleLoadOlderMessages();

    expect(ctx.el.scrollTop).toBe(12);
    expect(fakeScrollState.onScroll).toHaveBeenCalledTimes(0);
  });

  it('merges overlapping calls into one in-flight load for both manual and scroll events', async () => {
    let resolveLoad!: () => void;
    const pendingLoad = new Promise<void>((resolve) => {
      resolveLoad = resolve;
    });
    const onLoad = vi.fn(async () => {
      await pendingLoad;
      ctx.setHeight(5000);
    });
    const ctx = mountBinding({ mobile: true, height: 800, top: 10, onLoad });

    const first = ctx.binding.handleLoadOlderMessages();
    const second = ctx.binding.handleLoadOlderMessages();
    await nextTick();
    resolveLoad();
    await Promise.all([first, second]);

    expect(onLoad).toHaveBeenCalledTimes(1);
    expect(ctx.el.scrollTop).toBe(10 + (5000 - 800));
  });

  it('keeps the current session scroll position when a session switch happens before older messages load', async () => {
    const sessionIdRef = ref('s1');
    let resolveLoad!: () => void;
    const pendingLoad = new Promise<void>((resolve) => {
      resolveLoad = resolve;
    });
    const onLoad = vi.fn(async () => {
      await pendingLoad;
      ctx.setHeight(5000);
    });
    const ctx = mountBinding({ mobile: true, height: 1000, top: 20, sessionIdRef, onLoad });

    const pending = ctx.binding.handleLoadOlderMessages();
    sessionIdRef.value = 's2';
    ctx.el.scrollTop = 600;
    resolveLoad();
    await pending;

    expect(ctx.el.scrollTop).toBe(600);
    expect(fakeScrollState.onScroll).toHaveBeenCalledTimes(0);
  });
});

// @vitest-environment jsdom
import { createApp, h, nextTick, ref, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const clipboard = vi.hoisted(() => ({ copy: vi.fn<(text: string) => Promise<boolean>>() }));

vi.mock('../../../src/renderer/core/lib', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  copyTextToClipboard: (text: string) => clipboard.copy(text),
}));

vi.mock('../../../src/renderer/markdown', async () => {
  const vue = await import('vue');
  return {
    Markdown: vue.defineComponent({
      name: 'Markdown',
      props: ['text'],
      setup: (props) => () => vue.h('div', { class: 'msg' }, String(props.text ?? '')),
    }),
    createHistoryImageCache: () => ({}),
    HistoryImageCacheKey: Symbol('historyImageCache'),
  };
});

vi.mock('../../../src/renderer/editor/transcript', async () => {
  const vue = await import('vue');
  return {
    ComposerText: vue.defineComponent({
      name: 'ComposerText',
      props: ['text'],
      setup: (props) => () => vue.h('span', { class: 'u-text' }, String(props.text ?? '')),
    }),
    copyComposerSnapshot: vi.fn(),
    copyTextWithFlavor: vi.fn(),
  };
});

vi.mock('../../../src/renderer/client/client', async () => {
  const vue = await import('vue');
  return {
    useKimiWebClient: () => ({
      experimentalFlags: vue.ref({}),
      activeSessionId: vue.ref(null),
      resolveImageUrl: (src: string) => src,
      skills: vue.ref([{ name: 'review', path: '/work/A/review/SKILL.md' }]),
      notify: vi.fn(),
      unqueue: vi.fn(),
    }),
    getClientApi: () => ({}),
  };
});

import { createKimiI18n } from '../../../src/renderer/i18n';
import type { ChatTurn, ToolCall, TurnBlock } from '../../../src/renderer/core/client/types';
import { useTranscriptScroll, useTurnFolding, type TranscriptScroll } from '../../../src/renderer/client/composables';
import ChatPane from '../../../src/renderer/features/chat/ChatPane.vue';

const turns = [
  { id: 'u1', role: 'user', no: 1, text: 'Question' },
  {
    id: 'a1', role: 'assistant', no: 1, daemonTurnId: 1, daemonTurnState: 'completed',
    thinking: 'Reasoning', text: 'Final answer',
    tools: [{ id: 'tool-1', name: 'write', arg: '{"path":"a.ts"}', status: 'ok', output: ['done'] }],
  },
] as unknown as ChatTurn[];

let app: App | null = null;
let host: HTMLDivElement;
let scroll: TranscriptScroll;

function mount(windowed: boolean): void {
  app = createApp({
    setup() {
      if (windowed) scroll = useTranscriptScroll({ sessionId: () => 's1' });
      return () => h('div', { ref: (el: unknown) => windowed && scroll.bindScroller(el as HTMLElement | null) }, [
        h('div', [h(ChatPane, { turns, sessionId: 's1', windowHistory: true, historyState: new Map() })]),
      ]);
    },
  });
  app.use(createKimiI18n({ locale: 'en' }));
  app.mount(host);
}

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  });
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  useTurnFolding().setTurnFolding(true);
  host = document.createElement('div');
  document.body.append(host);
});

afterEach(() => {
  app?.unmount();
  app = null;
  host.remove();
});

describe('ChatPane with the transcript list', () => {
  it('shows reply actions only after the streamed reply finishes', async () => {
    const active = ref(true);
    const reply = ref<ChatTurn>({
      id: 'streamed-reply', role: 'assistant', no: 1, daemonTurnId: 1,
      daemonTurnState: 'running', text: 'A completed',
    });
    app = createApp({
      render: () => h(ChatPane, {
        turns: [turns[0]!, reply.value], sessionId: 's1', turnActive: active.value,
      }, {
        'assistant-reply-actions': ({ turn }: { turn: ChatTurn | undefined }) => turn?.id === 'streamed-reply'
          ? [h('button', { 'aria-label': 'Good response' }), h('button', { 'aria-label': 'Poor response' })]
          : null,
      }),
    });
    app.use(createKimiI18n({ locale: 'en' }));
    app.mount(host);
    await nextTick();
    expect(host.textContent).toContain('A completed');
    expect(host.querySelector('button[aria-label="Good response"]')).toBeNull();
    expect(host.querySelector('button[aria-label="Poor response"]')).toBeNull();

    reply.value = { ...reply.value, text: 'A completed answer.', daemonTurnState: 'completed' };
    active.value = false;
    await nextTick();
    expect(host.textContent).toContain('A completed answer.');
    expect(host.querySelector('button[aria-label="Good response"]')).not.toBeNull();
    expect(host.querySelector('button[aria-label="Poor response"]')).not.toBeNull();
  });

  it('keeps a finished reply folded when the next turn starts before its prompt arrives', async () => {
    const active = ref(false);
    app = createApp({
      render: () => h(ChatPane, { turns, sessionId: 's1', turnActive: active.value, working: active.value }),
    });
    app.use(createKimiI18n({ locale: 'en' }));
    app.mount(host);
    await nextTick();

    active.value = true;
    await nextTick();

    expect(host.querySelector('.turn-fold')!.className).toBe('turn-fold');
    expect(host.querySelector('.tf-head')!.getAttribute('aria-expanded')).toBe('false');
  });

  it('streams the fold of a reply whose turn is still running', async () => {
    const running = [turns[0]!, { ...turns[1]!, daemonTurnState: 'running' }] as ChatTurn[];
    app = createApp({
      render: () => h(ChatPane, { turns: running, sessionId: 's1', turnActive: true, working: true }),
    });
    app.use(createKimiI18n({ locale: 'en' }));
    app.mount(host);
    await nextTick();

    expect(host.querySelector('.turn-fold')!.classList).toContain('streaming');
  });

  it('renders one virtual list with static block lists and row and block keys', async () => {
    mount(true);
    await nextTick();
    await nextTick();
    expect(host.querySelectorAll('.transcript-list')).toHaveLength(1);
    const nested = [...host.querySelectorAll<HTMLElement>('.block-list')];
    expect(nested.length).toBeGreaterThan(0);
    for (const list of nested) {
      expect(list.getAttribute('role')).toBe('list');
      expect(list.querySelector('.history-space, .history-navigation')).toBeNull();
    }
    const rows = [...host.querySelectorAll<HTMLElement>('[data-row-key]')].map(el => el.dataset.rowKey);
    expect(rows).toEqual(['u1', 'a1']);
    const assistant = host.querySelector('[data-row-key="a1"]')!;
    expect(assistant.querySelector('[data-turn-id="a1"]')).not.toBeNull();
    const blocks = [...assistant.querySelectorAll<HTMLElement>('[data-block-key]')].map(el => el.dataset.blockKey);
    expect(blocks).toContain('fold');
    expect(blocks).toContain('footer');
    expect(blocks.some(key => key?.startsWith('text-'))).toBe(true);
  });

  it('holds the clicked fold header through the scroll controller', async () => {
    mount(true);
    await nextTick();
    await nextTick();
    const hold = vi.spyOn(scroll.host.controller.value!, 'hold');
    host.querySelector<HTMLElement>('.tf-head')!.click();
    await nextTick();
    expect(hold).toHaveBeenCalledTimes(1);
  });

  it('waits for web fonts before the scroll controller first measures', async () => {
    let fontsReady!: () => void;
    const ready = new Promise<void>((resolve) => { fontsReady = resolve; });
    const fonts = { status: 'loading', ready };
    Object.defineProperty(document, 'fonts', { configurable: true, value: fonts });
    try {
      mount(true);
      await nextTick();
      expect(scroll.host.controller.value).toBeNull();
      fonts.status = 'loaded';
      fontsReady();
      await ready;
      await nextTick();
      expect(scroll.host.controller.value).not.toBeNull();
    } finally {
      delete (document as { fonts?: unknown }).fonts;
    }
  });

  it.each([true, false])('keeps row spacing independent of older-message loading (windowed: %s)', async (windowed) => {
    const loading = ref({ hasMoreMessages: true, loadingMore: true });
    app = createApp({
      setup() {
        if (windowed) scroll = useTranscriptScroll({ sessionId: () => 's1' });
        return () => h('div', { ref: (el: unknown) => windowed && scroll.bindScroller(el as HTMLElement | null) }, [
          h('div', [h(ChatPane, { turns, sessionId: 's1', windowHistory: windowed, historyState: new Map(), ...loading.value })]),
        ]);
      },
    });
    app.use(createKimiI18n({ locale: 'en' }));
    app.mount(host);
    await nextTick();
    await nextTick();
    const rowMarkup = () => [...host.querySelectorAll<HTMLElement>('[data-row-key]')]
      .map(el => [el.getAttribute('style'), ...[...el.firstElementChild!.attributes].map(attr => `${attr.name}=${attr.value}`)]);
    const before = rowMarkup();
    expect(before).toHaveLength(2);
    loading.value = { hasMoreMessages: false, loadingMore: false };
    await nextTick();
    await nextTick();
    expect(host.querySelector('.top-sentinel')).toBeNull();
    expect(rowMarkup()).toEqual(before);
  });

  it('continues the compaction elapsed timer from the session start time when ChatPane remounts on session switch', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
      const startedAt = Date.now();
      const sessionId = ref('a');
      const compaction = ref<{ status: 'running'; startedAt?: number } | null>({ status: 'running', startedAt });
      app = createApp({
        render: () => h(ChatPane, {
          key: sessionId.value,
          turns,
          sessionId: sessionId.value,
          compaction: compaction.value,
        }),
      });
      app.use(createKimiI18n({ locale: 'en' }));
      app.mount(host);

      await vi.advanceTimersByTimeAsync(5_000);
      await nextTick();
      expect(host.querySelector('.activity-notice')?.textContent).toBe('5s');

      sessionId.value = 'b';
      compaction.value = null;
      await nextTick();
      expect(host.querySelector('.activity-notice')).toBeNull();

      await vi.advanceTimersByTimeAsync(4_000);
      sessionId.value = 'a';
      compaction.value = { status: 'running', startedAt };
      await nextTick();
      expect(host.querySelector('.activity-notice')?.textContent).toBe('9s');

      await vi.advanceTimersByTimeAsync(1_000);
      await nextTick();
      expect(host.querySelector('.activity-notice')?.textContent).toBe('10s');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('ActivityRun entrance animation', () => {
  const quietTool = (id: string, status: ToolCall['status'] = 'ok'): TurnBlock => ({
    kind: 'tool',
    tool: { id, name: 'read', arg: '{"path":"src/a.ts"}', status },
  });
  const textBlock = (text: string): TurnBlock => ({ kind: 'text', text });
  const userTurn = (id: string): ChatTurn => ({ id, role: 'user', no: 1, text: 'Question' });
  const assistantTurn = (id: string, blocks: TurnBlock[]): ChatTurn => ({ id, role: 'assistant', no: 1, text: '', blocks });

  function mountHarness(initial: { turns: ChatTurn[]; turnActive?: boolean; sessionLoading?: boolean }) {
    const historyState = new Map<string, unknown>();
    const state = ref({
      turns: initial.turns,
      turnActive: initial.turnActive ?? false,
      sessionLoading: initial.sessionLoading ?? false,
      sessionId: 's1',
      paneKey: 0,
    });
    app = createApp({
      setup() {
        scroll = useTranscriptScroll({ sessionId: () => state.value.sessionId });
        return () => h('div', { ref: (el: unknown) => scroll.bindScroller(el as HTMLElement | null) }, [
          h(ChatPane, {
            key: state.value.paneKey,
            turns: state.value.turns,
            sessionId: state.value.sessionId,
            turnActive: state.value.turnActive,
            sessionLoading: state.value.sessionLoading,
            windowHistory: true,
            historyState,
          }),
        ]);
      },
    });
    app.use(createKimiI18n({ locale: 'en' }));
    app.mount(host);
    return state;
  }

  const flush = async () => {
    await nextTick();
    await nextTick();
  };
  const visibleRun = (key: string, turnId?: string) => host.querySelector<HTMLElement>(
    `${turnId ? `[data-row-key="${turnId}"] ` : ''}.block-list > .history-row > .activity-run[data-block-key="${key}"]`,
  );
  const enteringRuns = () => [...host.querySelectorAll<HTMLElement>('.activity-run.entering')];

  it.each([false, true])('does not animate snapshot runs when opening a running session (async baseline: %s)', async (asyncBaseline) => {
    const snapshot = [userTurn('u1'), assistantTurn('a1', [textBlock('Checking'), quietTool('t1'), quietTool('t2', 'running')])];
    const state = mountHarness(asyncBaseline
      ? { turns: [], turnActive: true, sessionLoading: true }
      : { turns: snapshot, turnActive: true });
    if (asyncBaseline) {
      await flush();
      state.value = { ...state.value, turns: snapshot, sessionLoading: false };
    }
    await flush();
    expect(visibleRun('activity-run-1')).not.toBeNull();
    expect(enteringRuns()).toEqual([]);
  });

  it('animates a newly streamed run once and does not replay when folding into TurnFold', async () => {
    const state = mountHarness({
      turns: [userTurn('u1'), assistantTurn('a1', [textBlock('Checking'), quietTool('t1'), quietTool('t2')])],
      turnActive: true,
    });
    await flush();
    expect(visibleRun('activity-run-1')?.classList.contains('entering')).toBe(false);

    state.value = {
      ...state.value,
      turns: [userTurn('u1'), assistantTurn('a1', [textBlock('Checking'), quietTool('t1'), quietTool('t2'), textBlock('Next step'), quietTool('t3'), quietTool('t4', 'running')])],
    };
    await flush();
    expect(visibleRun('activity-run-4')?.classList.contains('entering')).toBe(true);
    expect(host.querySelector('.turn-fold .activity-run')?.classList.contains('entering')).toBe(false);

    state.value = {
      ...state.value,
      turnActive: false,
      turns: [userTurn('u1'), assistantTurn('a1', [textBlock('Checking'), quietTool('t1'), quietTool('t2'), textBlock('Next step'), quietTool('t3'), quietTool('t4'), textBlock('Done')])],
    };
    await flush();
    host.querySelector<HTMLElement>('.tf-head')!.click();
    await flush();
    const foldedRuns = [...host.querySelectorAll<HTMLElement>('.turn-fold .activity-run')];
    expect(foldedRuns).toHaveLength(2);
    expect(foldedRuns.every((el) => !el.classList.contains('entering'))).toBe(true);
    expect(enteringRuns()).toEqual([]);
  });

  it('animates new runs streamed while an optimistic steer user turn is still pending echo', async () => {
    const state = mountHarness({
      turns: [
        userTurn('u1'),
        assistantTurn('a1', [textBlock('Checking'), quietTool('t1'), quietTool('t2')]),
        userTurn('u2-steer'),
      ],
      turnActive: true,
    });
    await flush();
    expect(visibleRun('activity-run-1', 'a1')?.classList.contains('entering')).toBe(false);
    expect(enteringRuns()).toEqual([]);

    state.value = {
      ...state.value,
      turns: [
        userTurn('u1'),
        assistantTurn('a1', [
          textBlock('Checking'),
          quietTool('t1'),
          quietTool('t2'),
          textBlock('Continuing'),
          quietTool('t3'),
          quietTool('t4', 'running'),
        ]),
        userTurn('u2-steer'),
      ],
    };
    await flush();
    expect(visibleRun('activity-run-4', 'a1')?.classList.contains('entering')).toBe(true);
    expect(enteringRuns().map((el) => el.dataset.blockKey)).toEqual(['activity-run-4']);

    host.querySelector<HTMLElement>('[data-row-key="a1"] .tf-head')!.click();
    await flush();
    expect(host.querySelectorAll('[data-row-key="a1"] .turn-fold .activity-run')).toHaveLength(1);
    expect(host.querySelector('[data-row-key="a1"] .turn-fold .activity-run')?.classList.contains('entering')).toBe(false);
    expect(enteringRuns().map((el) => el.dataset.blockKey)).toEqual(['activity-run-4']);

    state.value = {
      ...state.value,
      turns: [
        userTurn('u1'),
        assistantTurn('a1', [
          textBlock('Checking'),
          quietTool('t1'),
          quietTool('t2'),
          textBlock('Continuing'),
          quietTool('t3'),
          quietTool('t4'),
          textBlock('More'),
          quietTool('t5'),
          quietTool('t6', 'running'),
        ]),
        userTurn('u2-steer'),
      ],
    };
    await flush();
    const olderRuns = [...host.querySelectorAll<HTMLElement>('[data-row-key="a1"] .turn-fold .activity-run')];
    expect(olderRuns).toHaveLength(2);
    expect(olderRuns.every((el) => !el.classList.contains('entering'))).toBe(true);
    expect(visibleRun('activity-run-7', 'a1')?.classList.contains('entering')).toBe(true);
    expect(enteringRuns().map((el) => el.dataset.blockKey)).toEqual(['activity-run-7']);
  });

  it('animates a new prompt run in an open session but not after switching back to it', async () => {
    const state = mountHarness({
      turns: [userTurn('u1'), assistantTurn('a1', [textBlock('First'), quietTool('t1'), quietTool('t2')])],
    });
    await flush();

    state.value = {
      ...state.value,
      turnActive: true,
      turns: [
        userTurn('u1'),
        assistantTurn('a1', [textBlock('First'), quietTool('t1'), quietTool('t2')]),
        userTurn('u2'),
        assistantTurn('a2', [textBlock('Second'), quietTool('t3'), quietTool('t4', 'running')]),
      ],
    };
    await flush();
    const streamed = visibleRun('activity-run-1', 'a2');
    expect(streamed?.classList.contains('entering')).toBe(true);

    state.value = { ...state.value, paneKey: state.value.paneKey + 1 };
    await flush();
    expect(enteringRuns()).toEqual([]);

    state.value = {
      ...state.value,
      turns: [
        userTurn('u1'),
        assistantTurn('a1', [textBlock('First'), quietTool('t1'), quietTool('t2')]),
        userTurn('u2'),
        assistantTurn('a2', [textBlock('Second'), quietTool('t3'), quietTool('t4'), textBlock('More'), quietTool('t5'), quietTool('t6', 'running')]),
      ],
    };
    await flush();
    expect(enteringRuns().map((el) => el.dataset.blockKey)).toEqual(['activity-run-4']);
  });

  it('does not animate older runs prepended by history pagination or loaded after a session switch', async () => {
    const state = mountHarness({
      turns: [userTurn('u2'), assistantTurn('a2', [textBlock('Recent'), quietTool('t3'), quietTool('t4', 'running')])],
      turnActive: true,
    });
    await flush();

    state.value = {
      ...state.value,
      turns: [
        userTurn('u1'),
        assistantTurn('a1', [textBlock('Older'), quietTool('t1'), quietTool('t2')]),
        ...state.value.turns,
      ],
    };
    await flush();
    expect(host.querySelectorAll('.activity-run')).toHaveLength(2);
    expect(enteringRuns()).toEqual([]);

    state.value = { ...state.value, sessionId: 's2', sessionLoading: true, turns: [] };
    await flush();
    state.value = {
      ...state.value,
      sessionLoading: false,
      turns: [userTurn('u3'), assistantTurn('a3', [textBlock('Other session'), quietTool('t5'), quietTool('t6', 'running')])],
    };
    await flush();
    expect(host.querySelectorAll('.activity-run')).toHaveLength(1);
    expect(enteringRuns()).toEqual([]);
  });
});

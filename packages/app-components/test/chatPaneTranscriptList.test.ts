// @vitest-environment jsdom
import { createApp, h, nextTick, ref, unref, type App, type Ref } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const clipboard = vi.hoisted(() => ({ copy: vi.fn<(text: string) => Promise<boolean>>() }));

vi.mock('@moonshot-ai/app-core/lib', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  copyTextToClipboard: (text: string) => clipboard.copy(text),
}));

vi.mock('@moonshot-ai/app-markdown', async () => {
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

vi.mock('@moonshot-ai/app-composer/transcript', async () => {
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

vi.mock('@moonshot-ai/app-client/client', async () => {
  const vue = await import('vue');
  return {
    useKimiWebClient: () => ({
      experimentalFlags: vue.ref({}),
      activeSessionId: vue.ref(null),
      resolveImageUrl: (src: string) => src,
      skills: vue.ref([{ name: 'review', path: '/work/A/review/SKILL.md' }]),
      notify: vi.fn(),
      detachTask: vi.fn(),
      unqueue: vi.fn(),
    }),
    getClientApi: () => ({}),
  };
});

import { createKimiI18n } from '@moonshot-ai/app-i18n';
import type { ChatTurn } from '@moonshot-ai/app-core/client/types';
import { useTranscriptScroll, useTurnFolding, type TranscriptScroll } from '@moonshot-ai/app-client/composables';
import ChatPane from '../src/chat/ChatPane.vue';

const turns = [
  { id: 'u1', role: 'user', no: 1, text: 'Question' },
  {
    id: 'a1', role: 'assistant', no: 1, daemonTurnId: 1, daemonTurnState: 'completed',
    thinking: 'Reasoning', text: 'Final answer',
    tools: [{ id: 'tool-1', name: 'write', arg: '{"path":"a.ts"}', status: 'ok', output: ['done'] }],
  },
] as unknown as ChatTurn[];

const pane = ref<InstanceType<typeof ChatPane> | null>(null);
let app: App | null = null;
let host: HTMLDivElement;
let scroll: TranscriptScroll;

function mount(windowed: boolean, options: { turns?: ChatTurn[] | Ref<ChatTurn[]>; filtered?: Ref<boolean> } = {}): void {
  const historyState = new Map<string, unknown>();
  app = createApp({
    setup() {
      if (windowed) scroll = useTranscriptScroll({ sessionId: () => 's1' });
      return () => {
        const allTurns = unref(options.turns ?? turns);
        return h('div', { ref: (el: unknown) => windowed && scroll.bindScroller(el as HTMLElement | null) }, [
          h('div', [h(ChatPane, {
            ref: pane,
            turns: options.filtered?.value ? allTurns.filter(turn => turn.no === 2) : allTurns,
            historyTurnIds: options.filtered ? allTurns.map(turn => turn.id) : undefined,
            sessionId: 's1',
            windowHistory: true,
            renderAllHistory: options.filtered !== undefined,
            historyState,
          })]),
        ]);
      };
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
  vi.restoreAllMocks();
});

describe('ChatPane with the transcript list', () => {
  it('restores expanded thinking and tool details after showing only the latest conversation turn', async () => {
    const fullTurns = [
      ...turns,
      { id: 'u2', role: 'user', no: 2, text: 'Review the next document' },
      { id: 'a2', role: 'assistant', no: 2, text: 'Reviewing the document' },
    ] satisfies ChatTurn[];
    const filtered = ref(false);
    mount(true, { turns: fullTurns, filtered });
    await nextTick();
    host.querySelector<HTMLButtonElement>('[data-row-key="a1"] .tf-head')!.click();
    await nextTick();
    host.querySelector<HTMLButtonElement>('[data-row-key="a1"] .think-head')!.click();
    host.querySelector<HTMLButtonElement>('[data-row-key="a1"] .tl-car')!.click();
    await nextTick();
    expect(host.querySelector('[data-row-key="a1"] .think-head')?.getAttribute('aria-expanded')).toBe('true');
    expect(host.querySelector('[data-row-key="a1"] .tl-car')?.getAttribute('aria-expanded')).toBe('true');

    filtered.value = true;
    await nextTick();
    expect(host.querySelector('[data-row-key="a1"]')).toBeNull();
    expect([...host.querySelectorAll<HTMLElement>('[data-row-key]')].map(row => row.dataset.rowKey)).toEqual(['u2', 'a2']);

    filtered.value = false;
    await nextTick();
    expect(host.querySelector('[data-row-key="a1"] .tf-head')?.getAttribute('aria-expanded')).toBe('true');
    expect(host.querySelector('[data-row-key="a1"] .think-head')?.getAttribute('aria-expanded')).toBe('true');
    expect(host.querySelector('[data-row-key="a1"] .tl-car')?.getAttribute('aria-expanded')).toBe('true');
  });

  it('preserves long message expansion across filtering and clears it after actual deletion', async () => {
    const getStyle = window.getComputedStyle.bind(window);
    vi.spyOn(window, 'getComputedStyle').mockImplementation((el) => {
      const style = getStyle(el);
      if (el.classList.contains('u-text')) style.lineHeight = '20px';
      return style;
    });
    vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockImplementation(function (this: Element) {
      return this.classList.contains('u-text') ? 240 : 0;
    });
    const fullTurns = ref<ChatTurn[]>([
      { id: 'u1', role: 'user', no: 1, text: Array.from({ length: 12 }, (_, index) => `Instruction ${index + 1}`).join('\n') },
      { id: 'u2', role: 'user', no: 2, text: 'Review the next document' },
    ]);
    const filtered = ref(false);
    mount(true, { turns: fullTurns, filtered });
    await nextTick();
    const toggle = host.querySelector<HTMLButtonElement>('[data-row-key="u1"] .u-text-toggle')!;
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    toggle.click();
    await nextTick();
    expect(toggle.getAttribute('aria-expanded')).toBe('true');

    filtered.value = true;
    await nextTick();
    expect(host.querySelector('[data-row-key="u1"]')).toBeNull();
    filtered.value = false;
    await nextTick();
    expect(host.querySelector('[data-row-key="u1"] .u-text-toggle')?.getAttribute('aria-expanded')).toBe('true');

    filtered.value = true;
    await nextTick();
    const removed = fullTurns.value[0]!;
    fullTurns.value = fullTurns.value.slice(1);
    await nextTick();
    fullTurns.value = [removed, ...fullTurns.value];
    filtered.value = false;
    await nextTick();
    expect(host.querySelector('[data-row-key="u1"] .u-text-toggle')?.getAttribute('aria-expanded')).toBe('false');
  });

  it('materializes an offscreen row and reveals only the requested tool from the execution', async () => {
    const target = { ...turns[1]!, tools: ['first', 'second'].map(id => ({ ...turns[1]!.tools![0]!, id })) };
    const history = Array.from({ length: 160 }, (_, index): ChatTurn => ({
      id: 'u-' + index, no: index + 2, text: 'Follow-up ' + index, role: 'user',
    }));
    mount(true, { turns: [target, ...history] });
    await nextTick();
    await nextTick();
    const mounted = host.querySelector('[data-row-key="a1"]');
    if (mounted) await scroll.navigateToTurn(history.at(-1)!.id);
    await nextTick();
    expect(host.querySelector('[data-row-key="a1"]')).toBeNull();
    const node = await pane.value!.revealRecord('a1', 'second');
    expect(node?.getAttribute('data-scroll-anchor-id')).toBe('second');
    expect(node?.closest('[data-row-key]')?.getAttribute('data-row-key')).toBe('a1');
    expect(await pane.value!.revealRecord('a1', 'unknown')).toBeNull();
  });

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
});

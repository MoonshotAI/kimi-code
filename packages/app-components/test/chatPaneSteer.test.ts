// @vitest-environment jsdom
import { createApp, h, nextTick, ref, type App, type Ref } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const clipboard = vi.hoisted(() => ({ copy: vi.fn<(text: string) => Promise<boolean>>() }));
const cancelScheduledCompaction = vi.hoisted(() => vi.fn<() => Promise<boolean>>(() => Promise.resolve(true)));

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
      cancelScheduledCompaction,
    }),
    getClientApi: () => ({}),
  };
});

import { createKimiI18n } from '@moonshot-ai/app-i18n';
import { IconResolverKey } from '@moonshot-ai/app-ui';
import { sessionWorktree } from '@moonshot-ai/app-client/testing';
import { FetchTurnFileChangesKey, type FetchTurnFileChanges } from '@moonshot-ai/app-client/contracts';
import { panelApiKey, type PanelApi } from '@moonshot-ai/app-client/panel';
import { BROWSER_TOOL_NAME } from '@moonshot-ai/app-core/lib';
import type { AppSessionWorktree, TurnFileHistoryChange } from '@moonshot-ai/app-core/api';
import type { ChatTurn, QueuedPromptView } from '@moonshot-ai/app-core/client/types';
import { createComposerSnapshot, textToDoc, type ComposerDocumentSnapshot } from '@moonshot-ai/app-composer/model';
import { useConfirmDialog, useTranscriptScroll, useTurnFolding, type TranscriptScroll } from '@moonshot-ai/app-client/composables';
import ChatPane from '../src/chat/ChatPane.vue';
import { resetInMemorySettledSteerTurnIds } from '../src/chat/steerContinuationState';
import { forgetCreateRuns } from '../src/worktree/createBlockMemory';
import { getByRole, getByText, iconStub, msg, queryByRole } from './helpers/dom';

function turn(over: Partial<ChatTurn>): ChatTurn {
  return { id: 't1', role: 'user', no: 1, text: '', ...over } as ChatTurn;
}

const previousAssistant = turn({
  id: 'a-before',
  role: 'assistant',
  no: 1,
  text: 'Previous step',
  daemonTurnId: 7,
  forkTurnIndex: 7,
  daemonTurnState: 'completed',
});
const injectedSteer = turn({
  id: 'u-steer',
  role: 'user',
  no: 2,
  text: 'Focus on the regression test',
  steered: true,
  steerPhase: 'injected',
});

let app: App | null = null;
let host: HTMLDivElement;
const forkTurn = vi.fn();

type ChatPaneExpose = {
  copyFinalSummary: (onCopied?: (ok: boolean) => void) => void;
};

function mount(
  turns: Ref<ChatTurn[]>,
  paneRef?: Ref<ChatPaneExpose | null>,
  working: Ref<boolean> | boolean = true,
  onEditMessage?: (payload: { text: string; turnId?: string }) => void,
): void {
  app = createApp({
    setup() {
      return () => {
        const active = typeof working === 'boolean' ? working : working.value;
        return h(ChatPane, {
          turns: turns.value,
          working: active,
          turnActive: active,
          forkEnabled: true,
          undoable: onEditMessage !== undefined,
          onForkTurn: forkTurn,
          onEditMessage,
          ref: paneRef,
        });
      };
    },
  });
  app.use(createKimiI18n({ locale: 'en' }));
  app.mount(host);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('ResizeObserver', class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  });
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  host = document.createElement('div');
  document.body.append(host);
});

afterEach(() => {
  app?.unmount();
  app = null;
  host.remove();
});

describe('ChatPane steer progress', () => {
  it('hides the read receipt and returns to the regular working label when continuation output arrives', async () => {
    const turns = ref<ChatTurn[]>([previousAssistant, injectedSteer]);
    const active = ref(true);
    mount(turns, undefined, active);
    await nextTick();
    expect(host.querySelector('.wi-label')?.textContent).toBe('Inserted — continuing');
    expect(host.querySelector('.u-steer-receipt')?.textContent).toBe('Read');
    expect(host.querySelectorAll('button[aria-label="Fork from here"]')).toHaveLength(1);

    const emptyContinuation = turn({
      id: 'a-after',
      role: 'assistant',
      no: 3,
      text: '',
      daemonTurnId: 8,
      forkTurnIndex: 8,
      daemonTurnState: 'running',
    });
    turns.value = [previousAssistant, injectedSteer, emptyContinuation];
    await nextTick();
    expect(host.querySelector('.wi-label')?.textContent).toBe('Inserted — continuing');
    expect(host.querySelector('.u-steer-receipt')?.textContent).toBe('Read');

    const continuation = turn({ ...emptyContinuation, id: 'a-after-final', text: 'Continuing' });
    turns.value = [previousAssistant, injectedSteer, emptyContinuation, continuation];
    await nextTick();
    expect(host.querySelector('.wi-label')?.textContent).toBe('Working…');
    expect(host.querySelector('.u-steer-receipt')).toBeNull();
    expect(host.querySelectorAll('button[aria-label="Fork from here"]')).toHaveLength(1);

    active.value = false;
    turns.value = [previousAssistant, injectedSteer, emptyContinuation, turn({ ...continuation, daemonTurnState: 'completed' })];
    await nextTick();
    const forkButtons = host.querySelectorAll<HTMLButtonElement>('button[aria-label="Fork from here"]');
    expect(forkButtons).toHaveLength(2);
    forkButtons[0]!.click();
    expect(forkTurn).toHaveBeenNthCalledWith(1, { turnIndex: 7 });
    forkButtons[1]!.click();
    expect(forkTurn).toHaveBeenNthCalledWith(2, { turnIndex: 8 });
  });

  it('keeps earlier steer receipts dismissed when consecutive steers interrupt transient thinking output', async () => {
    const opener = turn({ id: 'u-open', role: 'user', no: 1, text: 'Refactor auth module' });
    const steer1 = turn({
      id: 'u-steer-1',
      role: 'user',
      no: 2,
      text: 'Check token refresh first',
      steered: true,
      steerPhase: 'injected',
    });
    const turns = ref<ChatTurn[]>([opener, steer1]);
    mount(turns, undefined, true);
    await nextTick();
    expect([...host.querySelectorAll('.u-steer-receipt')].map((el) => el.textContent)).toEqual(['Read']);

    const step2Thinking = turn({
      id: 'a-step-2-thinking',
      role: 'assistant',
      no: 3,
      text: '',
      thinking: 'Inspecting token refresh race conditions…',
      blocks: [{ kind: 'thinking', thinking: 'Inspecting token refresh race conditions…', streaming: true }],
      daemonTurnId: 1,
      daemonTurnState: 'running',
    });
    turns.value = [opener, steer1, step2Thinking];
    await nextTick();
    expect(host.querySelectorAll('.u-steer-receipt')).toHaveLength(0);
    expect(host.querySelector('.wi-label')?.textContent).toBe('Working…');

    const steer2Sending = turn({
      id: 'opt-steer-2',
      role: 'user',
      no: 3,
      text: 'Keep legacy cookie support too',
      steered: true,
      steerPhase: 'accepted',
    });
    turns.value = [opener, steer1, steer2Sending];
    await nextTick();
    expect([...host.querySelectorAll('.u-steer-receipt')].map((el) => el.textContent)).toEqual(['Unread']);
    expect(host.querySelectorAll('.u-turn')[1]?.querySelector('.u-steer-receipt')).toBeNull();
    expect(host.querySelectorAll('.u-turn')[2]?.querySelector('.u-steer-receipt')?.textContent).toBe('Unread');

    const steer2Injected = turn({
      ...steer2Sending,
      id: 'u-steer-2',
      steerPhase: 'injected',
    });
    turns.value = [opener, steer1, steer2Injected];
    await nextTick();
    expect([...host.querySelectorAll('.u-steer-receipt')].map((el) => el.textContent)).toEqual(['Read']);
    expect(host.querySelectorAll('.u-turn')[1]?.querySelector('.u-steer-receipt')).toBeNull();
    expect(host.querySelectorAll('.u-turn')[2]?.querySelector('.u-steer-receipt')?.textContent).toBe('Read');

    const step3Thinking = turn({
      id: 'a-step-3-thinking',
      role: 'assistant',
      no: 4,
      text: '',
      thinking: 'Checking cookie fallback…',
      blocks: [{ kind: 'thinking', thinking: 'Checking cookie fallback…', streaming: true }],
      daemonTurnId: 1,
      daemonTurnState: 'running',
    });
    turns.value = [opener, steer1, steer2Injected, step3Thinking];
    await nextTick();
    expect(host.querySelectorAll('.u-steer-receipt')).toHaveLength(0);

    const steer3Injected = turn({
      id: 'u-steer-3',
      role: 'user',
      no: 4,
      text: 'Also add regression tests',
      steered: true,
      steerPhase: 'injected',
    });
    turns.value = [opener, steer1, steer2Injected, steer3Injected];
    await nextTick();
    expect([...host.querySelectorAll('.u-steer-receipt')].map((el) => el.textContent)).toEqual(['Read']);
    expect(host.querySelectorAll('.u-turn')[1]?.querySelector('.u-steer-receipt')).toBeNull();
    expect(host.querySelectorAll('.u-turn')[2]?.querySelector('.u-steer-receipt')).toBeNull();
    expect(host.querySelectorAll('.u-turn')[3]?.querySelector('.u-steer-receipt')?.textContent).toBe('Read');
  });

  it('preserves dismissed steer receipts when ChatPane remounts across session switches', async () => {
    const opener = turn({ id: 'u-open-remount', role: 'user', no: 1, text: 'Refactor auth module' });
    const steer1 = turn({
      id: 'u-steer-remount-1',
      role: 'user',
      no: 2,
      text: 'Check token refresh first',
      steered: true,
      steerPhase: 'injected',
    });
    const step2Thinking = turn({
      id: 'a-step-2-remount-thinking',
      role: 'assistant',
      no: 3,
      text: '',
      thinking: 'Inspecting token refresh…',
      blocks: [{ kind: 'thinking', thinking: 'Inspecting token refresh…', streaming: true }],
      daemonTurnId: 1,
      daemonTurnState: 'running',
    });
    const steer2 = turn({
      id: 'u-steer-remount-2',
      role: 'user',
      no: 3,
      text: 'Keep legacy cookie support too',
      steered: true,
      steerPhase: 'injected',
    });

    const sessionId = ref('sess-remount-a');
    const sessionLoading = ref(false);
    const turns = ref<ChatTurn[]>([opener, steer1, step2Thinking]);

    app = createApp({
      setup() {
        return () =>
          h(ChatPane, {
            key: sessionId.value,
            sessionId: sessionId.value,
            sessionLoading: sessionLoading.value,
            turns: turns.value,
            working: true,
            turnActive: true,
          });
      },
    });
    app.use(createKimiI18n({ locale: 'en' }));
    app.mount(host);
    await nextTick();
    expect(host.querySelectorAll('.u-steer-receipt')).toHaveLength(0);

    turns.value = [opener, steer1, steer2];
    await nextTick();
    expect([...host.querySelectorAll('.u-steer-receipt')].map((el) => el.textContent)).toEqual(['Read']);

    sessionId.value = 'sess-remount-b';
    turns.value = [];
    await nextTick();
    expect(host.querySelectorAll('.u-steer-receipt')).toHaveLength(0);

    sessionLoading.value = true;
    sessionId.value = 'sess-remount-a';
    turns.value = [];
    await nextTick();

    sessionLoading.value = false;
    turns.value = [opener, steer1, steer2];
    await nextTick();
    expect([...host.querySelectorAll('.u-steer-receipt')].map((el) => el.textContent)).toEqual(['Read']);
    expect(host.querySelectorAll('.u-turn')[1]?.querySelector('.u-steer-receipt')).toBeNull();
    expect(host.querySelectorAll('.u-turn')[2]?.querySelector('.u-steer-receipt')?.textContent).toBe('Read');

    app.unmount();
    app = null;
    host.innerHTML = '';
    resetInMemorySettledSteerTurnIds();

    app = createApp({
      setup() {
        return () =>
          h(ChatPane, {
            key: 'sess-remount-a',
            sessionId: 'sess-remount-a',
            sessionLoading: false,
            turns: [opener, steer1, steer2],
            working: true,
            turnActive: true,
          });
      },
    });
    app.use(createKimiI18n({ locale: 'en' }));
    app.mount(host);
    await nextTick();
    expect([...host.querySelectorAll('.u-steer-receipt')].map((el) => el.textContent)).toEqual(['Read']);
    expect(host.querySelectorAll('.u-turn')[1]?.querySelector('.u-steer-receipt')).toBeNull();
    expect(host.querySelectorAll('.u-turn')[2]?.querySelector('.u-steer-receipt')?.textContent).toBe('Read');
  });
});

describe('ChatPane skill editing', () => {
  it('restores a hand-typed default skill command after confirming undo', async () => {
    const editMessage = vi.fn<(payload: { text: string; turnId?: string }) => void>();
    const skillTurn = turn({
      id: 'u-skill',
      undoTurnId: 'turn-u-skill',
      text: 'src/app.ts',
      skillActivation: {
        name: 'review',
        args: 'src/app.ts',
        path: '/work/A/review/SKILL.md',
      },
    });
    mount(ref([skillTurn]), undefined, false, editMessage);
    await nextTick();

    host.querySelector<HTMLButtonElement>('.u-edit')!.click();
    await useConfirmDialog().runAction();

    await vi.waitFor(() => {
      expect(editMessage).toHaveBeenCalledWith(expect.objectContaining({
        text: '/skill:review src/app.ts',
        turnId: 'turn-u-skill',
      }));
    });
  });

  it('restores bundled legacy and current default pills after confirming undo', async () => {
    const editMessage = vi.fn<(payload: { text: string; turnId?: string }) => void>();
    const legacy = '[review](kimi-code://skill/review)';
    const selected = '[review](kimi-code://skill/review?path=%2Fwork%2FA%2Freview%2FSKILL.md)';
    const skillTurn = turn({
      id: 'u-bundled-skill',
      undoTurnId: 'turn-u-bundled-skill',
      text: `${legacy} then ${selected}`,
      skillActivations: [{ name: 'review', path: '/work/A/review/SKILL.md' }],
    });
    mount(ref([skillTurn]), undefined, false, editMessage);
    await nextTick();

    host.querySelector<HTMLButtonElement>('.u-edit')!.click();
    await useConfirmDialog().runAction();

    await vi.waitFor(() => {
      expect(editMessage).toHaveBeenCalledWith(expect.objectContaining({
        text: skillTurn.text,
        turnId: 'turn-u-bundled-skill',
      }));
    });
  });

  it('pins a legacy single-skill echo to the actual variant path', async () => {
    const legacy = '[review](kimi-code://skill/review)';
    const secondary = '[review](kimi-code://skill/review?path=%2Fwork%2FB%2Freview%2FSKILL.md)';
    const skillTurn = turn({
      id: 'u-legacy-skill',
      text: legacy,
      skillActivation: { name: 'review', args: legacy, path: '/work/B/review/SKILL.md' },
    });
    mount(ref([skillTurn]), undefined, false);
    await nextTick();

    expect(host.querySelector('.u-text')?.textContent).toBe(secondary);
  });

  it('pins legacy snapshot pills in both echo and edit restoration', async () => {
    const legacy = '[review](kimi-code://skill/review)';
    const secondary = '[review](kimi-code://skill/review?path=%2Fwork%2FB%2Freview%2FSKILL.md)';
    const snapshot = createComposerSnapshot(textToDoc(legacy, { reviveMentions: true }), [], []);
    const editMessage = vi.fn<(payload: { text: string; turnId?: string; snapshot?: ComposerDocumentSnapshot }) => void>();
    const skillTurn = turn({
      id: 'u-legacy-snapshot-skill',
      undoTurnId: 'turn-u-legacy-snapshot-skill',
      text: legacy,
      clientMetadata: [{ kimi_code_composer: snapshot }],
      skillActivation: { name: 'review', args: legacy, path: '/work/B/review/SKILL.md' },
    });
    mount(ref([skillTurn]), undefined, false, editMessage);
    await nextTick();
    expect(host.querySelector('.u-text')?.textContent).toBe(secondary);

    host.querySelector<HTMLButtonElement>('.u-edit')!.click();
    await useConfirmDialog().runAction();

    await vi.waitFor(() => {
      expect(editMessage).toHaveBeenCalledWith(expect.objectContaining({
        text: secondary,
        turnId: 'turn-u-legacy-snapshot-skill',
      }));
    });
    const restored = editMessage.mock.calls[0]?.[0].snapshot;
    expect(restored?.doc.content?.[0]?.content?.[0]?.attrs?.path).toBe('/work/B/review/SKILL.md');
  });

  it('pins bundled legacy skill echoes to their known non-default variant', async () => {
    const legacy = '[review](kimi-code://skill/review)';
    const secondary = '[review](kimi-code://skill/review?path=%2Fwork%2FB%2Freview%2FSKILL.md)';
    const skillTurn = turn({
      id: 'u-bundled-legacy-skill',
      text: `${legacy} then ${legacy}`,
      skillActivations: [{ name: 'review', path: '/work/B/review/SKILL.md' }],
    });
    mount(ref([skillTurn]), undefined, false);
    await nextTick();

    expect(host.querySelector('.u-text')?.textContent).toBe(`${secondary} then ${secondary}`);
  });
});

describe('ChatPane final summary', () => {
  it('copies only the latest final answer across an assistant run', async () => {
    clipboard.copy.mockResolvedValue(true);
    const first = turn({
      id: 'a-first',
      role: 'assistant',
      no: 1,
      text: 'First final',
      blocks: [{ kind: 'text', text: 'First final', final: true }],
    });
    const latest = turn({
      id: 'a-latest',
      role: 'assistant',
      no: 2,
      text: 'Latest final',
      blocks: [{ kind: 'text', text: 'Latest final' }],
    });
    const paneRef = ref<ChatPaneExpose | null>(null);
    mount(ref([first, latest]), paneRef);
    await nextTick();

    const onCopied = vi.fn();
    paneRef.value?.copyFinalSummary(onCopied);

    await vi.waitFor(() => expect(clipboard.copy).toHaveBeenCalledWith('Latest final'));
    expect(onCopied).toHaveBeenCalledWith(true);
  });
});

describe('ChatPane assistant footers', () => {
  const before = turn({
    id: 'a-footer-before',
    role: 'assistant',
    no: 1,
    text: 'Before steer',
    createdAt: '2026-01-01T00:00:00.000Z',
    blocks: [{ kind: 'text', text: 'Before steer', final: true }],
  });
  const after = turn({
    id: 'a-footer-after',
    role: 'assistant',
    no: 3,
    text: 'After steer',
    createdAt: '2026-01-01T00:01:00.000Z',
    blocks: [{ kind: 'text', text: 'After steer' }],
  });

  it('hides only the footer before a steered user message', async () => {
    mount(ref([before, injectedSteer, after]), undefined, false);
    await nextTick();

    expect(host.querySelectorAll('.a-msg-ft')).toHaveLength(1);
    expect(host.querySelectorAll('.a-time')).toHaveLength(1);
    expect(host.querySelectorAll('.a-cpbtn')).toHaveLength(1);
    expect(host.querySelector('.a-msg-ft')?.closest('.a-msg')?.textContent).toContain('After steer');
  });

  it('keeps footers around a normal user message', async () => {
    const normalUser = turn({ id: 'u-normal', role: 'user', no: 2, text: 'Next request' });
    mount(ref([before, normalUser, after]), undefined, false);
    await nextTick();

    expect(host.querySelectorAll('.a-msg-ft')).toHaveLength(2);
    expect(host.querySelectorAll('.a-time')).toHaveLength(2);
    expect(host.querySelectorAll('.a-cpbtn')).toHaveLength(2);
  });

  it('estimates folded assistant turns by their collapsed header and visible blocks instead of hidden progress text', async () => {
    const { setTurnFolding } = useTurnFolding();
    setTurnFolding(true);
    try {
      host.className = 'panes';
      const foldedHeavy = turn({
        id: 'a-folded-heavy',
        role: 'assistant',
        no: 1,
        text: `${'progress '.repeat(600)}\nDone`,
        blocks: [
          { kind: 'text', text: 'progress '.repeat(600) },
          { kind: 'tool', tool: { id: 'tool-1', name: 'Read', arg: '{}', status: 'ok' } },
          { kind: 'text', text: 'Done', final: true },
        ],
      });
      const tailTurns = Array.from({ length: 4 }, (_, index) =>
        turn({ id: `u-tail-${index}`, role: 'user', no: index + 2, text: `q${index}` }),
      );
      let scroll!: TranscriptScroll;
      app = createApp({
        setup() {
          scroll = useTranscriptScroll({ sessionId: () => 's-fold' });
          return () => h('div', { ref: (el: unknown) => scroll.bindScroller(el as HTMLElement | null) }, [
            h(ChatPane, { turns: [foldedHeavy, ...tailTurns], sessionId: 's-fold', windowHistory: true }),
          ]);
        },
      });
      app.use(createKimiI18n({ locale: 'en' }));
      app.mount(host);
      await nextTick();
      await nextTick();

      const model = scroll.host.model;
      const index = model.indexOf('a-folded-heavy');
      expect(index).toBe(0);
      expect(model.isMeasured(index)).toBe(false);
      expect(model.height(index)).toBeLessThan(500);
    } finally {
      setTurnFolding(false);
    }
  });
});

describe('ChatPane continuous turn chrome', () => {
  function browserBlock(id: string, url: string): NonNullable<ChatTurn['blocks']>[number] {
    return {
      kind: 'tool',
      tool: {
        id,
        name: BROWSER_TOOL_NAME,
        arg: JSON.stringify({ protocol: 'kimi.browser/1.0.0', operation: 'tab.navigate', tabId: 'tab-1', url }),
        status: 'ok',
        output: [JSON.stringify({ ok: true, tab: { tabId: 'tab-1', url, title: 'Example' } })],
      },
    };
  }

  it('hides footer, fork and browser sources on a continuous segment even when the next turn opens normally', async () => {
    const first = turn({
      id: 'a-cont-1',
      role: 'assistant',
      no: 1,
      text: 'Before steer',
      createdAt: '2026-01-01T00:00:00.000Z',
      daemonTurnId: 7,
      forkTurnIndex: 7,
      daemonTurnState: 'completed',
      daemonTurnContinuation: 'turn',
      blocks: [browserBlock('b1', 'https://example.com/one'), { kind: 'text', text: 'Before steer' }],
    });
    const steerOpener = turn({ id: 'u-cont-steer', role: 'user', no: 2, text: 'Change direction' });
    const last = turn({
      id: 'a-cont-2',
      role: 'assistant',
      no: 3,
      text: 'After steer',
      createdAt: '2026-01-01T00:01:00.000Z',
      daemonTurnId: 8,
      forkTurnIndex: 8,
      daemonTurnState: 'completed',
      daemonTurnContinuation: 'none',
      blocks: [browserBlock('b2', 'https://example.com/two'), { kind: 'text', text: 'After steer' }],
    });
    mount(ref([first, steerOpener, last]), undefined, false);
    await nextTick();

    const footers = [...host.querySelectorAll('.a-msg-ft')];
    expect(footers).toHaveLength(1);
    expect(footers[0]?.closest('.a-msg')?.textContent).toContain('After steer');
    const sources = [...host.querySelectorAll('.bsrc')];
    expect(sources).toHaveLength(1);
    expect(sources[0]?.closest('.a-msg')?.textContent).toContain('After steer');
    const forks = host.querySelectorAll<HTMLButtonElement>('button[aria-label="Fork from here"]');
    expect(forks).toHaveLength(1);
    forks[0]!.click();
    expect(forkTurn).toHaveBeenCalledExactlyOnceWith({ turnIndex: 8 });
  });

  it('keeps footer and fork on settled segments with background or missing continuation', async () => {
    const waiting = turn({
      id: 'a-bg',
      role: 'assistant',
      no: 1,
      text: 'Waiting for task',
      daemonTurnId: 7,
      forkTurnIndex: 7,
      daemonTurnState: 'completed',
      daemonTurnContinuation: 'background',
      blocks: [{ kind: 'text', text: 'Waiting for task' }],
    });
    const user = turn({ id: 'u-next', role: 'user', no: 2, text: 'Next' });
    const legacy = turn({
      id: 'a-legacy',
      role: 'assistant',
      no: 3,
      text: 'Legacy reply',
      daemonTurnId: 8,
      forkTurnIndex: 8,
      daemonTurnState: 'completed',
      blocks: [{ kind: 'text', text: 'Legacy reply' }],
    });
    mount(ref([waiting, user, legacy]), undefined, false);
    await nextTick();

    expect(host.querySelectorAll('.a-msg-ft')).toHaveLength(2);
    expect(host.querySelectorAll('button[aria-label="Fork from here"]')).toHaveLength(2);
  });

  it('withholds file changes while the chain runs and merges them onto the final segment with per-turn diff targets', async () => {
    const stats: Record<number, TurnFileHistoryChange[]> = {
      7: [
        { path: '/work/alpha.ts', status: 'modified', additions: 3, deletions: 1 },
        { path: '/work/shared.ts', status: 'modified', additions: 2, deletions: 0 },
      ],
      8: [
        { path: '/work/beta.ts', status: 'added', additions: 5, deletions: 0 },
        { path: '/work/shared.ts', status: 'modified', additions: 4, deletions: 2 },
      ],
    };
    const fetchChanges = Object.assign(
      vi.fn(async (turnId: number) => stats[turnId]),
      { getSignal: () => undefined },
    ) satisfies FetchTurnFileChanges;
    const openTurnDiff = vi.fn<PanelApi['openTurnDiff']>();
    const first = turn({
      id: 'a-chain-1',
      role: 'assistant',
      no: 1,
      text: '',
      daemonTurnId: 7,
      forkTurnIndex: 7,
      daemonTurnState: 'completed',
      daemonTurnContinuation: 'turn',
      blocks: [{ kind: 'tool', tool: { id: 'edit-1', name: 'Edit', arg: '{}', status: 'ok' } }],
    });
    const steerOpener = turn({ id: 'u-chain-steer', role: 'user', no: 2, text: 'Also add tests' });
    const runningTail = turn({
      id: 'a-chain-2',
      role: 'assistant',
      no: 3,
      text: '',
      createdAt: '2026-01-01T00:01:00.000Z',
      daemonTurnId: 8,
      forkTurnIndex: 8,
      daemonTurnState: 'running',
      blocks: [{ kind: 'tool', tool: { id: 'edit-2', name: 'Write', arg: '{}', status: 'ok' } }],
    });
    const turns = ref<ChatTurn[]>([first, steerOpener, runningTail]);
    const working = ref(true);
    app = createApp({
      setup() {
        return () => h(ChatPane, {
          turns: turns.value,
          working: working.value,
          turnActive: working.value,
          sessionId: 's-chain',
          cwd: '/work',
        });
      },
    });
    app.use(createKimiI18n({ locale: 'en' }));
    app.provide(FetchTurnFileChangesKey, fetchChanges);
    app.provide(panelApiKey, { openTurnDiff } as unknown as PanelApi);
    app.mount(host);
    await nextTick();

    expect(host.querySelectorAll('.turn-files')).toHaveLength(0);
    expect(fetchChanges).not.toHaveBeenCalled();

    working.value = false;
    turns.value = [
      first,
      steerOpener,
      turn({
        ...runningTail,
        daemonTurnState: 'completed',
        daemonTurnContinuation: 'none',
        text: 'Done',
        blocks: [...runningTail.blocks!, { kind: 'text', text: 'Done' }],
      }),
    ];
    await vi.waitFor(() => {
      expect(host.querySelectorAll('.turn-files')).toHaveLength(1);
    });

    const card = host.querySelector('.turn-files')!;
    expect(card.closest('.a-msg')?.querySelector('.a-msg-ft')).not.toBeNull();
    const rows = [...card.querySelectorAll<HTMLButtonElement>('button.tf-file')];
    expect(rows.map((row) => row.getAttribute('data-file-path'))).toEqual([
      '/work/alpha.ts',
      '/work/shared.ts',
      '/work/beta.ts',
    ]);

    rows[0]!.click();
    expect(openTurnDiff).toHaveBeenLastCalledWith(expect.objectContaining({
      turnId: 'a-chain-2',
      daemonTurnId: 7,
      change: expect.objectContaining({ path: '/work/alpha.ts', added: 3, removed: 1 }),
    }));
    rows[1]!.click();
    expect(openTurnDiff).toHaveBeenLastCalledWith(expect.objectContaining({
      turnId: 'a-chain-2',
      daemonTurnId: 8,
      change: expect.objectContaining({ path: '/work/shared.ts', added: 4, removed: 2 }),
    }));
    rows[2]!.click();
    expect(openTurnDiff).toHaveBeenLastCalledWith(expect.objectContaining({
      turnId: 'a-chain-2',
      daemonTurnId: 8,
      change: expect.objectContaining({ path: '/work/beta.ts', added: 5, removed: 0 }),
    }));
  });

  it('collapses footer, browser sources and file summary across a steer handoff without continuation metadata', async () => {
    const stats: Record<number, TurnFileHistoryChange[]> = {
      7: [{ path: '/work/alpha.ts', status: 'modified', additions: 3, deletions: 1 }],
      8: [{ path: '/work/beta.ts', status: 'added', additions: 5, deletions: 0 }],
    };
    const fetchChanges = Object.assign(
      vi.fn(async (turnId: number) => stats[turnId]),
      { getSignal: () => undefined },
    ) satisfies FetchTurnFileChanges;
    const first = turn({
      id: 'a-steer-1',
      role: 'assistant',
      no: 1,
      text: 'Before steer',
      createdAt: '2026-01-01T00:00:00.000Z',
      daemonTurnId: 7,
      forkTurnIndex: 7,
      daemonTurnState: 'completed',
      blocks: [
        browserBlock('b-steer-1', 'https://example.com/before'),
        { kind: 'tool', tool: { id: 'edit-steer-1', name: 'Edit', arg: '{}', status: 'ok' } },
        { kind: 'text', text: 'Before steer', final: true },
      ],
    });
    const steeredOpener = turn({ id: 'u-steer-opener', role: 'user', no: 2, text: 'Change direction', steered: true, steerPhase: 'injected' });
    const runningTail = turn({
      id: 'a-steer-2',
      role: 'assistant',
      no: 3,
      text: '',
      createdAt: '2026-01-01T00:01:00.000Z',
      daemonTurnId: 8,
      forkTurnIndex: 8,
      daemonTurnState: 'running',
      blocks: [{ kind: 'tool', tool: { id: 'write-steer-2', name: 'Write', arg: '{}', status: 'ok' } }],
    });
    const turns = ref<ChatTurn[]>([first, steeredOpener, runningTail]);
    const working = ref(true);
    app = createApp({
      setup() {
        return () => h(ChatPane, {
          turns: turns.value,
          working: working.value,
          turnActive: working.value,
          sessionId: 's-steer-chain',
          cwd: '/work',
        });
      },
    });
    app.use(createKimiI18n({ locale: 'en' }));
    app.provide(FetchTurnFileChangesKey, fetchChanges);
    app.mount(host);
    await nextTick();

    expect(host.querySelectorAll('.turn-files')).toHaveLength(0);
    expect(host.querySelectorAll('.a-msg-ft')).toHaveLength(0);
    expect(host.querySelectorAll('.bsrc')).toHaveLength(0);
    expect(fetchChanges).not.toHaveBeenCalled();

    turns.value = [first, steeredOpener];
    await nextTick();
    expect(host.querySelectorAll('.turn-files')).toHaveLength(0);
    expect(fetchChanges).not.toHaveBeenCalled();

    turns.value = [first, steeredOpener, runningTail];
    await nextTick();

    working.value = false;
    turns.value = [
      first,
      steeredOpener,
      turn({
        ...runningTail,
        daemonTurnState: 'completed',
        daemonTurnContinuation: 'none',
        text: 'After steer',
        blocks: [browserBlock('b-steer-2', 'https://example.com/after'), ...runningTail.blocks!, { kind: 'text', text: 'After steer' }],
      }),
    ];
    await vi.waitFor(() => {
      expect(host.querySelectorAll('.turn-files')).toHaveLength(1);
    });

    const card = host.querySelector('.turn-files')!;
    expect(card.closest('.a-msg')?.textContent).toContain('After steer');
    expect([...card.querySelectorAll('button.tf-file')].map((row) => row.getAttribute('data-file-path'))).toEqual([
      '/work/alpha.ts',
      '/work/beta.ts',
    ]);
    expect(host.querySelectorAll('.a-msg-ft')).toHaveLength(1);
    expect(host.querySelector('.a-msg-ft')?.closest('.a-msg')?.textContent).toContain('After steer');
    expect(host.querySelectorAll('.bsrc')).toHaveLength(1);
    expect(host.querySelector('.bsrc')?.closest('.a-msg')?.textContent).toContain('After steer');
  });

  it('settles a dangling continuous segment once the steered turn stops without assistant output', async () => {
    const fetchChanges = Object.assign(
      vi.fn(async (): Promise<TurnFileHistoryChange[]> => [{ path: '/work/alpha.ts', status: 'modified', additions: 2, deletions: 1 }]),
      { getSignal: () => undefined },
    ) satisfies FetchTurnFileChanges;
    const first = turn({
      id: 'a-dangling',
      role: 'assistant',
      no: 1,
      text: 'Edited alpha',
      createdAt: '2026-01-01T00:00:00.000Z',
      daemonTurnId: 7,
      forkTurnIndex: 7,
      daemonTurnState: 'completed',
      daemonTurnContinuation: 'turn',
      blocks: [
        { kind: 'tool', tool: { id: 'edit-dangling', name: 'Edit', arg: '{}', status: 'ok' } },
        { kind: 'text', text: 'Edited alpha', final: true },
      ],
    });
    const steeredOpener = turn({ id: 'u-blocked-steer', role: 'user', no: 2, text: 'Stop and ask', steered: true, steerPhase: 'injected' });
    const working = ref(true);
    app = createApp({
      setup() {
        return () => h(ChatPane, {
          turns: [first, steeredOpener],
          working: working.value,
          turnActive: working.value,
          sessionId: 's-dangling',
          cwd: '/work',
        });
      },
    });
    app.use(createKimiI18n({ locale: 'en' }));
    app.provide(FetchTurnFileChangesKey, fetchChanges);
    app.mount(host);
    await nextTick();

    expect(host.querySelectorAll('.turn-files')).toHaveLength(0);
    expect(host.querySelectorAll('.a-msg-ft')).toHaveLength(0);

    working.value = false;
    await nextTick();
    await vi.waitFor(() => {
      expect(host.querySelectorAll('.turn-files')).toHaveLength(1);
    });
    expect(host.querySelectorAll('.a-msg-ft')).toHaveLength(1);
    expect(host.querySelector('.a-msg-ft')?.closest('.a-msg')?.textContent).toContain('Edited alpha');
  });

  it('keeps summaries and browser sources separate when an ordinary prompt follows an unanswered steer', async () => {
    const stats: Record<number, TurnFileHistoryChange[]> = {
      7: [{ path: '/work/alpha.ts', status: 'modified', additions: 2, deletions: 1 }],
      8: [{ path: '/work/beta.ts', status: 'added', additions: 4, deletions: 0 }],
    };
    const fetchChanges = Object.assign(
      vi.fn(async (turnId: number) => stats[turnId]),
      { getSignal: () => undefined },
    ) satisfies FetchTurnFileChanges;
    const first = turn({
      id: 'a-unanswered-first',
      role: 'assistant',
      no: 1,
      text: 'Edited alpha',
      createdAt: '2026-01-01T00:00:00.000Z',
      daemonTurnId: 7,
      forkTurnIndex: 7,
      daemonTurnState: 'completed',
      blocks: [
        browserBlock('b-unanswered-first', 'https://example.com/alpha'),
        { kind: 'tool', tool: { id: 'edit-unanswered', name: 'Edit', arg: '{}', status: 'ok' } },
        { kind: 'text', text: 'Edited alpha', final: true },
      ],
    });
    const unansweredSteer = turn({ id: 'u-unanswered-steer', role: 'user', no: 2, text: 'Wait', steered: true, steerPhase: 'injected' });
    const ordinaryUser = turn({ id: 'u-ordinary-after-steer', role: 'user', no: 3, text: 'New request' });
    const runningSecond = turn({
      id: 'a-ordinary-second',
      role: 'assistant',
      no: 4,
      text: '',
      createdAt: '2026-01-01T00:01:00.000Z',
      daemonTurnId: 8,
      forkTurnIndex: 8,
      daemonTurnState: 'running',
      blocks: [{ kind: 'tool', tool: { id: 'write-ordinary', name: 'Write', arg: '{}', status: 'ok' } }],
    });
    const turns = ref<ChatTurn[]>([first, unansweredSteer, ordinaryUser, runningSecond]);
    const working = ref(true);
    app = createApp({
      setup() {
        return () => h(ChatPane, {
          turns: turns.value,
          working: working.value,
          turnActive: working.value,
          sessionId: 's-unanswered-steer',
          cwd: '/work',
        });
      },
    });
    app.use(createKimiI18n({ locale: 'en' }));
    app.provide(FetchTurnFileChangesKey, fetchChanges);
    app.mount(host);
    await nextTick();

    await vi.waitFor(() => {
      expect(host.querySelectorAll('.turn-files')).toHaveLength(1);
    });
    const midCard = host.querySelector('.turn-files')!;
    expect(midCard.closest('.a-msg')?.textContent).toContain('Edited alpha');
    expect([...midCard.querySelectorAll('button.tf-file')].map((row) => row.getAttribute('data-file-path'))).toEqual(['/work/alpha.ts']);
    expect(host.querySelectorAll('.bsrc')).toHaveLength(1);
    expect(host.querySelector('.bsrc')?.closest('.a-msg')?.textContent).toContain('Edited alpha');

    working.value = false;
    turns.value = [
      first,
      unansweredSteer,
      ordinaryUser,
      turn({
        ...runningSecond,
        daemonTurnState: 'completed',
        daemonTurnContinuation: 'none',
        text: 'Wrote beta',
        blocks: [...runningSecond.blocks!, { kind: 'text', text: 'Wrote beta' }],
      }),
    ];
    await vi.waitFor(() => {
      expect(host.querySelectorAll('.turn-files')).toHaveLength(2);
    });
    const cards = [...host.querySelectorAll('.turn-files')];
    expect(cards.map((card) => [...card.querySelectorAll('button.tf-file')].map((row) => row.getAttribute('data-file-path')))).toEqual([
      ['/work/alpha.ts'],
      ['/work/beta.ts'],
    ]);
  });
});

describe('ChatPane worktree creation block', () => {
  const firstPrompt = turn({ id: 'u1', text: 'Hello' });
  const reply = turn({ id: 'a1', role: 'assistant', no: 2, text: 'Hi', daemonTurnId: 1, daemonTurnState: 'completed' });
  const secondPrompt = turn({ id: 'u2', no: 3, text: 'Again' });
  const blocks = () => [...host.querySelectorAll<HTMLElement>('[data-worktree-create-block]')];
  const steerButton = () => queryByRole(host, 'button', { name: msg('composer.queueSteer') });

  async function mountPane(props: Record<string, unknown> | (() => Record<string, unknown>)): Promise<void> {
    const read = typeof props === 'function' ? props : () => props;
    app = createApp({ render: () => h(ChatPane, { sessionId: 's1', ...read() }) });
    app.use(createKimiI18n({ locale: 'en' }));
    app.provide(IconResolverKey, iconStub);
    app.mount(host);
    await nextTick();
  }

  beforeEach(() => {
    forgetCreateRuns();
  });

  it('renders one block right after the first user message', async () => {
    await mountPane({ turns: [firstPrompt, reply, secondPrompt], worktree: sessionWorktree('ready', { path: '/w' }) });

    expect(blocks()).toHaveLength(1);
    const bubble = host.querySelector<HTMLElement>('[data-turn-id="u1"]')!;
    expect(bubble.parentElement!.lastElementChild).toBe(blocks()[0]);
    expect(getByRole(blocks()[0]!, 'status', { name: msg('worktreeCreate.block.created') })).toBeTruthy();
  });

  it('renders no block for a local session or before the start of the history is loaded', async () => {
    await mountPane({ turns: [firstPrompt, reply] });
    expect(blocks()).toHaveLength(0);
    app?.unmount();

    await mountPane({ turns: [secondPrompt], worktree: sessionWorktree('ready', { path: '/w' }), hasMoreMessages: true });
    expect(blocks()).toHaveLength(0);
  });

  it('withholds the queue steer control while the worktree holds prompts', async () => {
    const queued: QueuedPromptView[] = [{ id: 'q1', text: 'Next', attachmentCount: 0 }];
    const held = ref<AppSessionWorktree>(sessionWorktree('failed', {}, { failure: { kind: 'fetch_failed' } }));
    const onSteerQueued = vi.fn();
    await mountPane(() => ({ turns: [firstPrompt], queued, worktree: held.value, onSteerQueued }));
    expect(getByText(host, 'Next')).toBeTruthy();
    expect(steerButton()).toBeNull();

    held.value = sessionWorktree('ready', { path: '/w' });
    await nextTick();
    steerButton()!.click();
    expect(onSteerQueued).toHaveBeenCalledExactlyOnceWith('q1');
  });
});

describe('ChatPane turn-boundary compaction', () => {
  const runningAssistant = turn({ id: 'a1', role: 'assistant', no: 2, text: 'Running', daemonTurnId: 1, daemonTurnState: 'running' });
  const injectedSteerTurn = turn({ id: 'u-injected', role: 'user', no: 3, text: 'Already injected', steered: true, steerPhase: 'injected' });
  const unreadSteer = turn({ id: 'u-steer', role: 'user', no: 4, text: 'Steer note', steered: true, steerPhase: 'accepted' });
  const queued: QueuedPromptView[] = [{ id: 'q1', text: 'Queued next', attachmentCount: 0 }];

  it('transitions scheduled, compacting, and settled compaction ahead of unread steers and the queue', async () => {
    const state = ref<{
      turns: ChatTurn[];
      working: boolean;
      pendingCompaction: { promptId: string; instruction?: string } | null;
      compaction: { status: 'running'; startedAt?: number } | null;
    }>({
      turns: [runningAssistant, injectedSteerTurn, unreadSteer],
      working: true,
      pendingCompaction: { promptId: 'c1', instruction: 'keep key decisions' },
      compaction: null,
    });
    app = createApp({
      render: () => h(ChatPane, {
        sessionId: 's1',
        queued,
        working: state.value.working,
        turnActive: state.value.working,
        turns: state.value.turns,
        pendingCompaction: state.value.pendingCompaction,
        compaction: state.value.compaction,
      }),
    });
    app.use(createKimiI18n({ locale: 'en' }));
    app.provide(IconResolverKey, iconStub);
    app.mount(host);
    await nextTick();

    const following = (a: HTMLElement, b: HTMLElement) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    const scheduled = host.querySelector<HTMLElement>('[data-testid="scheduled-compaction-bar"]')!;
    expect(scheduled.textContent).toContain(msg('composer.compactScheduled'));
    expect(scheduled.textContent).toContain('keep key decisions');
    const injectedEl = host.querySelector<HTMLElement>('[data-turn-id="u-injected"]')!;
    const unreadEl = host.querySelector<HTMLElement>('[data-turn-id="u-steer"]')!;
    const workingEl = host.querySelector<HTMLElement>('.sending-placeholder')!;
    const queueEl = host.querySelector<HTMLElement>('.q-stack')!;
    expect(following(injectedEl, scheduled)).toBe(true);
    expect(following(scheduled, unreadEl)).toBe(true);
    expect(following(scheduled, workingEl)).toBe(true);
    expect(following(scheduled, queueEl)).toBe(true);

    getByRole(scheduled, 'button', { name: msg('composer.cancelScheduledCompact') }).click();
    expect(cancelScheduledCompaction).toHaveBeenCalledTimes(1);

    state.value = { turns: [runningAssistant, injectedSteerTurn, unreadSteer], working: false, pendingCompaction: null, compaction: { status: 'running', startedAt: Date.now() } };
    await nextTick();
    expect(host.querySelector('[data-testid="scheduled-compaction-bar"]')).toBeNull();
    expect(host.querySelector('.sending-placeholder')).toBeNull();
    const compacting = host.querySelector<HTMLElement>('[data-testid="live-compaction-bar"]')!;
    expect(compacting.textContent).toContain(msg('conversation.compacting'));
    expect(following(compacting, host.querySelector<HTMLElement>('[data-turn-id="u-steer"]')!)).toBe(true);
    expect(following(compacting, host.querySelector<HTMLElement>('.q-stack')!)).toBe(true);

    const settled = turn({ id: 'c1', role: 'compaction', no: 5, text: '', compaction: { trigger: 'manual', tokensBefore: 55600, tokensAfter: 36100 } });
    state.value = { turns: [runningAssistant, injectedSteerTurn, settled, { ...unreadSteer, steerPhase: 'injected' }], working: true, pendingCompaction: null, compaction: null };
    await nextTick();
    expect(host.querySelector('[data-testid="live-compaction-bar"]')).toBeNull();
    const divider = host.querySelector<HTMLElement>('.compact-divider--compacted')!;
    expect(divider.textContent).toContain(msg('conversation.compactedPlain'));
    expect(following(divider, host.querySelector<HTMLElement>('[data-turn-id="u-steer"]')!)).toBe(true);
  });
});

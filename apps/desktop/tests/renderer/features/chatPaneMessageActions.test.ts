// @vitest-environment jsdom
import { nextTick } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/renderer/markdown', async () => {
  const vue = await import('vue');
  return {
    Markdown: vue.defineComponent({
      props: ['text'],
      setup: (props) => () => vue.h('div', String(props.text ?? '')),
    }),
    createHistoryImageCache: () => ({}),
    HistoryImageCacheKey: Symbol('historyImageCache'),
  };
});

vi.mock('../../../src/renderer/client/stores', async (importOriginal) => {
  const vue = await import('vue');
  return {
    ...(await importOriginal<typeof import('../../../src/renderer/client/stores')>()),
    configStore: () => vue.reactive({ experimentalFlags: vue.ref({}) }),
    warningsStore: () => vue.reactive({ pushWarning: vi.fn() }),
  };
});
vi.mock('../../../src/renderer/client/composables', async (importOriginal) => {
  const vue = await import('vue');
  return {
    ...(await importOriginal<typeof import('../../../src/renderer/client/composables')>()),
    useWorkspaceFiles: () => ({ resolveImageUrl: (src: string) => src }),
    useActiveSkills: () => ({ skills: vue.ref([]) }),
    usePromptPipeline: () => ({ unqueue: vi.fn(), cancelScheduledCompaction: vi.fn() }),
  };
});
vi.mock('../../../src/renderer/client/client', async () => {
  const vue = await import('vue');
  return {
    useKimiWebClient: () => ({
      activeSessionId: vue.ref(null),
    }),
    getClientApi: () => ({}),
  };
});

import type { ChatTurn } from '../../../src/renderer/core/client/types';
import ChatPane from '../../../src/renderer/features/chat/ChatPane.vue';
import { cleanup, getByRole, getByText, msg, render, settle } from './helpers/dom';

const writeText = vi.fn<(text: string) => Promise<void>>();

const turn = (over: Partial<ChatTurn>): ChatTurn => ({ id: 't', role: 'user', no: 1, text: '', ...over }) as ChatTurn;

const conversation = [
  turn({ id: 'u1', no: 1, text: 'Which port does the server use?', createdAt: '2026-01-01T00:00:00.000Z' }),
  turn({
    id: 'a1',
    role: 'assistant',
    no: 2,
    text: 'It listens on 8080.',
    blocks: [{ kind: 'text', text: 'It listens on 8080.', final: true }],
  }),
  turn({ id: 'u2', no: 3, text: 'Change it to 9090', createdAt: '2026-01-01T00:01:00.000Z' }),
  turn({ id: 'a2', role: 'assistant', no: 4, text: 'Changed.', blocks: [{ kind: 'text', text: 'Changed.', final: true }] }),
];

beforeEach(() => {
  writeText.mockReset().mockResolvedValue();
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
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
});

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(navigator, 'clipboard');
  vi.unstubAllGlobals();
});

describe('copying from a conversation', () => {
  const copyButtonOf = (host: HTMLElement, text: string): HTMLElement => {
    const row = getByText(host, text).closest<HTMLElement>('.u-turn, .a-msg');
    if (row === null) throw new Error(`No message ${text}`);
    return getByRole(row, 'button', { name: msg('filePreview.copy') });
  };

  it('copies the message whose copy button was clicked', async () => {
    const { host } = render(ChatPane, { turns: conversation });
    await settle();

    copyButtonOf(host, 'Which port does the server use?').click();
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledExactlyOnceWith('Which port does the server use?'));
    copyButtonOf(host, 'Change it to 9090').click();
    await vi.waitFor(() => expect(writeText).toHaveBeenLastCalledWith('Change it to 9090'));
  });

  it('copies the reply whose copy button was clicked', async () => {
    const { host } = render(ChatPane, { turns: conversation });
    await settle();

    copyButtonOf(host, 'Changed.').click();
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledExactlyOnceWith('Changed.'));
    copyButtonOf(host, 'It listens on 8080.').click();
    await vi.waitFor(() => expect(writeText).toHaveBeenLastCalledWith('It listens on 8080.'));
  });

  it('copies both sides of the conversation in order and reports whether it worked', async () => {
    let pane: { copyConversation: (done: (ok: boolean) => void) => void } | null = null;
    render(ChatPane, {
      turns: conversation,
      ref: (value: unknown) => {
        pane = value as typeof pane;
      },
    });
    await settle();
    const done = vi.fn<(ok: boolean) => void>();

    pane!.copyConversation(done);
    await vi.waitFor(() => expect(done).toHaveBeenLastCalledWith(true));
    expect(writeText).toHaveBeenCalledExactlyOnceWith(
      [
        '**User**\n\nWhich port does the server use?',
        '**Assistant**\n\nIt listens on 8080.',
        '**User**\n\nChange it to 9090',
        '**Assistant**\n\nChanged.',
      ].join('\n\n---\n\n'),
    );

    writeText.mockRejectedValue(new Error('Clipboard is blocked'));
    pane!.copyConversation(done);
    await vi.waitFor(() => expect(done).toHaveBeenLastCalledWith(false));
  });
});

describe('dragging a queued message', () => {
  const ROW_HEIGHT = 40;
  const texts = ['First', 'Second', 'Third', 'Fourth'];
  const onReorderQueue = vi.fn<(payload: { from: number; to: number }) => void>();
  let host: HTMLElement;

  const rowOf = (text: string): HTMLElement => {
    const row = getByText(host, text).closest<HTMLElement>('.q-turn');
    if (row === null) throw new Error(`No queued message ${text}`);
    return row;
  };
  const fire = (target: Element, type: string, clientY = 0): void => {
    target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientY }));
  };
  const drag = async (moved: string, target: string, half: 'upper' | 'lower'): Promise<void> => {
    fire(rowOf(moved).querySelector('[draggable="true"]')!, 'dragstart');
    fire(rowOf(target), 'dragover', texts.indexOf(target) * ROW_HEIGHT + (half === 'upper' ? 5 : 35));
    fire(rowOf(target), 'drop');
    await nextTick();
  };

  beforeEach(async () => {
    onReorderQueue.mockReset();
    host = render(ChatPane, {
      turns: [],
      queued: texts.map((text) => ({ id: text, text, attachmentCount: 0 })),
      onReorderQueue,
    }).host;
    await settle();
    texts.forEach((text, index) => {
      rowOf(text).getBoundingClientRect = () => new DOMRect(0, index * ROW_HEIGHT, 300, ROW_HEIGHT);
    });
  });

  it.each([
    ['Fourth', 'First', 'upper', { from: 3, to: 0 }],
    ['Fourth', 'First', 'lower', { from: 3, to: 1 }],
    ['First', 'Third', 'upper', { from: 0, to: 1 }],
    ['First', 'Third', 'lower', { from: 0, to: 2 }],
    ['First', 'Fourth', 'lower', { from: 0, to: 3 }],
  ] as const)('puts %s where it was dropped on %s (%s half)', async (moved, target, half, expected) => {
    await drag(moved, target, half);
    expect(onReorderQueue).toHaveBeenCalledExactlyOnceWith(expected);
  });

  it('leaves the queue alone when a message is dropped back where it was', async () => {
    await drag('Second', 'Second', 'lower');
    await drag('Second', 'First', 'lower');
    await drag('Second', 'Third', 'upper');
    expect(onReorderQueue).not.toHaveBeenCalled();
  });
});

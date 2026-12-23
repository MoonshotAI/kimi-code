// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ flags: {} as Record<string, boolean> }));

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
    configStore: () => vue.reactive({ experimentalFlags: vue.ref(state.flags) }),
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
import { cleanup, getByText, queryByText, render, settle } from './helpers/dom';

const update = (id: string, title: string, message: string) => ({
  kind: 'tool',
  tool: { id, name: 'NotifyUser', arg: JSON.stringify({ title, message }), status: 'ok', output: ['Update posted.'] },
});

const conversation = [
  { id: 'u1', role: 'user', no: 1, text: 'Fix the login bug' },
  {
    id: 'a1',
    role: 'assistant',
    no: 2,
    text: '',
    blocks: [update('n1', 'Reproduced', 'The token expires early.'), update('n2', 'Root cause found', 'Two refreshes reuse one token.')],
  },
] as unknown as ChatTurn[];

beforeEach(() => {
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
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('shows progress updates in the conversation and keeps only the latest one open', async () => {
  state.flags = { notify_user: true };
  const { host } = render(ChatPane, { turns: conversation });
  await settle();

  const rowOf = (title: string) => getByText(host, title).closest('.tool-line')!;
  expect(rowOf('Root cause found').classList.contains('open')).toBe(true);
  expect(rowOf('Root cause found').textContent).toContain('Two refreshes reuse one token.');
  expect(rowOf('Reproduced').classList.contains('open')).toBe(false);
});

it('shows no progress updates in the conversation while the experiment is off', async () => {
  state.flags = {};
  const { host } = render(ChatPane, { turns: conversation });
  await settle();

  expect(queryByText(host, 'Reproduced')).toBeNull();
  expect(queryByText(host, 'Root cause found')).toBeNull();
});

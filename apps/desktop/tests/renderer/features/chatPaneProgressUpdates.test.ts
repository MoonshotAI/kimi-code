// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('../../../src/renderer/markdown/lib/markdownWorkers', () => ({ ensureMarkdownWorkers: () => {} }));

import { initClientApi, resetClientApi } from '../../../src/renderer/client/client';
import { configStore } from '../../../src/renderer/client/stores';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing';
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

async function startWith(experimentalFlags: Record<string, boolean>): Promise<void> {
  const meta = await createFakeKimiWebApi().getMeta();
  initClientApi(createFakeKimiWebApi({ getMeta: async () => ({ ...meta, experimentalFlags }) }));
  await configStore().refreshServerMeta();
}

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
  resetClientApi();
  vi.unstubAllGlobals();
});

it('shows progress updates in the conversation and keeps only the latest one open', async () => {
  await startWith({ notify_user: true });
  const { host } = render(ChatPane, { turns: conversation });
  await settle();

  const rowOf = (title: string) => getByText(host, title).closest('.tool-line')!;
  expect(rowOf('Root cause found').classList.contains('open')).toBe(true);
  expect(rowOf('Root cause found').textContent).toContain('Two refreshes reuse one token.');
  expect(rowOf('Reproduced').classList.contains('open')).toBe(false);
});

it('shows no progress updates in the conversation while the experiment is off', async () => {
  await startWith({});
  const { host } = render(ChatPane, { turns: conversation });
  await settle();

  expect(queryByText(host, 'Reproduced')).toBeNull();
  expect(queryByText(host, 'Root cause found')).toBeNull();
});

// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/renderer/markdown', async () => {
  const vue = await import('vue');
  return {
    Markdown: vue.defineComponent({
      props: ['text', 'streaming'],
      setup: (props) => () =>
        vue.h('div', { class: 'md-stub', 'data-streaming': String(props.streaming === true) }, String(props.text ?? '')),
    }),
    createHistoryImageCache: () => ({}),
    HistoryImageCacheKey: Symbol('historyImageCache'),
  };
});

vi.mock('../../../src/renderer/client/client', async () => {
  const vue = await import('vue');
  return {
    useKimiWebClient: () => ({
      experimentalFlags: vue.ref({}),
      activeSessionId: vue.ref(null),
      resolveImageUrl: (src: string) => src,
      skills: vue.ref([]),
      notify: vi.fn(),
      unqueue: vi.fn(),
      cancelScheduledCompaction: vi.fn(),
    }),
    getClientApi: () => ({}),
  };
});

import type { ChatTurn } from '../../../src/renderer/core/client/types';
import ChatPane from '../../../src/renderer/features/chat/ChatPane.vue';
import { cleanup, render, settle } from './helpers/dom';

const FULL = 'Welcome to **Launch**. What would you like to tackle first?';

function welcome(text: string, streaming: boolean): ChatTurn {
  return {
    id: 'welcome',
    role: 'assistant',
    no: 1,
    text,
    createdAt: '2026-01-01T00:00:00.000Z',
    daemonTurnState: 'completed',
    blocks: [{ kind: 'text', text, ...(streaming ? { streaming: true } : { final: true }) }],
  } as ChatTurn;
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
  vi.unstubAllGlobals();
});

describe('ChatPane reveal turn', () => {
  it('streams a revealed settled turn without an active turn and hides its footer', async () => {
    const { host } = render(ChatPane, { turns: [welcome('Welcome to', true)], revealTurnId: 'welcome', turnActive: false });
    await settle();

    expect(host.querySelector('.md-stub')?.getAttribute('data-streaming')).toBe('true');
    expect(host.querySelector('.a-msg-ft')).toBeNull();
  });

  it('renders the same turn settled, with its footer, once the reveal ends', async () => {
    const { host } = render(ChatPane, { turns: [welcome(FULL, false)], revealTurnId: null, turnActive: false });
    await settle();

    expect(host.querySelector('.md-stub')?.getAttribute('data-streaming')).toBe('false');
    expect(host.querySelector('.a-msg-ft')).not.toBeNull();
  });
});

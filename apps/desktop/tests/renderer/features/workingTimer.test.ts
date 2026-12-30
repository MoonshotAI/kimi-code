// @vitest-environment jsdom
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
    useActiveSession: () => ({ activeSessionId: vue.ref(null) }),
  };
});
vi.mock('../../../src/renderer/client/client', async () => ({
  getClientApi: () => ({}),
}));

import type { ChatTurn } from '../../../src/renderer/core/client/types';
import ChatPane from '../../../src/renderer/features/chat/ChatPane.vue';
import { cleanup, render, settle } from './helpers/dom';

const START = Date.parse('2026-01-01T00:00:00.000Z');

describe('ChatPane unified working timer', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(START);
    vi.stubGlobal('ResizeObserver', class {
      observe() {}
      unobserve() {}
      disconnect() {}
    });
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: false,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('renders elapsed working time in seconds format with secondsDisplay always and keeps stable status label', async () => {
    const turns = [
      {
        id: 'u1',
        role: 'user',
        no: 1,
        text: 'Run it',
        createdAt: '2026-01-01T00:00:00.000Z',
      } as unknown as ChatTurn,
      {
        id: 'a1',
        role: 'assistant',
        no: 2,
        text: '',
        createdAt: '2026-01-01T00:00:00.000Z',
        blocks: [],
      } as unknown as ChatTurn,
    ];
    const { host } = render(ChatPane, () => ({ turns, working: true }), { locale: 'en' });
    await settle();
    expect(host.querySelector('.working-indicator')?.textContent).not.toContain('0s');

    await vi.advanceTimersByTimeAsync(12_000);
    await settle();
    const indicator = host.querySelector<HTMLElement>('.working-indicator')!;
    expect(indicator).not.toBeNull();
    expect(indicator.textContent).toContain('12s');
    const statusLabel = indicator.getAttribute('aria-label') ?? '';
    expect(statusLabel.includes('12')).toBe(false);
  });
});

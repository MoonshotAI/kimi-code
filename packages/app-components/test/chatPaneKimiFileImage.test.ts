// @vitest-environment jsdom
import { createApp, h, type App } from 'vue';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const resolveImageUrlMock = vi.fn(async (src: string, _options?: { sessionId?: string }) => src);

vi.mock('@moonshot-ai/app-markdown', async () => {
  const vue = await import('vue');
  return {
    Markdown: vue.defineComponent({
      name: 'Markdown',
      props: ['text', 'resolveImage'],
      setup(props) {
        const resolved = vue.ref('');
        vue.watch(
          () => [props.text, props.resolveImage] as const,
          async ([text, resolveImage]) => {
            const match = /!\[[^\]]*\]\(([^)]+)\)/.exec(String(text ?? ''));
            if (!match || typeof resolveImage !== 'function') return;
            resolved.value = await resolveImage(match[1]!);
          },
          { immediate: true },
        );
        return () => vue.h('img', { class: 'test-md-img', src: resolved.value });
      },
    }),
    createHistoryImageCache: () => ({}),
    HistoryImageCacheKey: Symbol('historyImageCache'),
  };
});

vi.mock('@moonshot-ai/app-client/client', async () => {
  const vue = await import('vue');
  return {
    useKimiWebClient: () => ({
      experimentalFlags: vue.ref({}),
      activeSessionId: vue.ref('s-active'),
      resolveImageUrl: resolveImageUrlMock,
      skills: vue.ref([]),
      notify: vi.fn(),
      detachTask: vi.fn(),
      unqueue: vi.fn(),
    }),
    getClientApi: () => ({}),
    t: (key: string) => key,
  };
});

import { createKimiI18n } from '@moonshot-ai/app-i18n';
import type { ChatTurn } from '@moonshot-ai/app-core/client/types';
import ChatPane from '../src/chat/ChatPane.vue';

let app: App | null = null;
let host: HTMLDivElement;

beforeEach(() => {
  resolveImageUrlMock.mockReset();
  resolveImageUrlMock.mockImplementation(async () => 'data:image/png;base64,QUJD');
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  host = document.createElement('div');
  document.body.append(host);
});

afterEach(() => {
  app?.unmount();
  app = null;
  host.remove();
});

it('resolves assistant markdown kimi-file images against the turn sessionId', async () => {
  const turns = [
    {
      id: 'a1',
      sessionId: 's-owner',
      role: 'assistant',
      no: 1,
      text: '![Screenshot](kimi-file://f_mcp_abc123)',
    },
  ] as unknown as ChatTurn[];

  app = createApp({ render: () => h(ChatPane, { turns, sessionId: 's-pane', cwd: '/repo' }) });
  app.use(createKimiI18n({ locale: 'en' }));
  app.mount(host);

  await vi.waitFor(() => {
    expect(resolveImageUrlMock).toHaveBeenCalledWith('kimi-file://f_mcp_abc123', { sessionId: 's-owner' });
    expect(host.querySelector<HTMLImageElement>('.test-md-img')?.getAttribute('src')).toBe(
      'data:image/png;base64,QUJD',
    );
  });
});

it('falls back to the ChatPane sessionId when a turn omits sessionId', async () => {
  const turns = [
    {
      id: 'a2',
      role: 'assistant',
      no: 1,
      text: '![Screenshot](kimi-file://f_mcp_def456)',
    },
  ] as unknown as ChatTurn[];

  app = createApp({ render: () => h(ChatPane, { turns, sessionId: 's-pane', cwd: '/repo' }) });
  app.use(createKimiI18n({ locale: 'en' }));
  app.mount(host);

  await vi.waitFor(() => {
    expect(resolveImageUrlMock).toHaveBeenCalledWith('kimi-file://f_mcp_def456', { sessionId: 's-pane' });
  });
});

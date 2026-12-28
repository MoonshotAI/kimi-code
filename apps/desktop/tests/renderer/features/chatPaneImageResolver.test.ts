// @vitest-environment jsdom
import { createApp, h, nextTick, ref, type App } from 'vue';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const markdownResolvers: ((src: string) => Promise<string>)[] = [];
const injectedImageCaches: Array<import('../../../src/renderer/markdown/lib/historyImages').HistoryImageCache | undefined> = [];
const resolveImageUrl = vi.fn(async (src: string) => `data:image/png;base64,${src}`);

vi.mock('../../../src/renderer/markdown', async () => {
  const vue = await import('vue');
  const historyImages = await import('../../../src/renderer/markdown/lib/historyImages');
  return {
    Markdown: vue.defineComponent({
      name: 'Markdown',
      props: ['text', 'resolveImage'],
      setup: (props) => {
        injectedImageCaches.push(vue.inject(historyImages.HistoryImageCacheKey, undefined));
        return () => {
          markdownResolvers.push(props.resolveImage as (src: string) => Promise<string>);
          return vue.h('div', { class: 'msg' }, String(props.text ?? ''));
        };
      },
    }),
    createHistoryImageCache: historyImages.createHistoryImageCache,
    HistoryImageCacheKey: historyImages.HistoryImageCacheKey,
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
    useWorkspaceFiles: () => ({ resolveImageUrl }),
    useActiveSkills: () => ({ skills: vue.ref([]) }),
    usePromptPipeline: () => ({ unqueue: vi.fn() }),
    useActiveSession: () => ({ activeSessionId: vue.ref(null) }),
  };
});
vi.mock('../../../src/renderer/client/client', async () => {
  return {
    getClientApi: () => ({}),
    t: (key: string) => key,
  };
});

import { createKimiI18n } from '../../../src/renderer/i18n';
import { createImageObjectUrl, releaseImageObjectUrl } from '../../../src/renderer/core/lib';
import type { ChatTurn, ToolCall } from '../../../src/renderer/core/client/types';
import ChatPane from '../../../src/renderer/features/chat/ChatPane.vue';

const read = (id: string, path: string): ToolCall => ({ id, name: 'ReadMediaFile', arg: JSON.stringify({ path }), status: 'ok', output: ['done'] });

function conversation(text: string, tools: ToolCall[] = []): ChatTurn[] {
  return [
    { id: 'u1', sessionId: 's1', role: 'user', no: 1, text: 'Question' },
    {
      id: 'a1', sessionId: 's1', role: 'assistant', no: 1, daemonTurnId: 1, daemonTurnState: 'running', text,
      tools: tools.length > 0 ? tools : undefined,
      blocks: [{ kind: 'text', text }],
    },
  ] as unknown as ChatTurn[];
}

const turns = ref<ChatTurn[]>([]);

let app: App | null = null;
let host: HTMLDivElement;

function mount(initial: ChatTurn[]): void {
  turns.value = initial;
  app = createApp({ render: () => h(ChatPane, { turns: turns.value, sessionId: 's1', cwd: '/repo', windowHistory: false }) });
  app.use(createKimiI18n({ locale: 'en' }));
  app.mount(host);
}

function latestResolver(): (src: string) => Promise<string> {
  const resolver = markdownResolvers.at(-1);
  expect(resolver).toBeTypeOf('function');
  return resolver!;
}

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe(): void {} unobserve(): void {} disconnect(): void {} });
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  markdownResolvers.length = 0;
  injectedImageCaches.length = 0;
  resolveImageUrl.mockClear();
  host = document.createElement('div');
  document.body.append(host);
});

afterEach(() => {
  app?.unmount();
  app = null;
  host.remove();
});

it('keeps the markdown image resolver stable while the streaming turn is re-projected', async () => {
  const shot = read('t1', '/repo/.tmp/shot.png');
  mount(conversation('![shot](/repo/.tmp/shot.png)', [shot]));
  await nextTick();
  const first = latestResolver();

  turns.value = conversation('![shot](/repo/.tmp/shot.png)\n\nStill streaming', [shot]);
  await nextTick();
  turns.value = conversation('![shot](/repo/.tmp/shot.png)\n\nStill streaming more text', [{ ...shot }]);
  await nextTick();

  expect(markdownResolvers.length).toBeGreaterThan(1);
  expect(latestResolver()).toBe(first);
});

it('keeps the image resolver when a new text block adds no new file path', async () => {
  const shot = read('t1', '/repo/.tmp/shot.png');
  mount(conversation('![shot](/repo/.tmp/shot.png)', [shot]));
  await nextTick();
  const first = latestResolver();

  const next = conversation('![shot](/repo/.tmp/shot.png)', [shot]);
  const assistant = next[1] as ChatTurn & { blocks: unknown[] };
  assistant.blocks = [...assistant.blocks, { kind: 'text', text: 'Next paragraph' }];
  turns.value = next;
  await nextTick();

  expect(latestResolver()).toBe(first);
});

it.each([
  ['a write to an already indexed path', (status: ToolCall['status']): ToolCall => ({ id: 't2', name: 'Write', arg: JSON.stringify({ path: '/repo/.tmp/shot.png', content: '<svg/>' }), status })],
  ['a shell command without a path argument', (status: ToolCall['status']): ToolCall => ({ id: 't2', name: 'Bash', arg: JSON.stringify({ command: 'node shot.mjs' }), status })],
])('refreshes the image resolver when %s finishes', async (_label, tool) => {
  const shot = read('t1', '/repo/.tmp/shot.png');
  mount(conversation('![shot](/repo/.tmp/shot.png)', [shot, tool('running')]));
  await nextTick();
  const running = latestResolver();

  turns.value = conversation('![shot](/repo/.tmp/shot.png)', [shot, tool('ok')]);
  await nextTick();

  expect(latestResolver()).not.toBe(running);
});

it('refreshes the image resolver once a tool adds a new file path to the turn', async () => {
  mount(conversation('![shot](shot.png)'));
  await nextTick();
  const before = latestResolver();

  turns.value = conversation('![shot](shot.png)', [read('t1', '/elsewhere/out/shot.png')]);
  await nextTick();
  const after = latestResolver();

  expect(after).not.toBe(before);
  await after('shot.png');
  expect(resolveImageUrl).toHaveBeenLastCalledWith('/elsewhere/out/shot.png');
});

it('clears cached blob images on session switch and disposes them on unmount', async () => {
  let seq = 0;
  const revoke = vi.fn();
  vi.stubGlobal('URL', Object.assign(class extends URL {}, {
    createObjectURL: () => `blob:chat-pane-${++seq}`,
    revokeObjectURL: revoke,
  }));
  try {
    const sessionId = ref('s1');
    turns.value = conversation('![shot](shot.png)');
    app = createApp({
      render: () => h(ChatPane, { turns: turns.value, sessionId: sessionId.value, cwd: '/repo', windowHistory: true }),
    });
    app.use(createKimiI18n({ locale: 'en' }));
    app.mount(host);
    await nextTick();

    const cache = injectedImageCaches.at(-1);
    expect(cache).toBeDefined();

    const first = createImageObjectUrl(new Blob(['one'], { type: 'image/png' }));
    cache!.set({}, 'turn-1', new Map([['shot.png', first]]));
    releaseImageObjectUrl(first);
    expect(revoke).not.toHaveBeenCalled();

    sessionId.value = 's2';
    await nextTick();
    expect(revoke).toHaveBeenCalledExactlyOnceWith(first);

    const second = createImageObjectUrl(new Blob(['two'], { type: 'image/png' }));
    cache!.set({}, 'turn-2', new Map([['shot2.png', second]]));
    releaseImageObjectUrl(second);
    expect(revoke).toHaveBeenCalledTimes(1);

    app.unmount();
    app = null;
    expect(revoke).toHaveBeenCalledWith(second);
  } finally {
    vi.unstubAllGlobals();
  }
});

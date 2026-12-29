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
import { DaemonApiError, type KimiWebApi } from '../../../src/renderer/core/api';
import { createImageObjectUrl, releaseImageObjectUrl } from '../../../src/renderer/core/lib';
import type { ChatTurn, ToolCall } from '../../../src/renderer/core/client/types';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';
import { clearImageBlobCache, useWorkspaceFiles } from '../../../src/renderer/client/composables/useWorkspaceFiles';
import { sessionsStore } from '../../../src/renderer/client/stores/sessions';
import { imageResolverToken } from '../../../src/renderer/markdown/lib/historyImages';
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
  resolveImageUrl.mockReset();
  resolveImageUrl.mockImplementation(async (src: string) => `data:image/png;base64,${src}`);
  host = document.createElement('div');
  document.body.append(host);
});

afterEach(() => {
  app?.unmount();
  app = null;
  clearImageBlobCache();
  resetClientApi();
  sessionsStore().setSessions([]);
  sessionsStore().setActiveSessionId(undefined);
  host.remove();
  vi.unstubAllGlobals();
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

it('rotates the resolver token on tool completion so offscreen turns miss stale history image cache', async () => {
  const shot = read('t1', '/repo/.tmp/shot.png');
  const write = (status: ToolCall['status']): ToolCall => ({
    id: 't2',
    name: 'Write',
    arg: JSON.stringify({ path: '/repo/.tmp/shot.png', content: '<svg/>' }),
    status,
  });
  mount(conversation('![shot](/repo/.tmp/shot.png)', [shot, write('running')]));
  await nextTick();
  const before = latestResolver();
  const beforeToken = imageResolverToken(before);
  expect(beforeToken).toBeDefined();

  turns.value = conversation('![shot](/repo/.tmp/shot.png)', [shot, write('ok')]);
  await nextTick();
  const after = latestResolver();
  const afterToken = imageResolverToken(after);

  expect(afterToken).toBeDefined();
  expect(afterToken).not.toBe(beforeToken);
});

it('invalidates cached >10 MiB blobs when Write or Bash completes and when switching or unmounting sessions', async () => {
  let seq = 0;
  let version = 0;
  const revoke = vi.fn();
  vi.stubGlobal('URL', Object.assign(class extends URL {}, {
    createObjectURL: () => `blob:stream-${++seq}`,
    revokeObjectURL: revoke,
  }));
  const apiMock = {
    readFile: vi.fn().mockRejectedValue(new DaemonApiError({ code: 41302, msg: 'too large', requestId: 'r1' })),
    downloadSessionFile: vi.fn(async () => new Blob([`image-v${++version}`], { type: 'image/png' })),
  };
  initClientApi(createFakeKimiWebApi(apiMock as unknown as KimiWebApi));
  sessionsStore().setSessions([
    { id: 's1', cwd: '/repo' } as never,
    { id: 's2', cwd: '/repo' } as never,
  ]);
  sessionsStore().setActiveSessionId('s1');
  const realFiles = useWorkspaceFiles();
  resolveImageUrl.mockImplementation((src: string) => realFiles.resolveImageUrl(src));

  const shot = read('t1', '/repo/.tmp/chart.png');
  const bash = (status: ToolCall['status']): ToolCall => ({
    id: 't2',
    name: 'Bash',
    arg: JSON.stringify({ command: 'python make_chart.py' }),
    status,
  });
  const sessionId = ref('s1');
  turns.value = conversation('![chart](/repo/.tmp/chart.png)', [shot, bash('running')]);
  app = createApp({
    render: () => h(ChatPane, { turns: turns.value, sessionId: sessionId.value, cwd: '/repo', windowHistory: true }),
  });
  app.use(createKimiI18n({ locale: 'en' }));
  app.mount(host);
  await nextTick();

  const firstUrl = await latestResolver()('/repo/.tmp/chart.png');
  expect(firstUrl).toBe('blob:stream-1');
  expect(await latestResolver()('/repo/.tmp/chart.png')).toBe('blob:stream-1');
  expect(apiMock.downloadSessionFile).toHaveBeenCalledTimes(1);

  turns.value = conversation('![chart](/repo/.tmp/chart.png)', [shot, bash('ok')]);
  await nextTick();
  expect(revoke).toHaveBeenCalledWith(firstUrl);

  const secondUrl = await latestResolver()('/repo/.tmp/chart.png');
  expect(secondUrl).toBe('blob:stream-2');
  expect(apiMock.downloadSessionFile).toHaveBeenCalledTimes(2);

  turns.value = [
    ...turns.value,
    {
      id: 'a2',
      sessionId: 's1',
      role: 'assistant',
      no: 2,
      daemonTurnId: 2,
      daemonTurnState: 'done',
      text: '![chart](/repo/.tmp/chart.png)',
      tools: [{ id: 't3', name: 'Write', arg: JSON.stringify({ path: '/repo/.tmp/chart.png' }), status: 'ok' }],
      blocks: [{ kind: 'text', text: '![chart](/repo/.tmp/chart.png)' }],
    } as unknown as ChatTurn,
  ];
  await nextTick();
  expect(revoke).toHaveBeenCalledWith(secondUrl);

  const thirdUrl = await latestResolver()('/repo/.tmp/chart.png');
  expect(thirdUrl).toBe('blob:stream-3');
  expect(apiMock.downloadSessionFile).toHaveBeenCalledTimes(3);

  sessionId.value = 's2';
  sessionsStore().setActiveSessionId('s2');
  await nextTick();
  expect(revoke).toHaveBeenCalledWith(thirdUrl);

  const s2Url = await realFiles.resolveImageUrl('.tmp/chart.png');
  expect(s2Url).toBe('blob:stream-4');

  app.unmount();
  app = null;
  expect(revoke).toHaveBeenCalledWith(s2Url);
});

it('skips blob invalidation on initial hydration, prepended older turns, and read-only tools, while invalidating on cwd change', async () => {
  let seq = 0;
  let version = 0;
  const revoke = vi.fn();
  vi.stubGlobal('URL', Object.assign(class extends URL {}, {
    createObjectURL: () => `blob:guard-${++seq}`,
    revokeObjectURL: revoke,
  }));
  const apiMock = {
    readFile: vi.fn().mockRejectedValue(new DaemonApiError({ code: 41302, msg: 'too large', requestId: 'r1' })),
    downloadSessionFile: vi.fn(async () => new Blob([`v${++version}`], { type: 'image/png' })),
  };
  initClientApi(createFakeKimiWebApi(apiMock as unknown as KimiWebApi));
  sessionsStore().setSessions([{ id: 's1', cwd: '/repo-a' } as never]);
  sessionsStore().setActiveSessionId('s1');
  const realFiles = useWorkspaceFiles();
  resolveImageUrl.mockImplementation((src: string) => realFiles.resolveImageUrl(src));

  const cachedBeforeHydration = await realFiles.resolveImageUrl('.tmp/chart.png');
  expect(cachedBeforeHydration).toBe('blob:guard-1');

  const cwd = ref('/repo-a');
  turns.value = [];
  app = createApp({
    render: () => h(ChatPane, { turns: turns.value, sessionId: 's1', cwd: cwd.value, windowHistory: true }),
  });
  app.use(createKimiI18n({ locale: 'en' }));
  app.mount(host);
  await nextTick();

  const initialHistory: ChatTurn[] = [
    {
      id: 'a2',
      sessionId: 's1',
      role: 'assistant',
      no: 2,
      daemonTurnId: 2,
      daemonTurnState: 'done',
      text: '![chart](/repo-a/.tmp/chart.png)',
      tools: [
        { id: 't1', name: 'Bash', arg: JSON.stringify({ command: 'echo ok' }), status: 'ok' },
        { id: 't2', name: 'ReadMediaFile', arg: JSON.stringify({ path: '/repo-a/.tmp/chart.png' }), status: 'running' },
      ],
      blocks: [{ kind: 'text', text: '![chart](/repo-a/.tmp/chart.png)' }],
    } as unknown as ChatTurn,
  ];
  turns.value = initialHistory;
  await nextTick();
  expect(revoke).not.toHaveBeenCalled();

  turns.value = [
    {
      id: 'a1',
      sessionId: 's1',
      role: 'assistant',
      no: 1,
      daemonTurnId: 1,
      daemonTurnState: 'done',
      text: 'Older turn',
      tools: [{ id: 't0', name: 'Write', arg: JSON.stringify({ path: '/repo-a/.tmp/chart.png' }), status: 'ok' }],
      blocks: [{ kind: 'text', text: 'Older turn' }],
    } as unknown as ChatTurn,
    ...initialHistory,
  ];
  await nextTick();
  expect(revoke).not.toHaveBeenCalled();

  turns.value = [
    turns.value[0]!,
    {
      ...initialHistory[0]!,
      tools: [
        { id: 't1', name: 'Bash', arg: JSON.stringify({ command: 'echo ok' }), status: 'ok' },
        { id: 't2', name: 'ReadMediaFile', arg: JSON.stringify({ path: '/repo-a/.tmp/chart.png' }), status: 'ok' },
      ],
    } as unknown as ChatTurn,
  ];
  await nextTick();
  expect(revoke).not.toHaveBeenCalled();

  cwd.value = '/repo-b';
  sessionsStore().setSessions([{ id: 's1', cwd: '/repo-b' } as never]);
  await nextTick();
  expect(revoke).toHaveBeenCalledExactlyOnceWith(cachedBeforeHydration);

  const newCwdBlob = await realFiles.resolveImageUrl('.tmp/chart.png');
  expect(newCwdBlob).toBe('blob:guard-2');

  const beforeRotate = latestResolver();
  turns.value = [
    turns.value[0]!,
    {
      ...turns.value[1]!,
      tools: [
        { id: 't1', name: 'Bash', arg: JSON.stringify({ command: 'echo ok' }), status: 'ok' },
        { id: 't2', name: 'ReadMediaFile', arg: JSON.stringify({ path: '/repo-b/.tmp/chart.png' }), status: 'ok' },
        { id: 't3', name: 'ReadMediaFile', arg: JSON.stringify({ path: '/repo-b/.tmp/extra.png' }), status: 'ok' },
      ],
    } as unknown as ChatTurn,
  ];
  await nextTick();
  expect(latestResolver()).not.toBe(beforeRotate);
  expect(revoke).not.toHaveBeenCalledWith(newCwdBlob);
});

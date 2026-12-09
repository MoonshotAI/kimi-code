// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, shallowRef, type App, type VNode } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import { createKimiI18n } from '@moonshot-ai/app-i18n';
import { IconResolverKey } from '@moonshot-ai/app-ui';
import { getIcon, type IconName } from '@moonshot-ai/app-ui/icons';
import type {
  KimiWebApi,
  ReadRequestOptions,
  SessionContextItemDetail,
  SessionContextItemSummary,
  SessionContextItemsResponse,
} from '@moonshot-ai/app-core/api';
import type { ChatTurn } from '@moonshot-ai/app-core/client/types';
import { initClientApi, resetClientApi } from '@moonshot-ai/app-client/client';
import {
  debugModeLockSource,
  isDebugModeEnabled,
  isTraceEnabled,
  setDebugModeEnabled,
} from '@moonshot-ai/app-client/trace';
import { useDebugContextOverlay } from '@moonshot-ai/app-client/composables';
import { ChatPane } from '@moonshot-ai/app-components';

const getSessionContextItems = vi.fn();
const getSessionContextItem = vi.fn();

const DETAILS: Record<string, SessionContextItemDetail> = {
  system: {
    id: 'system',
    role: 'system',
    tokens: 1500,
    has_media: false,
    parts: [{ kind: 'text', name: 'Identity', text: 'You are Kimi Code.', tokens: 1500 }],
    raw: '# Identity\nYou are Kimi Code.',
  },
  'tool-0': {
    id: 'tool-0',
    role: 'definition',
    name: 'Bash',
    tokens: 300,
    has_media: false,
    parts: [{ kind: 'definition', name: 'Bash', data: { name: 'Bash', parameters: { type: 'object' } } }],
    raw: { name: 'Bash', description: 'Run shell', parameters: { type: 'object' } },
  },
  'message-0': {
    id: 'message-0',
    role: 'reminder',
    name: 'permission_mode',
    sequence: 1,
    tokens: 120,
    has_media: false,
    parts: [{ kind: 'text', text: '<system-reminder>Auto permission mode is active.</system-reminder>' }],
    raw: {
      role: 'user',
      attributes: { origin: { kind: 'injection', variant: 'permission_mode' } },
    },
  },
  'message-1': {
    id: 'message-1',
    role: 'user',
    sequence: 2,
    tokens: 240,
    has_media: false,
    parts: [
      {
        kind: 'text',
        text: 'Hello world\n<skill-loaded name="write-pr" dir="/repo/.agents/skills/write-pr">Follow template</skill-loaded>',
      },
    ],
    raw: {
      role: 'user',
      attributes: { promptId: 'p_1', origin: { kind: 'user' } },
    },
  },
  'message-2-call-0': {
    id: 'message-2-call-0',
    role: 'assistant',
    segment: 'tool_call',
    name: 'Bash',
    sequence: 3,
    tokens: 20,
    has_media: false,
    parts: [{ kind: 'function', name: 'Bash', data: { command: 'ls' } }],
    raw: { type: 'function', id: 'tc_1', name: 'Bash', arguments: '{"command":"ls"}' },
  },
  'message-3': {
    id: 'message-3',
    role: 'tool',
    name: 'Bash',
    sequence: 4,
    tokens: 60,
    has_media: false,
    parts: [{ kind: 'text', text: 'README.md' }],
    raw: {
      role: 'tool',
      toolCallId: 'tc_1',
      attributes: {
        note: '<system-reminder>Output truncated to 100 lines.</system-reminder>',
      },
    },
  },
  'message-4-part-0': {
    id: 'message-4-part-0',
    role: 'assistant',
    segment: 'reply',
    sequence: 5,
    tokens: 25,
    has_media: false,
    parts: [{ kind: 'text', text: 'Listed files.' }],
    raw: { type: 'text', text: 'Listed files.' },
  },
};

function makeResponse(): SessionContextItemsResponse {
  return {
    summary: {
      session_id: 's_inline',
      agent_id: 'main',
      captured_at: 1000,
      model: 'kimi-k2',
      tokens: { used: 2265, max: 128000 },
      groups: [],
    },
    tools: [
      {
        id: 'tool-0',
        role: 'definition',
        name: 'Bash',
        preview: 'Run shell',
        tokens: 300,
        has_media: false,
      },
    ],
    items: [
      {
        id: 'system',
        role: 'system',
        preview: 'You are Kimi Code.',
        tokens: 1500,
        has_media: false,
      },
      {
        id: 'message-0',
        role: 'reminder',
        name: 'permission_mode',
        sequence: 1,
        preview: 'Auto permission mode is active.',
        tokens: 120,
        has_media: false,
      },
      {
        id: 'message-1',
        role: 'user',
        sequence: 2,
        preview: 'Hello world',
        tokens: 240,
        has_media: false,
      },
      {
        id: 'message-2-call-0',
        role: 'assistant',
        segment: 'tool_call',
        name: 'Bash',
        sequence: 3,
        preview: '{"command":"ls"}',
        tokens: 20,
        has_media: false,
      },
      {
        id: 'message-3',
        role: 'tool',
        name: 'Bash',
        sequence: 4,
        preview: 'README.md',
        tokens: 60,
        has_media: false,
      },
      {
        id: 'message-4-part-0',
        role: 'assistant',
        segment: 'reply',
        sequence: 5,
        preview: 'Listed files.',
        tokens: 25,
        has_media: false,
      },
    ],
    total: 6,
    has_more: false,
  };
}

let app: App | undefined;
let host: HTMLDivElement | undefined;

function mountPane(render: () => VNode): HTMLDivElement {
  const target = document.createElement('div');
  document.body.appendChild(target);
  const pinia = createPinia();
  setActivePinia(pinia);
  app = createApp({ render });
  app.use(pinia);
  app.use(createKimiI18n({ locale: 'zh-CN' }));
  app.provide(IconResolverKey, (name: string) => getIcon(name as IconName)?.component);
  app.mount(target);
  host = target;
  return target;
}

function responseWithItems(items: SessionContextItemSummary[]): SessionContextItemsResponse {
  return { ...makeResponse(), items, total: items.length };
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
}

function userPrompt(id: string, sequence: number, text: string): SessionContextItemSummary {
  return { id, role: 'user', sequence, preview: text, tokens: 240, has_media: false };
}

function skillPromptDetail(
  item: SessionContextItemSummary,
  skill: string,
  promptId: string,
): SessionContextItemDetail {
  return {
    ...item,
    parts: [
      {
        kind: 'text',
        text: `${item.preview}\n<skill-loaded name="${skill}" dir="/repo/.agents/skills/${skill}">Follow template</skill-loaded>`,
      },
    ],
    raw: { role: 'user', attributes: { promptId, origin: { kind: 'user' } } },
  };
}

async function changeWhileOverlayHidden(pane: HTMLDivElement, change: () => void): Promise<void> {
  const overlay = useDebugContextOverlay();
  overlay.setDebugContextVisible(false);
  await vi.waitFor(() => expect(pane.querySelector('[data-debug-prelude]')).toBeNull());
  change();
  overlay.setDebugContextVisible(true);
}

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} });
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }),
  });
  setDebugModeEnabled(true);
  useDebugContextOverlay().setDebugContextVisible(true);

  getSessionContextItems.mockReset();
  getSessionContextItems.mockResolvedValue(makeResponse());
  getSessionContextItem.mockReset();
  getSessionContextItem.mockImplementation(async (_sid: string, itemId: string) => DETAILS[itemId]);

  initClientApi({
    getSessionContextItems,
    getSessionContextItem,
  } as unknown as KimiWebApi);
});

afterEach(() => {
  app?.unmount();
  host?.remove();
  app = undefined;
  host = undefined;
  resetClientApi();
  setDebugModeEnabled(false);
});

describe('ChatPane inline debug context', () => {
  it('preserves original chat UI while rendering system prelude, system-reminders, bundled skills, and tool notes inline', async () => {
    const turns: ChatTurn[] = [
      {
        id: 'u1',
        role: 'user',
        no: 1,
        text: 'Hello world',
        promptIds: ['p_1'],
      },
      {
        id: 'a1',
        role: 'assistant',
        no: 2,
        text: 'Listed files.',
        blocks: [
          {
            kind: 'tool',
            tool: {
              id: 'tc_1',
              name: 'Bash',
              arg: '{"command":"ls"}',
              status: 'ok',
              output: ['README.md'],
            },
          },
          {
            kind: 'text',
            text: 'Listed files.',
            final: true,
          },
        ],
      },
    ];

    const pane = mountPane(() =>
      h(ChatPane, {
        sessionId: 's_inline',
        turns,
        windowHistory: false,
      }),
    );

    await vi.waitFor(() => {
      expect(pane.querySelector('[data-debug-prelude]')).not.toBeNull();
      expect(pane.querySelectorAll('.debug-cue-row').length).toBe(3);
    });

    expect(pane.querySelector('.u-bub')?.textContent).toContain('Hello world');
    expect(pane.querySelector('.a-msg')?.textContent).toContain('Listed files.');

    expect(pane.textContent).toContain('系统提示词');
    expect(pane.textContent).toContain('工具定义');
    expect(pane.textContent).toContain('permission_mode');
    expect(pane.textContent).toContain('write-pr');
    expect(pane.textContent).toContain('Output truncated to 100 lines.');

    const reminderHead = pane.querySelector('.debug-cue-row[data-cue-kind="system-reminder"] .tl-head') as HTMLElement | null;
    expect(reminderHead).not.toBeNull();
    reminderHead?.click();

    await vi.waitFor(() => {
      expect(pane.querySelector('.debug-cue-row[data-cue-kind="system-reminder"].open')).not.toBeNull();
      expect(pane.textContent).toContain('<system-reminder>Auto permission mode is active.</system-reminder>');
    });

    expect(isTraceEnabled()).toBe(false);

    useDebugContextOverlay().setDebugContextVisible(false);
    await vi.waitFor(() => {
      expect(pane.querySelector('[data-debug-prelude]')).toBeNull();
      expect(pane.querySelectorAll('.debug-cue-row').length).toBe(0);
    });
    expect(pane.querySelector('.u-bub')?.textContent).toContain('Hello world');
    expect(pane.querySelector('.a-msg')?.textContent).toContain('Listed files.');
  });

  it('locks debug mode without touching localStorage when kimi_debug=1 is in the URL', () => {
    setDebugModeEnabled(false);
    expect(localStorage.getItem('kimi-web.debug')).toBeNull();

    const originalHref = window.location.href;
    window.history.replaceState(null, '', '/?kimi_debug=1');
    try {
      expect(debugModeLockSource()).toBe('KIMI_CODE_DEBUG');
      expect(isDebugModeEnabled()).toBe(true);
      setDebugModeEnabled(false);
      expect(isDebugModeEnabled()).toBe(true);
      expect(localStorage.getItem('kimi-web.debug')).toBeNull();
    } finally {
      window.history.replaceState(null, '', originalHref);
    }
    expect(debugModeLockSource()).toBeNull();
    expect(isDebugModeEnabled()).toBe(false);
  });

  it('refreshes a side-agent pane from its own progress while the main agent is idle', async () => {
    const prompt: SessionContextItemSummary = {
      id: 'message-0',
      role: 'user',
      sequence: 1,
      preview: 'Hello world',
      tokens: 240,
      has_media: false,
    };
    const reply: SessionContextItemSummary = {
      id: 'message-1-part-0',
      role: 'assistant',
      segment: 'reply',
      sequence: 2,
      preview: 'Checking.',
      tokens: 20,
      has_media: false,
    };
    const call: SessionContextItemSummary = {
      id: 'message-1-call-0',
      role: 'assistant',
      segment: 'tool_call',
      name: 'Bash',
      sequence: 2,
      preview: '{"command":"ls"}',
      tokens: 20,
      has_media: false,
    };
    const result: SessionContextItemSummary = {
      id: 'message-2',
      role: 'tool',
      name: 'Bash',
      sequence: 3,
      preview: 'README.md',
      tokens: 60,
      has_media: false,
    };
    const wrapUp: SessionContextItemSummary = {
      id: 'message-3',
      role: 'reminder',
      name: 'side_wrap_up',
      sequence: 4,
      preview: 'Wrap up the side answer.',
      tokens: 30,
      has_media: false,
    };
    const finalReply: SessionContextItemSummary = {
      id: 'message-4-part-0',
      role: 'assistant',
      segment: 'reply',
      sequence: 5,
      preview: 'Done.',
      tokens: 10,
      has_media: false,
    };
    const sideDetails: Record<string, SessionContextItemDetail> = {
      ...DETAILS,
      'message-0': {
        ...prompt,
        parts: [{ kind: 'text', text: 'Hello world' }],
        raw: { role: 'user', attributes: { promptId: 'p_side', origin: { kind: 'user' } } },
      },
      'message-1-part-0': { ...reply, parts: [{ kind: 'text', text: 'Checking.' }], raw: { type: 'text', text: 'Checking.' } },
      'message-1-call-0': {
        ...call,
        parts: [{ kind: 'function', name: 'Bash', data: { command: 'ls' } }],
        raw: { type: 'function', id: 'tc_side', name: 'Bash', arguments: '{"command":"ls"}' },
      },
      'message-2': {
        ...result,
        parts: [{ kind: 'text', text: 'README.md' }],
        raw: {
          role: 'tool',
          toolCallId: 'tc_side',
          attributes: { note: '<system-reminder>Side output truncated.</system-reminder>' },
        },
      },
      'message-3': {
        ...wrapUp,
        parts: [{ kind: 'text', text: '<system-reminder>Wrap up the side answer.</system-reminder>' }],
        raw: { role: 'user', attributes: { origin: { kind: 'injection', variant: 'side_wrap_up' } } },
      },
      'message-4-part-0': { ...finalReply, parts: [{ kind: 'text', text: 'Done.' }], raw: { type: 'text', text: 'Done.' } },
    };
    getSessionContextItem.mockImplementation(async (_sid: string, itemId: string) => sideDetails[itemId]);
    getSessionContextItems.mockResolvedValue(responseWithItems([prompt, reply]));

    const userTurn: ChatTurn = { id: 'u1', role: 'user', no: 1, text: 'Hello world', promptIds: ['p_side'] };
    const turns = shallowRef<ChatTurn[]>([
      userTurn,
      { id: 'a1', role: 'assistant', no: 2, text: 'Checking.', blocks: [{ kind: 'text', text: 'Checking.' }] },
    ]);
    const working = shallowRef(true);
    const pane = mountPane(() =>
      h(ChatPane, {
        sessionId: 's_side',
        agentId: 'side_1',
        turns: turns.value,
        working: working.value,
        windowHistory: false,
      }),
    );
    await vi.waitFor(() => expect(pane.querySelector('[data-debug-prelude]')).not.toBeNull());

    getSessionContextItems.mockResolvedValue(responseWithItems([prompt, reply, call, result]));
    turns.value = [
      userTurn,
      {
        id: 'a1',
        role: 'assistant',
        no: 2,
        text: 'Checking.',
        blocks: [
          { kind: 'text', text: 'Checking.' },
          {
            kind: 'tool',
            tool: { id: 'tc_side', name: 'Bash', arg: '{"command":"ls"}', status: 'ok', output: ['README.md'] },
          },
        ],
      },
    ];
    await vi.waitFor(() => expect(pane.textContent).toContain('Side output truncated.'));

    getSessionContextItems.mockResolvedValue(responseWithItems([prompt, reply, call, result, wrapUp, finalReply]));
    working.value = false;
    await vi.waitFor(() => expect(pane.textContent).toContain('Wrap up the side answer.'));
  });

  it('stops queued detail reads and aborts in-flight ones when the pane unmounts', async () => {
    const items: SessionContextItemSummary[] = Array.from({ length: 10 }, (_, index) => ({
      id: `message-${index}`,
      role: 'user',
      sequence: index + 1,
      preview: `Prompt ${index}`,
      tokens: 10,
      has_media: false,
    }));
    getSessionContextItems.mockResolvedValue(responseWithItems(items));
    const inflight: { signal?: AbortSignal; resolve: () => void }[] = [];
    getSessionContextItem.mockImplementation(
      (_sid: string, itemId: string, _agentId?: string, options?: ReadRequestOptions) =>
        new Promise<SessionContextItemDetail>((resolve) => {
          inflight.push({
            signal: options?.signal,
            resolve: () =>
              resolve({
                id: itemId,
                role: 'user',
                tokens: 10,
                has_media: false,
                parts: [{ kind: 'text', text: itemId }],
                raw: { role: 'user' },
              }),
          });
        }),
    );

    mountPane(() => h(ChatPane, { sessionId: 's_unmount', turns: [], windowHistory: false }));
    await vi.waitFor(() => expect(inflight).toHaveLength(6));

    app?.unmount();
    app = undefined;
    expect(inflight.map((entry) => entry.signal?.aborted)).toEqual(Array.from({ length: 6 }, () => true));

    for (const entry of inflight) entry.resolve();
    await flushMicrotasks();
    expect(getSessionContextItem).toHaveBeenCalledTimes(6);
  });

  it('refetches a prompt detail when undo and resubmit reuse its context id and preview', async () => {
    const prompt = userPrompt('message-0', 1, 'Hello world');
    getSessionContextItems.mockResolvedValue(responseWithItems([makeResponse().items[0]!, prompt]));
    getSessionContextItem.mockImplementation(async (_sid: string, itemId: string) =>
      itemId === 'message-0' ? skillPromptDetail(prompt, 'write-pr', 'p_first') : DETAILS[itemId],
    );

    const turns = shallowRef<ChatTurn[]>([
      { id: 'u1', role: 'user', no: 1, text: 'Hello world', promptIds: ['p_first'] },
    ]);
    const pane = mountPane(() => h(ChatPane, { sessionId: 's_undo', turns: turns.value, windowHistory: false }));
    await vi.waitFor(() => expect(pane.textContent).toContain('write-pr'));

    await changeWhileOverlayHidden(pane, () => {
      getSessionContextItem.mockImplementation(async (_sid: string, itemId: string) =>
        itemId === 'message-0' ? skillPromptDetail(prompt, 'review-pr', 'p_resubmitted') : DETAILS[itemId],
      );
      turns.value = [{ id: 'u2', role: 'user', no: 1, text: 'Hello world', promptIds: ['p_resubmitted'] }];
    });

    await vi.waitFor(() => expect(pane.textContent).toContain('review-pr'));
    expect(pane.textContent).not.toContain('write-pr');
  });

  it('refetches a prompt detail when undo and resubmit happen with the overlay open', async () => {
    const system = makeResponse().items[0]!;
    const prompt = userPrompt('message-0', 1, 'Hello world');
    getSessionContextItems.mockResolvedValue(responseWithItems([system, prompt]));
    getSessionContextItem.mockImplementation(async (_sid: string, itemId: string) =>
      itemId === 'message-0' ? skillPromptDetail(prompt, 'write-pr', 'p_first') : DETAILS[itemId],
    );

    const turns = shallowRef<ChatTurn[]>([
      { id: 'u1', role: 'user', no: 1, text: 'Hello world', promptIds: ['p_first'] },
    ]);
    const pane = mountPane(() => h(ChatPane, { sessionId: 's_undo_open', turns: turns.value, windowHistory: false }));
    await vi.waitFor(() => expect(pane.textContent).toContain('write-pr'));

    getSessionContextItems.mockResolvedValue(responseWithItems([system]));
    turns.value = [];
    await vi.waitFor(() => expect(getSessionContextItems).toHaveBeenCalledTimes(2));

    getSessionContextItems.mockResolvedValue(responseWithItems([system, prompt]));
    getSessionContextItem.mockImplementation(async (_sid: string, itemId: string) =>
      itemId === 'message-0' ? skillPromptDetail(prompt, 'review-pr', 'p_resubmitted') : DETAILS[itemId],
    );
    turns.value = [{ id: 'u2', role: 'user', no: 1, text: 'Hello world', promptIds: ['p_resubmitted'] }];

    await vi.waitFor(() => expect(pane.textContent).toContain('review-pr'));
    expect(pane.textContent).not.toContain('write-pr');
  });

  it('refetches a prompt detail after a compaction that keeps the context length and the loadable-tools head', async () => {
    const system = makeResponse().items[0]!;
    const snapshot: SessionContextItemSummary = {
      id: 'message-0',
      role: 'reminder',
      name: 'loadable-tools',
      sequence: 1,
      preview: 'Deferred tools available',
      tokens: 180,
      has_media: false,
    };
    const start = userPrompt('message-1', 2, 'Start');
    const summary: SessionContextItemSummary = {
      id: 'message-1',
      role: 'compaction',
      sequence: 2,
      preview: 'The conversation so far has been compacted.',
      tokens: 400,
      has_media: false,
    };
    const prompt = userPrompt('message-2', 3, 'Continue');
    const snapshotDetail: SessionContextItemDetail = {
      ...snapshot,
      parts: [{ kind: 'text', text: '<system-reminder>Deferred tools available</system-reminder>' }],
      raw: { role: 'user', attributes: { origin: { kind: 'injection', variant: 'loadable-tools' } } },
    };
    const beforeCompaction: Record<string, SessionContextItemDetail> = {
      ...DETAILS,
      'message-0': snapshotDetail,
      'message-1': {
        ...start,
        parts: [{ kind: 'text', text: 'Start' }],
        raw: { role: 'user', attributes: { promptId: 'p_start', origin: { kind: 'user' } } },
      },
      'message-2': skillPromptDetail(prompt, 'write-pr', 'p_before'),
    };
    const afterCompaction: Record<string, SessionContextItemDetail> = {
      ...DETAILS,
      'message-0': snapshotDetail,
      'message-1': {
        ...summary,
        parts: [{ kind: 'text', text: 'The conversation so far has been compacted.\n\nSummary' }],
        raw: { role: 'user', attributes: { origin: { kind: 'compaction_summary' } } },
      },
      'message-2': skillPromptDetail(prompt, 'review-pr', 'p_after'),
    };
    getSessionContextItems.mockResolvedValue(responseWithItems([system, snapshot, start, prompt]));
    getSessionContextItem.mockImplementation(async (_sid: string, itemId: string) => beforeCompaction[itemId]);

    const startTurn: ChatTurn = { id: 'u0', role: 'user', no: 1, text: 'Start', promptIds: ['p_start'] };
    const firstPrompt: ChatTurn = { id: 'u1', role: 'user', no: 2, text: 'Continue', promptIds: ['p_before'] };
    const turns = shallowRef<ChatTurn[]>([startTurn, firstPrompt]);
    const pane = mountPane(() => h(ChatPane, { sessionId: 's_compact', turns: turns.value, windowHistory: false }));
    await vi.waitFor(() => expect(pane.textContent).toContain('write-pr'));

    await changeWhileOverlayHidden(pane, () => {
      getSessionContextItems.mockResolvedValue(responseWithItems([system, snapshot, summary, prompt]));
      getSessionContextItem.mockImplementation(async (_sid: string, itemId: string) => afterCompaction[itemId]);
      turns.value = [
        startTurn,
        firstPrompt,
        { id: 'c1', role: 'compaction', no: 3, text: 'Summary', compaction: { trigger: 'auto' } },
        { id: 'u2', role: 'user', no: 4, text: 'Continue', promptIds: ['p_after'] },
      ];
    });

    await vi.waitFor(() => expect(pane.textContent).toContain('review-pr'));
    expect(pane.textContent).not.toContain('write-pr');
  });

  it('keeps details it already loaded when a refresh lists more items than the shared cache holds', async () => {
    const count = 510;
    const replies: SessionContextItemSummary[] = Array.from({ length: count }, (_, index) => ({
      id: `message-${index}-part-0`,
      role: 'assistant',
      segment: 'reply',
      sequence: index + 1,
      preview: `Reply ${index}`,
      tokens: 10,
      has_media: false,
    }));
    getSessionContextItems.mockResolvedValue(responseWithItems(replies));
    getSessionContextItem.mockImplementation(async (_sid: string, itemId: string) => ({
      id: itemId,
      role: 'assistant',
      segment: 'reply',
      tokens: 10,
      has_media: false,
      parts: [{ kind: 'text', text: itemId }],
      raw: { type: 'text', text: itemId },
    }));

    const working = shallowRef(true);
    mountPane(() =>
      h(ChatPane, {
        sessionId: 's_large',
        turns: [{ id: 'a1', role: 'assistant', no: 1, text: 'Reply', blocks: [{ kind: 'text', text: 'Reply' }] }],
        working: working.value,
        windowHistory: false,
      }),
    );
    await vi.waitFor(() => expect(getSessionContextItem).toHaveBeenCalledTimes(count), { timeout: 10_000 });
    await flushMicrotasks();

    working.value = false;
    await vi.waitFor(() => expect(getSessionContextItems).toHaveBeenCalledTimes(2));
    await flushMicrotasks();
    expect(getSessionContextItem).toHaveBeenCalledTimes(count);
  });

  it('keeps context from unloaded history off the latest turns while older pages are not loaded', async () => {
    const oldPrompt = userPrompt('message-0', 1, 'Old question');
    const reminder = makeResponse().items[1]!;
    const prompt = userPrompt('message-2', 3, 'Hello world');
    const reply: SessionContextItemSummary = {
      id: 'message-3-part-0',
      role: 'assistant',
      segment: 'reply',
      sequence: 4,
      preview: 'Listed files.',
      tokens: 25,
      has_media: false,
    };
    const details: Record<string, SessionContextItemDetail> = {
      ...DETAILS,
      'message-0': skillPromptDetail(oldPrompt, 'old-skill', 'p_old'),
      'message-1': { ...DETAILS['message-0']!, id: 'message-1' },
      'message-2': skillPromptDetail(prompt, 'write-pr', 'p_1'),
      'message-3-part-0': { ...DETAILS['message-4-part-0']!, id: 'message-3-part-0' },
    };
    getSessionContextItems.mockResolvedValue(
      responseWithItems([makeResponse().items[0]!, oldPrompt, { ...reminder, id: 'message-1' }, prompt, reply]),
    );
    getSessionContextItem.mockImplementation(async (_sid: string, itemId: string) => details[itemId]);

    const pane = mountPane(() =>
      h(ChatPane, {
        sessionId: 's_truncated',
        turns: [
          { id: 'u1', role: 'user', no: 5, text: 'Hello world', promptIds: ['p_1'] },
          { id: 'a1', role: 'assistant', no: 6, text: 'Listed files.', blocks: [{ kind: 'text', text: 'Listed files.' }] },
        ],
        hasMoreMessages: true,
        windowHistory: false,
      }),
    );

    await vi.waitFor(() => {
      expect(pane.textContent).toContain('write-pr');
      expect(pane.textContent).toContain('permission_mode');
    });
    expect(pane.textContent).not.toContain('old-skill');
    expect(getSessionContextItem.mock.calls[0]?.[1]).toBe('message-3-part-0');
  });

  it('keeps per-step request metrics while hidden context is toggled off, until debug mode is turned off', async () => {
    const pane = mountPane(() =>
      h(ChatPane, {
        sessionId: 's_metrics',
        turns: [
          { id: 'u1', role: 'user', no: 1, text: 'Hello world', promptIds: ['p_1'] },
          {
            id: 'a1',
            role: 'assistant',
            no: 2,
            text: 'Listed files.',
            blocks: [
              {
                kind: 'text',
                text: 'Listed files.',
                final: true,
                debug: [
                  {
                    finish_reason: 'stop',
                    usage: { input_other: 1200, output: 300, input_cache_read: 800, input_cache_creation: 0 },
                    timing: { first_token_ms: 420, stream_ms: 3000 },
                  },
                ],
              },
            ],
          },
        ],
        windowHistory: false,
      }),
    );
    await vi.waitFor(() => {
      expect(pane.querySelector('[data-debug-prelude]')).not.toBeNull();
      expect(pane.querySelector('.request-debug')?.textContent ?? '').toContain('TTFT 420ms');
    });

    useDebugContextOverlay().setDebugContextVisible(false);
    await vi.waitFor(() => expect(pane.querySelector('[data-debug-prelude]')).toBeNull());
    expect(pane.querySelectorAll('.debug-cue-row').length).toBe(0);
    expect(pane.querySelector('.request-debug')?.textContent ?? '').toContain('TTFT 420ms');

    setDebugModeEnabled(false);
    await vi.waitFor(() => expect(pane.querySelector('.request-debug')).toBeNull());
  });
});

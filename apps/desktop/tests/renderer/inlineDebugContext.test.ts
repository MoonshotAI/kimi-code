// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, type App, type VNode } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import { createKimiI18n } from '../../src/renderer/i18n';
import { IconResolverKey } from '../../src/renderer/ui';
import { getIcon, type IconName } from '../../src/renderer/ui/icons/icons';
import type { KimiWebApi } from '../../src/renderer/core/api';
import { STORAGE_KEYS } from '../../src/renderer/core/lib';
import { conversationToTurns } from '../../src/renderer/core/client';
import type { ConversationTurn, ModelContextSnapshot } from '../../src/renderer/core/conversation';
import { initClientApi, resetClientApi, startKimiClient } from '../../src/renderer/client/client';
import { debugModeLockSource, isTraceEnabled, setDebugModeEnabled } from '../../src/renderer/client/lib/trace';
import { useDebugContextOverlay } from '../../src/renderer/client/composables';
import { ChatPane } from '../../src/renderer/features';

const AT = '2026-01-01T00:00:00.000Z';
const NOTE = '<system-reminder>Output truncated to 100 lines.</system-reminder>';
const NOTE_ROW = '.context-cue-row[data-cue-kind="note"]';

const STREAM: ConversationTurn[] = [
  {
    turn_id: 't0',
    ordinal: 0,
    turn_number: 1,
    kind: 'agent',
    status: 'ended',
    outcome: 'completed',
    started_at: AT,
    steps: [],
    items: [
      {
        type: 'user_message',
        item_id: 'p0',
        status: 'ended',
        outcome: 'completed',
        created_at: AT,
        prompt_ids: ['p0'],
        placement: 'opener',
        origin: { kind: 'user' },
        text: 'List the files',
        attachments: [],
        skills: [],
      },
      {
        type: 'tool_call',
        item_id: 'tc_1',
        status: 'ended',
        outcome: 'completed',
        step_index: 1,
        created_at: AT,
        started_at: AT,
        name: 'Bash',
        input: { command: 'ls' },
        output: 'README.md',
        note: NOTE,
        debug: {
          finish_reason: 'tool_calls',
          usage: { input_other: 1200, output: 300, input_cache_read: 800, input_cache_creation: 0 },
          timing: { first_token_ms: 420, stream_ms: 3000 },
          provider: 'my-gateway',
          protocol: 'openai',
          model: 'kimi-k3',
          request_id: 'req_example_1',
        },
      },
      {
        type: 'assistant_message',
        item_id: 'a0',
        status: 'ended',
        outcome: 'completed',
        step_index: 2,
        created_at: AT,
        text: 'Listed files.',
      },
    ],
  },
];

const CONTEXT_STREAM: ConversationTurn[] = [
  {
    turn_id: 't0',
    ordinal: 0,
    turn_number: 1,
    kind: 'agent',
    status: 'ended',
    outcome: 'completed',
    started_at: AT,
    steps: [],
    items: [
      {
        type: 'model_context',
        item_id: 'ctx_0',
        status: 'ended',
        created_at: AT,
        source: 'reminder',
        name: 'session_start',
        text: '<system-reminder>Today is Thursday.</system-reminder>',
      },
      {
        type: 'user_message',
        item_id: 'p0',
        status: 'ended',
        outcome: 'completed',
        created_at: AT,
        prompt_ids: ['p0'],
        placement: 'opener',
        origin: { kind: 'user' },
        text: 'Review the diff',
        attachments: [],
        skills: [{ name: 'review', path: '/home/example/skills/review' }],
      },
      {
        type: 'model_context',
        item_id: 'ctx_1',
        status: 'ended',
        created_at: AT,
        source: 'skill',
        name: 'review',
        path: '/home/example/skills/review',
        text: 'Review instructions in full.',
      },
      {
        type: 'assistant_message',
        item_id: 'a0',
        status: 'ended',
        outcome: 'completed',
        step_index: 1,
        created_at: AT,
        text: 'Loading a tool.',
      },
      {
        type: 'model_context',
        item_id: 'ctx_2',
        status: 'ended',
        created_at: AT,
        source: 'tool_schema',
        text: '<tools_added>Lookup</tools_added>',
        tools: [{ name: 'Lookup', description: 'Look up a value.', parameters: { type: 'object' } }],
      },
      {
        type: 'assistant_message',
        item_id: 'a1',
        status: 'ended',
        outcome: 'completed',
        step_index: 2,
        created_at: AT,
        text: 'Reviewed.',
      },
    ],
  },
];

const SNAPSHOT: ModelContextSnapshot = {
  system_prompt: 'You are Kimi Code.\n\n# Tool use\n\nPrefer dedicated tools.\n\n# Coding\n\nMatch the code around it.',
  tools: [
    { name: 'Bash', description: 'Run a shell command.', parameters: { type: 'object' } },
    { name: 'Read', description: 'Read a file.', parameters: { type: 'object' } },
  ],
};

const contextInspectorReads = {
  getSessionContextSummary: vi.fn(),
  getSessionContextItems: vi.fn(),
  getSessionContextItem: vi.fn(),
};

let app: App | undefined;
let host: HTMLDivElement | undefined;
let stopClient: () => void;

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

function mountStream(stream: ConversationTurn[] = STREAM): HTMLDivElement {
  return mountPane(() =>
    h(ChatPane, {
      sessionId: 's_debug',
      turns: conversationToTurns(stream, { sessionId: 's_debug' }),
      windowHistory: false,
    }),
  );
}

function mountContextStream(): HTMLDivElement {
  const overlay = useDebugContextOverlay();
  return mountPane(() =>
    h(ChatPane, {
      sessionId: 's_debug',
      turns: conversationToTurns(CONTEXT_STREAM, { sessionId: 's_debug', debugContext: overlay.showDebugContext.value }),
      modelContext: SNAPSHOT,
      windowHistory: false,
    }),
  );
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
  for (const read of Object.values(contextInspectorReads)) read.mockReset();
  initClientApi(contextInspectorReads as unknown as KimiWebApi);
  stopClient = startKimiClient();
  useDebugContextOverlay().setDebugContextVisible(true);
  setDebugModeEnabled(true);
});

afterEach(() => {
  stopClient();
  app?.unmount();
  host?.remove();
  app = undefined;
  host = undefined;
  resetClientApi();
  setDebugModeEnabled(false);
});

describe('ChatPane in debug mode', () => {
  it('shows step metrics and tool notes from the conversation stream', async () => {
    const pane = mountStream();

    await vi.waitFor(() => {
      expect(pane.querySelector('.request-debug')?.textContent ?? '').toContain('TTFT 420ms');
      expect(pane.querySelector(NOTE_ROW)?.textContent ?? '').toContain('Output truncated to 100 lines.');
    });
    expect(pane.querySelector('.u-bub')?.textContent).toContain('List the files');
    expect(pane.querySelector('.a-msg')?.textContent).toContain('Listed files.');

    (pane.querySelector('.context-cue-row[data-cue-kind="note"] .tl-head') as HTMLElement).click();
    await vi.waitFor(() => expect(pane.querySelector('.context-cue-row[data-cue-kind="note"] .tp-pre')?.textContent).toBe(NOTE));
    expect(isTraceEnabled()).toBe(false);
  });

  it('renders each step as a collapsed tool-style debug row that expands to full details', async () => {
    const pane = mountStream();

    await vi.waitFor(() => expect(pane.querySelectorAll('.request-debug')).toHaveLength(1));
    const row = pane.querySelector<HTMLElement>('.request-debug')!;
    expect(row.classList.contains('tool-line')).toBe(true);
    expect(row.classList.contains('open')).toBe(false);
    expect(row.querySelector('.tl-name')?.textContent).toBe('kimi-k3');
    expect(row.querySelector('.tl-dim')?.textContent).toBe('my-gateway · TTFT 420ms · 100.0 tok/s · in 2k (cache 40%) · out 300 · tool_calls');
    expect(row.querySelector('.tl-ic svg')).not.toBeNull();
    expect(row.querySelector('.tl-body')?.classList.contains('open')).toBe(false);

    row.querySelector<HTMLElement>('.tl-head')!.click();
    await vi.waitFor(() => expect(row.querySelector('.tl-body')?.classList.contains('open')).toBe(true));
    const pre = row.querySelector('.tp-pre')?.textContent ?? '';
    expect(pre).toContain('provider my-gateway\nprotocol openai\nmodel kimi-k3\nrequest_id req_example_1');
    expect(pre).toContain('first_token_ms 420');
  });

  it('omits thinking_effort from the expanded detail cleanly when absent', async () => {
    const stream: ConversationTurn[] = STREAM.map((turn) => ({
      ...turn,
      items: turn.items.map((item) => {
        if (item.type === 'tool_call' && item.debug !== undefined) {
          return { ...item, debug: { ...item.debug, model: 'example-model', thinking_effort: 'high' } };
        }
        if (item.item_id === 'a0') {
          return { ...item, debug: { finish_reason: 'end_turn', provider: 'my-gateway', protocol: 'openai', model: 'example-model', request_id: 'req_no_effort' } };
        }
        return item;
      }),
    }));
    const pane = mountStream(stream);

    await vi.waitFor(() => expect(pane.querySelectorAll('.request-debug')).toHaveLength(2));
    for (const row of pane.querySelectorAll<HTMLElement>('.request-debug')) {
      row.querySelector<HTMLElement>('.tl-head')!.click();
    }
    await vi.waitFor(() => {
      expect(pane.querySelectorAll('.tl-body.open')).toHaveLength(2);
    });
    const pres = [...pane.querySelectorAll('.request-debug .tp-pre')].map((el) => el.textContent ?? '');
    expect(pres[0]).toContain('model example-model');
    expect(pres[0]).toContain('thinking_effort high');
    expect(pres[1]).toContain('request_id req_no_effort');
    expect(pres[1]).not.toContain('thinking_effort');
  });

  it('does not read the context inspector endpoints, which belong to the Beta context usage feature', async () => {
    const pane = mountStream();
    await vi.waitFor(() => expect(pane.querySelector('.request-debug')?.textContent ?? '').toContain('TTFT 420ms'));

    expect(contextInspectorReads.getSessionContextSummary).not.toHaveBeenCalled();
    expect(contextInspectorReads.getSessionContextItems).not.toHaveBeenCalled();
    expect(contextInspectorReads.getSessionContextItem).not.toHaveBeenCalled();
  });

  it('keeps step metrics while hidden context is toggled off, until debug mode is turned off', async () => {
    const pane = mountStream();
    await vi.waitFor(() => expect(pane.querySelector(NOTE_ROW)).not.toBeNull());

    useDebugContextOverlay().toggleDebugContext();
    await vi.waitFor(() => expect(pane.querySelector(NOTE_ROW)).toBeNull());
    expect(pane.querySelector('.request-debug')?.textContent ?? '').toContain('TTFT 420ms');

    setDebugModeEnabled(false);
    await vi.waitFor(() => expect(pane.querySelector('.request-debug')).toBeNull());
    expect(pane.querySelector(NOTE_ROW)).toBeNull();
  });

  it('remembers hidden context turned off across turning debug mode off and on', async () => {
    const pane = mountStream();
    await vi.waitFor(() => expect(pane.querySelector(NOTE_ROW)).not.toBeNull());

    useDebugContextOverlay().toggleDebugContext();
    expect(localStorage.getItem(STORAGE_KEYS.debugContextHidden)).toBe('1');
    setDebugModeEnabled(false);
    setDebugModeEnabled(true);
    await vi.waitFor(() => expect(pane.querySelector('.request-debug')?.textContent ?? '').toContain('TTFT 420ms'));
    expect(pane.querySelector(NOTE_ROW)).toBeNull();

    useDebugContextOverlay().toggleDebugContext();
    await vi.waitFor(() => expect(pane.querySelector(NOTE_ROW)).not.toBeNull());
    expect(localStorage.getItem(STORAGE_KEYS.debugContextHidden)).toBeNull();
  });

  it('renders neither step metrics nor tool notes while debug mode is off', async () => {
    setDebugModeEnabled(false);
    const pane = mountStream();

    await vi.waitFor(() => expect(pane.querySelector('.a-msg')?.textContent).toContain('Listed files.'));
    expect(pane.querySelector('.request-debug')).toBeNull();
    expect(pane.querySelector(NOTE_ROW)).toBeNull();
  });

  it('shows the model context the chat hides where the model received it, with the system prompt and tools above the first turn', async () => {
    const pane = mountContextStream();

    await vi.waitFor(() => expect(pane.querySelector('[data-context-prelude]')).not.toBeNull());
    const prelude = pane.querySelector('[data-context-prelude]')!;
    expect(prelude.textContent).toContain('系统提示词');
    expect(prelude.textContent).toContain('3 个章节');
    expect(prelude.textContent).toContain('工具定义');
    expect(prelude.textContent).toContain('Bash, Read');
    expect(pane.querySelector('.context-cues--before [data-cue-kind="reminder"]')?.textContent).toContain('session_start');
    expect(pane.querySelector('.context-cues--after [data-cue-kind="skill"]')?.textContent).toContain('Review instructions in full.');
    expect(pane.querySelector('.a-msg [data-cue-kind="tool_schema"]')?.textContent).toContain('Lookup');
    expect(pane.querySelector('.a-msg [data-cue-kind="tool_schema"] .tl-name')?.textContent).toBe('加载了 1 个工具');

    (prelude.querySelector('.tl-head') as HTMLElement).click();
    await vi.waitFor(() => expect(prelude.textContent).toContain('# Tool use'));
    expect(prelude.querySelector('.cp-body')?.textContent).toBe('You are Kimi Code.');
  });

  it('hides the model context and the session prelude while hidden context is toggled off', async () => {
    const pane = mountContextStream();
    await vi.waitFor(() => expect(pane.querySelector('[data-context-prelude]')).not.toBeNull());

    useDebugContextOverlay().toggleDebugContext();

    await vi.waitFor(() => expect(pane.querySelector('[data-context-prelude]')).toBeNull());
    expect(pane.querySelector('.context-cue-row')).toBeNull();
    expect(pane.querySelector('.u-bub')?.textContent).toContain('Review the diff');
    expect(pane.querySelector('.a-msg')?.textContent).toContain('Reviewed.');
  });

  it('locks debug mode for the page load without touching localStorage when kimi_debug=1 is in its URL', async () => {
    setDebugModeEnabled(false);
    expect(localStorage.getItem('kimi-web.debug')).toBeNull();

    const originalHref = window.location.href;
    window.history.replaceState(null, '', '/?kimi_debug=1');
    try {
      vi.resetModules();
      const trace = await import('../../src/renderer/client/lib/trace');
      window.history.replaceState(null, '', '/sessions/s_debug');
      expect(trace.debugModeLockSource()).toBe('KIMI_CODE_DEBUG');
      expect(trace.isDebugModeEnabled()).toBe(true);
      trace.setDebugModeEnabled(false);
      expect(trace.isDebugModeEnabled()).toBe(true);
      expect(localStorage.getItem('kimi-web.debug')).toBeNull();
    } finally {
      window.history.replaceState(null, '', originalHref);
    }
    expect(debugModeLockSource()).toBeNull();
  });
});

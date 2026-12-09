// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, type App, type VNode } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import { createKimiI18n } from '@moonshot-ai/app-i18n';
import { IconResolverKey } from '@moonshot-ai/app-ui';
import { getIcon, type IconName } from '@moonshot-ai/app-ui/icons';
import type { KimiWebApi } from '@moonshot-ai/app-core/api';
import { STORAGE_KEYS } from '@moonshot-ai/app-core/lib';
import { conversationToTurns } from '@moonshot-ai/app-core/client';
import type { ConversationTurn } from '@moonshot-ai/app-core/conversation';
import { initClientApi, resetClientApi } from '@moonshot-ai/app-client/client';
import {
  debugModeLockSource,
  isDebugModeEnabled,
  isTraceEnabled,
  setDebugModeEnabled,
} from '@moonshot-ai/app-client/trace';
import { useDebugContextOverlay } from '@moonshot-ai/app-client/composables';
import { ChatPane } from '@moonshot-ai/app-components';

const AT = '2026-01-01T00:00:00.000Z';
const NOTE = '<system-reminder>Output truncated to 100 lines.</system-reminder>';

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

const contextInspectorReads = {
  getSessionContextSummary: vi.fn(),
  getSessionContextItems: vi.fn(),
  getSessionContextItem: vi.fn(),
};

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

function mountStream(): HTMLDivElement {
  return mountPane(() =>
    h(ChatPane, {
      sessionId: 's_debug',
      turns: conversationToTurns(STREAM, { sessionId: 's_debug' }),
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
  useDebugContextOverlay().setDebugContextVisible(true);
  setDebugModeEnabled(true);
});

afterEach(() => {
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
      expect(pane.querySelector('.tool-note-row')?.textContent ?? '').toContain('Output truncated to 100 lines.');
    });
    expect(pane.querySelector('.u-bub')?.textContent).toContain('List the files');
    expect(pane.querySelector('.a-msg')?.textContent).toContain('Listed files.');

    (pane.querySelector('.tool-note-row .tl-head') as HTMLElement).click();
    await vi.waitFor(() => expect(pane.querySelector('.tool-note-row .tp-pre')?.textContent).toBe(NOTE));
    expect(isTraceEnabled()).toBe(false);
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
    await vi.waitFor(() => expect(pane.querySelector('.tool-note-row')).not.toBeNull());

    useDebugContextOverlay().toggleDebugContext();
    await vi.waitFor(() => expect(pane.querySelector('.tool-note-row')).toBeNull());
    expect(pane.querySelector('.request-debug')?.textContent ?? '').toContain('TTFT 420ms');

    setDebugModeEnabled(false);
    await vi.waitFor(() => expect(pane.querySelector('.request-debug')).toBeNull());
    expect(pane.querySelector('.tool-note-row')).toBeNull();
  });

  it('remembers hidden context turned off across turning debug mode off and on', async () => {
    const pane = mountStream();
    await vi.waitFor(() => expect(pane.querySelector('.tool-note-row')).not.toBeNull());

    useDebugContextOverlay().toggleDebugContext();
    expect(localStorage.getItem(STORAGE_KEYS.debugContextHidden)).toBe('1');
    setDebugModeEnabled(false);
    setDebugModeEnabled(true);
    await vi.waitFor(() => expect(pane.querySelector('.request-debug')?.textContent ?? '').toContain('TTFT 420ms'));
    expect(pane.querySelector('.tool-note-row')).toBeNull();

    useDebugContextOverlay().toggleDebugContext();
    await vi.waitFor(() => expect(pane.querySelector('.tool-note-row')).not.toBeNull());
    expect(localStorage.getItem(STORAGE_KEYS.debugContextHidden)).toBeNull();
  });

  it('renders neither step metrics nor tool notes while debug mode is off', async () => {
    setDebugModeEnabled(false);
    const pane = mountStream();

    await vi.waitFor(() => expect(pane.querySelector('.a-msg')?.textContent).toContain('Listed files.'));
    expect(pane.querySelector('.request-debug')).toBeNull();
    expect(pane.querySelector('.tool-note-row')).toBeNull();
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
  });
});

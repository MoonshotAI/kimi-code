// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, type App } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import { createKimiI18n } from '@moonshot-ai/app-i18n';
import { IconResolverKey } from '@moonshot-ai/app-ui';
import { getIcon, type IconName } from '@moonshot-ai/app-ui/icons';
import type {
  KimiWebApi,
  SessionContextItemDetail,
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

    host = document.createElement('div');
    document.body.appendChild(host);
    const i18n = createKimiI18n({ locale: 'zh-CN' });
    const pinia = createPinia();
    setActivePinia(pinia);

    app = createApp({
      render: () =>
        h(ChatPane, {
          sessionId: 's_inline',
          turns,
          windowHistory: false,
        }),
    });
    app.use(pinia);
    app.use(i18n);
    app.provide(IconResolverKey, (name: string) => getIcon(name as IconName)?.component);
    app.mount(host);

    await vi.waitFor(() => {
      expect(host?.querySelector('[data-debug-prelude]')).not.toBeNull();
      expect(host?.querySelectorAll('.debug-cue-row').length).toBe(3);
    });

    expect(host.querySelector('.u-bub')?.textContent).toContain('Hello world');
    expect(host.querySelector('.a-msg')?.textContent).toContain('Listed files.');

    expect(host.textContent).toContain('系统提示词');
    expect(host.textContent).toContain('工具定义');
    expect(host.textContent).toContain('permission_mode');
    expect(host.textContent).toContain('write-pr');
    expect(host.textContent).toContain('Output truncated to 100 lines.');

    const reminderHead = host.querySelector('.debug-cue-row[data-cue-kind="system-reminder"] .tl-head') as HTMLElement | null;
    expect(reminderHead).not.toBeNull();
    reminderHead?.click();

    await vi.waitFor(() => {
      expect(host?.querySelector('.debug-cue-row[data-cue-kind="system-reminder"].open')).not.toBeNull();
      expect(host?.textContent).toContain('<system-reminder>Auto permission mode is active.</system-reminder>');
    });

    expect(isTraceEnabled()).toBe(false);

    useDebugContextOverlay().setDebugContextVisible(false);
    await vi.waitFor(() => {
      expect(host?.querySelector('[data-debug-prelude]')).toBeNull();
      expect(host?.querySelectorAll('.debug-cue-row').length).toBe(0);
    });
    expect(host.querySelector('.u-bub')?.textContent).toContain('Hello world');
    expect(host.querySelector('.a-msg')?.textContent).toContain('Listed files.');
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
});

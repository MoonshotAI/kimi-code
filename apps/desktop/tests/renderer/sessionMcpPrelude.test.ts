// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, ref, type App } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import { createKimiI18n } from '../../src/renderer/i18n';
import { IconResolverKey } from '../../src/renderer/ui';
import { getIcon, type IconName } from '../../src/renderer/ui/icons/icons';
import type { AppSessionMcpServer, KimiWebApi } from '../../src/renderer/core/api';
import { conversationToTurns } from '../../src/renderer/core/client';
import type { ConversationTurn } from '../../src/renderer/core/conversation';
import { initClientApi, resetClientApi, startKimiClient } from '../../src/renderer/client/client';
import { ChatPane } from '../../src/renderer/features';

const AT = '2026-01-01T00:00:00.000Z';
const ROW = '[data-session-mcp-prelude]';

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
        type: 'assistant_message',
        item_id: 'a0',
        status: 'ended',
        outcome: 'completed',
        step_index: 1,
        created_at: AT,
        text: 'Listed files.',
      },
    ],
  },
];

const SERVERS: AppSessionMcpServer[] = [
  { name: 'docs', transport: 'http', status: 'connected', toolCount: 12 },
  { name: 'files', transport: 'stdio', status: 'connected', toolCount: 1 },
  { name: 'search', transport: 'http', status: 'pending', toolCount: 0 },
  { name: 'tracker', transport: 'sse', status: 'failed', toolCount: 0, error: 'Connection closed\nstderr: spawn ENOENT' },
  { name: 'drive', transport: 'http', status: 'needs-auth', toolCount: 0 },
  { name: 'broken', transport: 'stdio', status: 'failed', toolCount: 0 },
  { name: 'legacy', transport: 'stdio', status: 'disabled', toolCount: 0 },
  { name: 'gone', transport: 'stdio', status: 'removed', toolCount: 0 },
];

interface PaneOptions {
  readonly locale?: 'zh-CN' | 'en';
  readonly turns?: boolean;
  readonly hasMoreMessages?: boolean;
}

let app: App | undefined;
let host: HTMLDivElement | undefined;
let stopClient: () => void;

function mountPane(servers: () => readonly AppSessionMcpServer[] | undefined, options: PaneOptions = {}): HTMLDivElement {
  const target = document.createElement('div');
  document.body.appendChild(target);
  const pinia = createPinia();
  setActivePinia(pinia);
  const turns = options.turns === false ? [] : conversationToTurns(STREAM, { sessionId: 's_mcp' });
  app = createApp({
    render: () =>
      h(ChatPane, {
        sessionId: 's_mcp',
        turns,
        windowHistory: false,
        hasMoreMessages: options.hasMoreMessages ?? false,
        mcpServers: servers(),
      }),
  });
  app.use(pinia);
  app.use(createKimiI18n({ locale: options.locale ?? 'zh-CN' }));
  app.provide(IconResolverKey, (name: string) => getIcon(name as IconName)?.component);
  app.mount(target);
  host = target;
  return target;
}

function server(name: string, status: AppSessionMcpServer['status'], toolCount = 0): AppSessionMcpServer {
  return { name, transport: 'stdio', status, toolCount };
}

function header(pane: HTMLElement): HTMLButtonElement {
  const button = pane.querySelector<HTMLButtonElement>(`${ROW} button`);
  if (!button) throw new Error('MCP row not mounted');
  return button;
}

function headline(pane: HTMLElement): string {
  const copy = header(pane).cloneNode(true) as HTMLElement;
  for (const hidden of copy.querySelectorAll('[aria-hidden="true"]')) hidden.remove();
  return copy.textContent?.trim() ?? '';
}

function body(pane: HTMLElement): HTMLElement {
  const el = document.getElementById(header(pane).getAttribute('aria-controls') ?? '');
  if (!el) throw new Error('MCP server list not mounted');
  return el;
}

function rows(pane: HTMLElement): { name: string; status: string | null; detail: string }[] {
  return [...body(pane).querySelectorAll('[data-mcp-server]')].map((row) => ({
    name: row.querySelector('.mp-name')?.textContent?.trim() ?? '',
    status: row.getAttribute('data-mcp-status'),
    detail: row.querySelector('.mp-detail')?.textContent?.trim() ?? '',
  }));
}

function folded(pane: HTMLElement): boolean {
  const inert = body(pane).getAttribute('inert');
  return inert !== null && inert !== 'false';
}

function tooltip(): HTMLElement | null {
  return document.body.querySelector<HTMLElement>('[role="tooltip"]:not([aria-hidden="true"])');
}

let pointerX = 0;
function hover(el: Element): void {
  for (let i = 0; i < 2; i += 1) {
    pointerX += 7;
    el.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: pointerX, clientY: 5 }));
  }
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
  initClientApi({} as unknown as KimiWebApi);
  stopClient = startKimiClient();
});

afterEach(() => {
  vi.useRealTimers();
  stopClient();
  app?.unmount();
  host?.remove();
  app = undefined;
  host = undefined;
  resetClientApi();
});

describe('the MCP servers at the start of a conversation', () => {
  it('shows one collapsed line with the number of connected servers above the first message', async () => {
    const pane = mountPane(() => SERVERS);

    await vi.waitFor(() => expect(pane.querySelector(ROW)).not.toBeNull());
    const row = pane.querySelector(ROW)!;
    expect(headline(pane)).toBe('已连接 2 个 MCP');
    expect(header(pane).getAttribute('aria-expanded')).toBe('false');
    expect(folded(pane)).toBe(true);
    const firstRow = pane.querySelector('.chat-row')!;
    expect(firstRow.contains(row)).toBe(true);
    expect(row.compareDocumentPosition(pane.querySelector('.u-bub')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(pane.querySelectorAll(ROW)).toHaveLength(1);
  });

  it('lists every server with its status when the line is clicked, and folds again on a second click', async () => {
    const pane = mountPane(() => SERVERS);
    await vi.waitFor(() => expect(pane.querySelector(ROW)).not.toBeNull());

    header(pane).click();
    await nextTick();

    expect(header(pane).getAttribute('aria-expanded')).toBe('true');
    expect(folded(pane)).toBe(false);
    expect(rows(pane)).toEqual([
      { name: 'docs', status: 'connected', detail: '12 个工具' },
      { name: 'files', status: 'connected', detail: '1 个工具' },
      { name: 'search', status: 'pending', detail: '连接中' },
      { name: 'tracker', status: 'failed', detail: '连接失败' },
      { name: 'drive', status: 'needs-auth', detail: '需要授权' },
      { name: 'broken', status: 'failed', detail: '连接失败' },
    ]);
    expect(body(pane).querySelector('[data-mcp-server="search"] .ui-spinner')).not.toBeNull();
    expect(body(pane).querySelector('[data-mcp-server="docs"] .ui-spinner')).toBeNull();

    header(pane).click();
    await nextTick();
    expect(header(pane).getAttribute('aria-expanded')).toBe('false');
    expect(folded(pane)).toBe(true);
  });

  it('uses English plural forms', async () => {
    const pane = mountPane(() => SERVERS.slice(0, 5), { locale: 'en' });
    await vi.waitFor(() => expect(pane.querySelector(ROW)).not.toBeNull());
    expect(headline(pane)).toBe('2 MCP servers connected');

    header(pane).click();
    await nextTick();
    expect(rows(pane)).toEqual([
      { name: 'docs', status: 'connected', detail: '12 tools' },
      { name: 'files', status: 'connected', detail: '1 tool' },
      { name: 'search', status: 'pending', detail: 'Connecting' },
      { name: 'tracker', status: 'failed', detail: 'Failed to connect' },
      { name: 'drive', status: 'needs-auth', detail: 'Needs authorization' },
    ]);
  });

  it('counts a single connected server in the singular in English', async () => {
    const pane = mountPane(() => SERVERS.slice(1, 2), { locale: 'en' });

    await vi.waitFor(() => expect(pane.querySelector(ROW)).not.toBeNull());
    expect(headline(pane)).toBe('1 MCP server connected');
  });

  it('keeps the failure reason out of the page until the failed row is hovered', async () => {
    const pane = mountPane(() => SERVERS);
    await vi.waitFor(() => expect(pane.querySelector(ROW)).not.toBeNull());
    header(pane).click();
    await nextTick();

    expect(document.body.textContent).not.toContain('spawn ENOENT');
    expect(tooltip()).toBeNull();

    const failed = body(pane).querySelector('[data-mcp-server="tracker"] .mp-detail [tabindex="0"]')!;
    hover(failed);
    await vi.waitFor(() => expect(tooltip()?.textContent).toBe('Connection closed\nstderr: spawn ENOENT'));

    failed.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }));
    await vi.waitFor(() => expect(tooltip()).toBeNull());
  });

  it('offers no tooltip for a failure without a reason', async () => {
    const pane = mountPane(() => SERVERS);
    await vi.waitFor(() => expect(pane.querySelector(ROW)).not.toBeNull());
    header(pane).click();
    await nextTick();

    expect(body(pane).querySelector('[data-mcp-server="broken"] [tabindex]')).toBeNull();
    expect(body(pane).querySelector('[data-mcp-server="drive"] [tabindex]')).toBeNull();
  });

  it('counts up one server at a time when several connect at once', async () => {
    const servers = ref<readonly AppSessionMcpServer[]>([server('a', 'pending'), server('b', 'pending'), server('c', 'pending')]);
    const pane = mountPane(() => servers.value);
    await vi.waitFor(() => expect(headline(pane)).toBe('已连接 0 个 MCP'));

    vi.useFakeTimers();
    servers.value = [server('a', 'connected', 2), server('b', 'connected', 3), server('c', 'connected', 4)];
    await nextTick();
    expect(headline(pane)).toBe('已连接 1 个 MCP');

    await vi.advanceTimersByTimeAsync(179);
    expect(headline(pane)).toBe('已连接 1 个 MCP');
    await vi.advanceTimersByTimeAsync(1);
    expect(headline(pane)).toBe('已连接 2 个 MCP');
    await vi.advanceTimersByTimeAsync(180);
    expect(headline(pane)).toBe('已连接 3 个 MCP');
    await vi.advanceTimersByTimeAsync(1000);
    expect(headline(pane)).toBe('已连接 3 个 MCP');
  });

  it('counts down one server at a time when servers drop', async () => {
    const servers = ref<readonly AppSessionMcpServer[]>([server('a', 'connected'), server('b', 'connected'), server('c', 'connected')]);
    const pane = mountPane(() => servers.value);
    await vi.waitFor(() => expect(headline(pane)).toBe('已连接 3 个 MCP'));

    vi.useFakeTimers();
    servers.value = [server('a', 'connected'), server('b', 'failed'), server('c', 'failed')];
    await nextTick();
    expect(headline(pane)).toBe('已连接 2 个 MCP');
    await vi.advanceTimersByTimeAsync(180);
    expect(headline(pane)).toBe('已连接 1 个 MCP');
    await vi.advanceTimersByTimeAsync(1000);
    expect(headline(pane)).toBe('已连接 1 个 MCP');
  });

  it('shows the count at once when the servers are already connected on arrival', async () => {
    const servers = ref<readonly AppSessionMcpServer[] | undefined>(undefined);
    const pane = mountPane(() => servers.value);
    await vi.waitFor(() => expect(pane.querySelector('.a-msg')?.textContent).toContain('Listed files.'));

    vi.useFakeTimers();
    servers.value = SERVERS;
    await nextTick();
    expect(headline(pane)).toBe('已连接 2 个 MCP');
  });

  it('shows nothing when the session has no MCP server to show', async () => {
    const servers = ref<readonly AppSessionMcpServer[] | undefined>(undefined);
    const pane = mountPane(() => servers.value);

    await vi.waitFor(() => expect(pane.querySelector('.a-msg')?.textContent).toContain('Listed files.'));
    expect(pane.querySelector(ROW)).toBeNull();

    servers.value = SERVERS.filter((entry) => entry.status === 'disabled' || entry.status === 'removed');
    await nextTick();
    expect(pane.querySelector(ROW)).toBeNull();

    servers.value = SERVERS;
    await vi.waitFor(() => expect(pane.querySelector(ROW)).not.toBeNull());
    header(pane).click();
    await nextTick();
    expect(rows(pane).map((row) => row.name)).toEqual(['docs', 'files', 'search', 'tracker', 'drive', 'broken']);
  });

  it('waits for the top of the history before showing the row', async () => {
    const pane = mountPane(() => SERVERS, { hasMoreMessages: true });

    await vi.waitFor(() => expect(pane.querySelector('.a-msg')?.textContent).toContain('Listed files.'));
    expect(pane.querySelector(ROW)).toBeNull();
  });

  it('shows the row in a conversation that has no messages yet', async () => {
    const pane = mountPane(() => SERVERS, { turns: false });

    await vi.waitFor(() => expect(pane.querySelector(ROW)).not.toBeNull());
    expect(headline(pane)).toBe('已连接 2 个 MCP');
  });
});

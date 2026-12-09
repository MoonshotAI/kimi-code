// @vitest-environment jsdom
import { createApp, h, nextTick, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '@moonshot-ai/app-i18n';
import { IconResolverKey } from '@moonshot-ai/app-ui';
import type { ConversationStatus } from '@moonshot-ai/app-core/client/types';
import {
  DaemonApiError,
  type AppMcpManagedServer,
  type AppMcpServerCreateInput,
  type AppMcpServerInspection,
  type AppMcpServerTestResult,
  type AppSuperAgentEvaluation,
  type AppSuperAgentHealth,
  type AppSuperAgentPolicy,
  type AppSuperAgentSnapshot,
  type AppSuperAgentSource,
  type AppSuperAgentStatus,
  type AppSuperAgentTicket,
  type SuperAgentSocketHandlers,
} from '@moonshot-ai/app-core/api';
import McpPanel from '../src/settings/McpPanel.vue';
import SuperAgentPanel from '../src/settings/SuperAgentPanel.vue';
import StatusPanel from '../src/chat/StatusPanel.vue';
import GlobalLoading from '../src/GlobalLoading.vue';

const apiMocks = vi.hoisted(() => ({
  listMcpServers: vi.fn<(cwd?: string) => Promise<AppMcpManagedServer[]>>(),
  inspectMcpServers: vi.fn<(input?: { cwd?: string }) => Promise<AppMcpServerInspection[]>>(),
  addMcpServer: vi.fn<(input: AppMcpServerCreateInput, cwd?: string) => Promise<AppMcpManagedServer>>(),
  removeMcpServer: vi.fn<(name: string, cwd?: string) => Promise<{ removed: boolean }>>(),
  testMcpServer: vi.fn<(input: { name?: string; cwd?: string }) => Promise<AppMcpServerTestResult>>(),
  getSuperAgentStatus: vi.fn<() => Promise<AppSuperAgentStatus>>(),
  getSuperAgentHealth: vi.fn<() => Promise<AppSuperAgentHealth>>(),
  getSuperAgentPolicy: vi.fn<() => Promise<AppSuperAgentPolicy>>(),
  listSuperAgentTickets: vi.fn<() => Promise<AppSuperAgentTicket[]>>(),
  listSuperAgentSources: vi.fn<() => Promise<AppSuperAgentSource[]>>(),
  listSuperAgentEvaluations: vi.fn<(input?: { decision?: string; limit?: number }) => Promise<AppSuperAgentEvaluation[]>>(),
  pollSuperAgentSource: vi.fn<(id: string) => Promise<Record<string, unknown>>>(),
  pauseSuperAgent: vi.fn<() => Promise<{ paused: boolean }>>(),
  resumeSuperAgent: vi.fn<() => Promise<{ paused: boolean }>>(),
  runSuperAgentTicketAction: vi.fn<
    (id: string, action: string, body?: { answer?: string; attention_id?: string }) => Promise<{ applied: boolean }>
  >(),
  connectSuperAgentEvents: vi.fn<(handlers: SuperAgentSocketHandlers) => { close: () => void }>(),
  setExperimentalFlag: vi.fn<(id: string, on: boolean) => Promise<boolean>>(),
  experimentalFeatures: [] as Array<{ id: string; enabled: boolean; active: boolean }>,
}));

vi.mock('@moonshot-ai/app-client/client', () => ({
  getKimiWebApi: () => ({
    listMcpServers: apiMocks.listMcpServers,
    inspectMcpServers: apiMocks.inspectMcpServers,
    addMcpServer: apiMocks.addMcpServer,
    removeMcpServer: apiMocks.removeMcpServer,
    testMcpServer: apiMocks.testMcpServer,
    getSuperAgentStatus: apiMocks.getSuperAgentStatus,
    getSuperAgentHealth: apiMocks.getSuperAgentHealth,
    getSuperAgentPolicy: apiMocks.getSuperAgentPolicy,
    listSuperAgentTickets: apiMocks.listSuperAgentTickets,
    listSuperAgentSources: apiMocks.listSuperAgentSources,
    listSuperAgentEvaluations: apiMocks.listSuperAgentEvaluations,
    pollSuperAgentSource: apiMocks.pollSuperAgentSource,
    pauseSuperAgent: apiMocks.pauseSuperAgent,
    resumeSuperAgent: apiMocks.resumeSuperAgent,
    runSuperAgentTicketAction: apiMocks.runSuperAgentTicketAction,
    connectSuperAgentEvents: apiMocks.connectSuperAgentEvents,
  }),
}));

vi.mock('@moonshot-ai/app-client/stores', () => ({
  configStore: () => ({
    setExperimentalFlag: apiMocks.setExperimentalFlag,
    get experimentalFeatures() {
      return apiMocks.experimentalFeatures;
    },
  }),
}));

let app: App | undefined;
let host: HTMLDivElement | undefined;

async function flushUi(): Promise<void> {
  await Promise.resolve();
  await nextTick();
  await Promise.resolve();
  await nextTick();
}

function mountComponent(component: unknown, props: Record<string, unknown> = {}): void {
  host = document.createElement('div');
  document.body.append(host);
  app = createApp({
    render: () => h(component as never, props),
  });
  app.use(createKimiI18n({ locale: 'en' }));
  app.provide(IconResolverKey, (name: string) => ({ render: () => h('svg', { 'data-icon': name }) }));
  app.mount(host);
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  app?.unmount();
  host?.remove();
  app = undefined;
  host = undefined;
  document.body.innerHTML = '';
});

describe('McpPanel', () => {
  it('lists servers, tests a server, creates a stdio server, and deletes a server', async () => {
    const existing: AppMcpManagedServer = {
      name: 'docs',
      source: 'global',
      mutable: true,
      origin: 'user',
      config: { transport: 'stdio', command: 'npx', args: ['-y', '@docs/mcp'] },
    };
    apiMocks.listMcpServers
      .mockResolvedValueOnce([existing])
      .mockResolvedValueOnce([existing, { ...existing, name: 'search' }])
      .mockResolvedValueOnce([]);
    apiMocks.inspectMcpServers.mockResolvedValue([]);
    apiMocks.testMcpServer.mockResolvedValue({ success: true, output: '3 tools discovered' });
    apiMocks.addMcpServer.mockResolvedValue({ ...existing, name: 'search' });
    apiMocks.removeMcpServer.mockResolvedValue({ removed: true });

    mountComponent(McpPanel, { cwd: '/repo' });
    await flushUi();

    expect(host?.textContent).toContain('docs');
    expect(host?.textContent).toContain('npx -y @docs/mcp');

    const testBtn = Array.from(host!.querySelectorAll('button')).find((b) =>
      b.textContent?.trim() === 'Test',
    );
    testBtn?.click();
    await flushUi();
    expect(apiMocks.testMcpServer).toHaveBeenCalledWith({ name: 'docs', cwd: '/repo' });
    expect(host?.textContent).toContain('3 tools discovered');

    const addBtn = Array.from(host!.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Add MCP Server'),
    );
    addBtn?.click();
    await flushUi();

    const inputs = Array.from(host!.querySelectorAll<HTMLInputElement>('.mcp-panel__form input'));
    expect(inputs.length).toBeGreaterThanOrEqual(3);
    inputs[0]!.value = 'search';
    inputs[0]!.dispatchEvent(new Event('input', { bubbles: true }));
    inputs[1]!.value = 'uvx';
    inputs[1]!.dispatchEvent(new Event('input', { bubbles: true }));
    inputs[2]!.value = 'mcp-search';
    inputs[2]!.dispatchEvent(new Event('input', { bubbles: true }));
    await flushUi();

    const saveBtn = Array.from(host!.querySelectorAll('button')).find((b) =>
      b.textContent?.trim() === 'Save',
    );
    saveBtn?.click();
    await flushUi();
    expect(apiMocks.addMcpServer).toHaveBeenCalledWith(
      { name: 'search', transport: 'stdio', command: 'uvx', args: ['mcp-search'] },
      '/repo',
    );

    const removeBtn = Array.from(host!.querySelectorAll('button')).find((b) =>
      b.textContent?.trim() === 'Delete',
    );
    removeBtn?.click();
    await flushUi();
    expect(apiMocks.removeMcpServer).toHaveBeenCalledWith('docs', '/repo');
  });
});

describe('SuperAgentPanel', () => {
  beforeEach(() => {
    apiMocks.experimentalFeatures = [];
    apiMocks.listSuperAgentEvaluations.mockResolvedValue([]);
    apiMocks.connectSuperAgentEvents.mockReturnValue({ close: () => {} });
  });

  it('shows restart hint when enabling flag still returns 40423 until restart', async () => {
    apiMocks.getSuperAgentStatus.mockRejectedValue(
      new DaemonApiError({ code: 40423, msg: 'disabled', requestId: 'req-1' }),
    );
    apiMocks.setExperimentalFlag.mockImplementation(() => {
      apiMocks.experimentalFeatures = [{ id: 'superagent', enabled: true, active: false }];
      return Promise.resolve(true);
    });

    mountComponent(SuperAgentPanel);
    await flushUi();

    expect(host?.textContent).toContain('SuperAgent experimental flag is currently disabled.');
    const enableBtn = Array.from(host!.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Enable SuperAgent'),
    );
    enableBtn?.click();
    await flushUi();

    expect(apiMocks.setExperimentalFlag).toHaveBeenCalledWith('superagent', true);
    expect(host?.textContent).toContain('Restart Kimi Code to activate the background runtime.');
  });

  it('renders setup diagnostics, gates ticket actions by stage, forwards attention_id, filters evaluations, and reacts to WS snapshots', async () => {
    let socketHandlers: SuperAgentSocketHandlers | undefined;
    const closeMock = vi.fn<() => void>();
    apiMocks.connectSuperAgentEvents.mockImplementation((handlers) => {
      socketHandlers = handlers;
      return { close: closeMock };
    });
    apiMocks.getSuperAgentStatus.mockResolvedValue({
      paused: false,
      accept_mode: 'observe',
      last_event_seq: 1,
      setup: {
        ready: false,
        problems: [{ code: 'empty_allowlist', detail: 'Add allowed sender', setting: 'superagent.allowed' }],
      },
      tickets: { open: 2, ended: 1, attention: 1, review: 0, working: 1, idle: 0 },
    } as AppSuperAgentStatus);
    apiMocks.getSuperAgentHealth.mockResolvedValue({ entries: [] } as AppSuperAgentHealth);
    apiMocks.getSuperAgentPolicy.mockResolvedValue({ accept_mode: 'observe' } as AppSuperAgentPolicy);
    apiMocks.listSuperAgentTickets.mockResolvedValue([
      {
        id: 't-1',
        title: 'Fix typo in docs',
        stage: 'person',
        action: 'answer',
        attention: { id: 'att-9', status: 'pending', question: 'Proceed with fix?' },
      } as AppSuperAgentTicket,
      {
        id: 't-2',
        title: 'Closed task',
        stage: 'ended',
        ended: { at: 10, outcome: 'stopped', reason: 'done' },
      } as AppSuperAgentTicket,
    ]);
    apiMocks.listSuperAgentSources.mockResolvedValue([
      { id: 'github', kind: 'github' } as AppSuperAgentSource,
    ]);
    apiMocks.listSuperAgentEvaluations.mockResolvedValue([
      {
        id: 'ev-1',
        thread_key: 'gh#12',
        trigger_ids: ['tr-1'],
        state: 'decided',
        decision: { kind: 'ignore', reason: 'observe mode', would_accept: true, title: 'Fix typo' },
      },
    ]);
    apiMocks.runSuperAgentTicketAction.mockResolvedValue({ applied: true });
    apiMocks.pollSuperAgentSource.mockRejectedValueOnce(new Error('network down'));

    mountComponent(SuperAgentPanel);
    await flushUi();

    expect(host?.textContent).toContain('superagent.allowed');
    expect(host?.textContent).toContain('Add allowed sender');
    expect(host?.textContent).toContain('Fix typo');
    expect(host?.textContent).toContain('would accept');

    const buttonsText = Array.from(host!.querySelectorAll('button')).map((b) => b.textContent?.trim());
    expect(buttonsText).toContain('Stop');
    expect(buttonsText).toContain('Resume');

    const replyBtn = Array.from(host!.querySelectorAll<HTMLButtonElement>('button')).find(
      (b) => b.textContent?.trim() === 'Submit answer',
    );
    expect(replyBtn?.disabled).toBe(true);

    const answerInput = host!.querySelector<HTMLInputElement>('.sa-panel__answer-row input')!;
    answerInput.value = 'Yes, fix it';
    answerInput.dispatchEvent(new Event('input', { bubbles: true }));
    await flushUi();

    expect(replyBtn?.disabled).toBe(false);
    replyBtn?.click();
    await flushUi();
    expect(apiMocks.runSuperAgentTicketAction).toHaveBeenCalledWith('t-1', 'answer', {
      answer: 'Yes, fix it',
      attention_id: 'att-9',
    });

    const wouldAcceptBtn = Array.from(host!.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Would accept',
    );
    wouldAcceptBtn?.click();
    await flushUi();
    expect(apiMocks.listSuperAgentEvaluations).toHaveBeenCalledWith({
      decision: 'would_accept',
      limit: 20,
    });

    const pollBtn = Array.from(host!.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Poll now',
    );
    pollBtn?.click();
    await flushUi();
    expect(host?.textContent).toContain('network down');

    const callsBeforeSnapshot = apiMocks.getSuperAgentStatus.mock.calls.length;
    socketHandlers?.onSnapshot?.({
      generated_at: 100,
      status: {
        paused: false,
        accept_mode: 'observe',
        last_event_seq: 2,
        tickets: { open: 2, ended: 1, attention: 1, review: 0, working: 1, idle: 0 },
      },
    } as AppSuperAgentSnapshot);
    await flushUi();
    expect(apiMocks.getSuperAgentStatus.mock.calls.length).toBeGreaterThan(callsBeforeSnapshot);

    app?.unmount();
    app = undefined;
    expect(closeMock).toHaveBeenCalledTimes(1);
  });
});

describe('StatusPanel parity', () => {
  it('shows the current session id and its context status', async () => {
    const status: ConversationStatus = {
      model: 'stub',
      modelId: 'stub',
      ctxUsed: 250,
      ctxMax: 1000,
      permission: 'manual',
      branch: 'main',
      cwd: '/work',
      isGitRepo: true,
    };
    mountComponent(StatusPanel, {
      status,
      sessionId: 'session-parity',
      thinking: 'off',
      planMode: false,
    });
    await flushUi();

    expect(document.body.textContent).toContain('session-parity');
    expect(document.body.textContent).toContain('250');
  });
});

describe('GlobalLoading parity', () => {
  it('shows the boot stage and retry count', async () => {
    mountComponent(GlobalLoading, { stage: 'auth', retries: 2 });
    await flushUi();

    expect(host?.textContent).toContain('Checking sign-in');
    expect(host?.textContent).toContain('retry 2');
  });
});

describe('StatusPanel mode rows', () => {
  it('shows plan and swarm modes in the status panel', async () => {
    const status: ConversationStatus = {
      model: 'stub',
      modelId: 'stub',
      ctxUsed: 0,
      ctxMax: 0,
      permission: 'manual',
      branch: 'main',
      cwd: '/work',
      isGitRepo: true,
    };
    mountComponent(StatusPanel, {
      status,
      sessionId: 'session-parity',
      thinking: 'off',
      planMode: true,
      swarmMode: true,
    });
    await flushUi();

    const planLabel = [...document.querySelectorAll('dt')].find((el) => el.textContent === 'Plan mode');
    expect(planLabel?.parentElement?.querySelector('dd')?.textContent).toBe('on');
    const swarmLabel = [...document.querySelectorAll('dt')].find((el) => el.textContent === 'Swarm mode');
    expect(swarmLabel?.parentElement?.querySelector('dd')?.textContent).toBe('on');
  });
});

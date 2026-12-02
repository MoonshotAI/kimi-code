// @vitest-environment jsdom
import { createApp, h, nextTick, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '@moonshot-ai/app-i18n';
import { IconResolverKey } from '@moonshot-ai/app-ui';
import {
  DaemonApiError,
  type AppMcpManagedServer,
  type AppMcpServerCreateInput,
  type AppMcpServerInspection,
  type AppMcpServerTestResult,
  type AppSuperAgentHealth,
  type AppSuperAgentPolicy,
  type AppSuperAgentSource,
  type AppSuperAgentStatus,
  type AppSuperAgentTicket,
} from '@moonshot-ai/app-core/api';
import McpPanel from '../src/settings/McpPanel.vue';
import SuperAgentPanel from '../src/settings/SuperAgentPanel.vue';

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
  pauseSuperAgent: vi.fn<() => Promise<{ paused: boolean }>>(),
  resumeSuperAgent: vi.fn<() => Promise<{ paused: boolean }>>(),
  runSuperAgentTicketAction: vi.fn<(id: string, action: string, body?: { answer?: string }) => Promise<{ applied: boolean }>>(),
  setExperimentalFlag: vi.fn<(id: string, on: boolean) => Promise<boolean>>(),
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
    pauseSuperAgent: apiMocks.pauseSuperAgent,
    resumeSuperAgent: apiMocks.resumeSuperAgent,
    runSuperAgentTicketAction: apiMocks.runSuperAgentTicketAction,
  }),
}));

vi.mock('@moonshot-ai/app-client/stores', () => ({
  configStore: () => ({
    setExperimentalFlag: apiMocks.setExperimentalFlag,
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
  it('shows enable action on 40423 and turns on the experimental flag', async () => {
    apiMocks.getSuperAgentStatus.mockRejectedValueOnce(
      new DaemonApiError({ code: 40423, msg: 'disabled', requestId: 'req-1' }),
    );
    apiMocks.setExperimentalFlag.mockResolvedValue(true);
    apiMocks.getSuperAgentStatus.mockResolvedValue({
      paused: false,
      tickets: { open: 1, attention: 1, working: 0 },
    } as AppSuperAgentStatus);
    apiMocks.getSuperAgentHealth.mockResolvedValue({ entries: [] } as AppSuperAgentHealth);
    apiMocks.getSuperAgentPolicy.mockResolvedValue({ accept_mode: 'observe' } as AppSuperAgentPolicy);
    apiMocks.listSuperAgentTickets.mockResolvedValue([
      {
        id: 't-1',
        title: 'Fix typo in docs',
        stage: 'attention',
        attention: { status: 'pending', question: 'Proceed with fix?' },
      } as AppSuperAgentTicket,
    ]);
    apiMocks.listSuperAgentSources.mockResolvedValue([
      { id: 'github', kind: 'github' } as AppSuperAgentSource,
    ]);
    apiMocks.runSuperAgentTicketAction.mockResolvedValue({ applied: true });

    mountComponent(SuperAgentPanel);
    await flushUi();

    const enableBtn = Array.from(host!.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Enable SuperAgent'),
    );
    expect(enableBtn).toBeDefined();
    enableBtn?.click();
    await flushUi();

    expect(apiMocks.setExperimentalFlag).toHaveBeenCalledWith('superagent', true);
    expect(host?.textContent).toContain('Fix typo in docs');

    const answerInput = host!.querySelector<HTMLInputElement>('.sa-panel__answer-row input')!;
    answerInput.value = 'Yes, fix it';
    answerInput.dispatchEvent(new Event('input', { bubbles: true }));
    await flushUi();

    const replyBtn = Array.from(host!.querySelectorAll('button')).find((b) =>
      b.textContent?.trim() === 'Submit answer',
    );
    replyBtn?.click();
    await flushUi();
    expect(apiMocks.runSuperAgentTicketAction).toHaveBeenCalledWith('t-1', 'answer', {
      answer: 'Yes, fix it',
    });
  });
});

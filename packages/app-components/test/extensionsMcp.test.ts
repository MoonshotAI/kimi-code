// @vitest-environment jsdom
import { createApp, h, nextTick, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '@moonshot-ai/app-i18n';
import { IconResolverKey } from '@moonshot-ai/app-ui';
import { getIcon, type IconName } from '@moonshot-ai/app-ui/icons';
import { DaemonApiError, type AppMcpEntriesQuery, AppMcpEntry, type AppPluginSummary } from '@moonshot-ai/app-core/api';
import { initClientApi, resetClientApi, setKimiClientDeps } from '@moonshot-ai/app-client/client';
import { createFakeKimiWebApi } from '@moonshot-ai/app-client/testing';
import { __resetMcpAuthorizationForTests, __resetPluginsForTests, usePlugins } from '@moonshot-ai/app-client/composables';

const fakes = vi.hoisted(() => ({
  workspaces: [
    { id: 'p-1', name: 'KC 项目 1', root: '/work/kimi-code' },
    { id: 'p-ssh', name: 'remote-box', root: '/srv/app', hostId: 'ssh-1' },
  ],
  track: vi.fn(),
  toast: vi.fn(),
}));

vi.mock('@moonshot-ai/app-client/stores', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@moonshot-ai/app-client/stores')>();
  return {
    ...actual,
    workspacesStore: () => ({ workspacesView: fakes.workspaces }),
    hostsStore: () => ({ hosts: [], unavailable: () => false }),
  };
});

vi.mock('@moonshot-ai/app-client/contracts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@moonshot-ai/app-client/contracts')>();
  return {
    ...actual,
    track: (event: string, payload?: Record<string, unknown>) => fakes.track(event, payload),
  };
});

vi.mock('@moonshot-ai/app-client/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@moonshot-ai/app-client/client')>();
  return {
    ...actual,
    connectEventsIfNeeded: vi.fn(),
    toast: (options: unknown) => fakes.toast(options),
  };
});

import ExtensionsView from '../src/extensions/ExtensionsView.vue';

const apiMock = {
  listPluginMarketplace: vi.fn(),
  listPlugins: vi.fn(),
  listCapabilities: vi.fn(),
  getPluginInfo: vi.fn(),
  getMcpAuthStatuses: vi.fn(),
  inspectMcpAuthStatuses: vi.fn(),
  beginMcpAuth: vi.fn(),
  completeMcpAuth: vi.fn(),
  cancelMcpAuth: vi.fn(),
  listSkillEntries: vi.fn(),
  listMcpEntries: vi.fn(),
  readMcpEntry: vi.fn(),
  parseMcpEntries: vi.fn(),
  testMcpEntry: vi.fn(),
  saveMcpEntries: vi.fn(),
  setMcpEntryEnabled: vi.fn(),
  deleteMcpEntry: vi.fn(),
};

setKimiClientDeps({ t: (key) => key });

let app: App | null = null;
let host: HTMLDivElement;
let authByName: Record<string, string>;

function pluginSummary(id: string, displayName: string): AppPluginSummary {
  return {
    id,
    displayName,
    enabled: true,
    state: 'ok',
    skillCount: 0,
    mcpServerCount: 1,
    enabledMcpServerCount: 1,
    hookCount: 0,
    commandCount: 0,
    hasErrors: false,
    source: 'local-path',
    origin: 'marketplace',
    installedAt: '2026-01-01T00:00:00Z',
  };
}

function entry(overrides: Partial<AppMcpEntry>): AppMcpEntry {
  return {
    name: 'server',
    source: 'custom',
    scope: 'global',
    transport: 'stdio',
    summary: 'npx -y server',
    enabled: true,
    editable: true,
    managed: false,
    ...overrides,
  };
}

function globalEntries(): AppMcpEntry[] {
  return [
    entry({ name: 'pg', summary: 'npx -y pg' }),
    entry({ name: 'linear', transport: 'http', summary: 'https://mcp.example.com/linear' }),
  ];
}

function fixedEntries(): AppMcpEntry[] {
  return [
    entry({
      name: 'plugin-acme:tools',
      source: 'plugin',
      description: 'Acme 内部工具服务',
      transport: 'http',
      summary: 'https://api.example.com/mcp',
      editable: false,
      plugin: { id: 'acme', name: 'Acme Tools' },
    }),
    entry({
      name: 'org-policy',
      source: 'managed',
      transport: 'http',
      summary: 'https://org.example.com/mcp',
      editable: false,
      managed: true,
    }),
  ];
}

async function settle(): Promise<void> {
  for (let index = 0; index < 8; index += 1) await nextTick();
}

async function mountView(): Promise<void> {
  app = createApp({ render: () => h(ExtensionsView) });
  app.use(createKimiI18n({ locale: 'zh' }));
  app.provide(IconResolverKey, (name) => getIcon(name as IconName)?.component);
  app.mount(host);
  await settle();
}

async function openMcpTab(): Promise<void> {
  [...host.querySelectorAll<HTMLButtonElement>('.ext-page-tab')]
    .find((tab) => tab.textContent?.trim() === '已安装')!
    .click();
  await settle();
  [...host.querySelectorAll<HTMLButtonElement>('.ext-kind-tab')]
    .find((tab) => tab.textContent?.includes('MCP'))!
    .click();
  await settle();
}

function group(key: string): HTMLElement | null {
  return host.querySelector<HTMLElement>(`[data-mcp-group="${key}"]`);
}

function rowByTitle(title: string): HTMLElement {
  const row = [...host.querySelectorAll<HTMLElement>('.ext-item')]
    .find((item) => item.querySelector('.ext-item__name')?.textContent?.trim() === title);
  expect(row, title).toBeDefined();
  return row!;
}

function dialog(): HTMLElement | null {
  return document.body.querySelector<HTMLElement>('#mcp-entry-form')?.closest<HTMLElement>('[role="dialog"]') ?? null;
}

function dialogButton(label: string): HTMLButtonElement {
  const button = [...(dialog()?.querySelectorAll<HTMLButtonElement>('button') ?? [])]
    .find((item) => item.textContent?.trim().includes(label));
  expect(button, label).toBeDefined();
  return button!;
}

async function openAddMcpDialog(): Promise<void> {
  host.querySelector<HTMLButtonElement>('.ext-add-btn')!.click();
  await settle();
}

async function typeJson(value: string): Promise<void> {
  const textarea = dialog()!.querySelector<HTMLTextAreaElement>('textarea')!;
  textarea.value = value;
  textarea.dispatchEvent(new Event('input', { bubbles: true }));
  await vi.advanceTimersByTimeAsync(350);
  await settle();
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('ResizeObserver', class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  });
  vi.spyOn(window, 'open').mockImplementation(() => null);
  fakes.track.mockReset();
  fakes.toast.mockReset();
  initClientApi(createFakeKimiWebApi(apiMock as never));
  __resetPluginsForTests();
  __resetMcpAuthorizationForTests();
  const plugins = usePlugins();
  plugins.state.installed = [];
  plugins.state.entries = [];
  plugins.state.capabilities = [];
  plugins.state.loaded = false;
  plugins.state.unsupported = false;
  plugins.state.capabilitiesUnsupported = false;

  authByName = {};
  apiMock.listPluginMarketplace.mockResolvedValue([]);
  apiMock.listPlugins.mockResolvedValue([pluginSummary('acme', 'Acme Tools')]);
  apiMock.listCapabilities.mockResolvedValue([]);
  apiMock.listSkillEntries.mockResolvedValue([]);
  apiMock.getMcpAuthStatuses.mockResolvedValue([]);
  apiMock.inspectMcpAuthStatuses.mockImplementation(async (locators: ({ source: 'global'; name: string } | { source: 'plugin'; pluginId: string; serverName: string })[]) =>
    locators.map((item) => {
      const runtimeName = item.source === 'plugin' ? `plugin-${item.pluginId}:${item.serverName}` : item.name;
      return { name: runtimeName, authStatus: authByName[runtimeName] ?? 'not-applicable' };
    }),
  );
  apiMock.beginMcpAuth.mockResolvedValue({ status: 'authorization-required', flowId: 'flow-1', authorizationUrl: 'https://auth.example.com/authorize' });
  apiMock.completeMcpAuth.mockImplementation(() => new Promise(() => {}));
  apiMock.cancelMcpAuth.mockResolvedValue(null);
  apiMock.listMcpEntries.mockImplementation(async (query?: AppMcpEntriesQuery) => {
    if (query?.sources?.includes('custom')) {
      if (query.projectId === 'p-1') {
        return [entry({
          name: 'proj-pg',
          scope: 'project',
          projectId: 'p-1',
          projectDir: '/work/kimi-code',
          configPath: '/work/kimi-code/.mcp.json',
          summary: 'npx -y proj-pg',
        })];
      }
      return globalEntries();
    }
    return fixedEntries();
  });
  apiMock.setMcpEntryEnabled.mockImplementation(async (_target: unknown, name: string, enabled: boolean) =>
    entry({ name, enabled }),
  );
  apiMock.readMcpEntry.mockResolvedValue({
    name: 'proj-pg',
    scope: 'project',
    configPath: '/work/kimi-code/.mcp.json',
    entry: { command: 'npx', args: ['-y', 'proj-pg'] },
  });
  apiMock.parseMcpEntries.mockImplementation(async (text: string) => {
    if (text.includes('bad-json')) {
      return { servers: [], errors: [{ code: 'invalid-json', message: 'Unexpected token' }] };
    }
    if (text.includes('"sse"')) {
      return { servers: [], errors: [{ server: 'legacy', code: 'unsupported-type', field: 'type', message: 'SSE unsupported' }] };
    }
    const parsed = JSON.parse(text) as { mcpServers: Record<string, Record<string, unknown>> };
    const servers = Object.entries(parsed.mcpServers).map(([name, value]) => ({ name, transport: 'stdio' as const, entry: value }));
    return { servers, errors: [] };
  });
  apiMock.testMcpEntry.mockResolvedValue({ status: 'connected', message: 'ok', toolCount: 2 });
  apiMock.saveMcpEntries.mockResolvedValue([entry({ name: 'pg' })]);

  host = document.createElement('div');
  document.body.append(host);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  app?.unmount();
  app = null;
  resetClientApi();
  host.remove();
  document.body.innerHTML = '';
});

describe('ExtensionsView MCP tab', () => {
  it('shows custom, plugin, and managed groups with transport summaries and read-only states', async () => {
    await mountView();
    await openMcpTab();

    expect(host.querySelector('.ext-add-btn')?.textContent?.trim()).toBe('添加 MCP');
    expect(host.querySelector('.ext-group-title__count')).toBeNull();
    expect(group('custom')?.querySelectorAll('.ext-item')).toHaveLength(2);
    expect(group('plugin')?.querySelectorAll('.ext-item')).toHaveLength(1);
    expect(group('managed')?.querySelectorAll('.ext-item')).toHaveLength(1);

    const pg = rowByTitle('pg');
    expect(pg.textContent).toContain('本地');
    expect(pg.textContent).toContain('npx -y pg');
    expect(pg.querySelector('.mcp-row__description')).toBeNull();
    expect(pg.querySelector('[role="switch"]')).not.toBeNull();

    const pluginRow = rowByTitle('tools');
    expect(pluginRow.textContent).toContain('来自 Acme Tools');
    expect(pluginRow.querySelector('.mcp-row__description')?.textContent).toBe('Acme 内部工具服务');
    expect(pluginRow.querySelector('.mcp-row__endpoint')?.textContent).toContain('https://api.example.com/mcp');
    expect(pluginRow.querySelector('[role="switch"]')).toBeNull();

    const groupTitles = [...host.querySelectorAll('[data-mcp-group] .ext-group-title')].map((el) => el.textContent?.trim());
    expect(groupTitles).toEqual(['自定义服务器', '企业', '来自插件']);

    const managedRow = rowByTitle('org-policy');
    expect(group('managed')?.contains(managedRow)).toBe(true);
    expect(managedRow.querySelector('[role="switch"]')).toBeNull();
    expect(managedRow.querySelector('.ext-row-menu')).toBeNull();
  });

  it('switches scope to one project and shows only its custom servers', async () => {
    await mountView();
    await openMcpTab();
    apiMock.listMcpEntries.mockClear();

    host.querySelector<HTMLButtonElement>('.ext-scope__trigger')!.click();
    await settle();
    [...document.body.querySelectorAll<HTMLElement>('.ext-scope__menu .ui-menu-item')][1]!.click();
    await settle();
    [...document.body.querySelectorAll<HTMLElement>('.ext-scope__submenu .ui-menu-item')][0]!.click();
    await settle();

    expect(apiMock.listMcpEntries).toHaveBeenCalledWith({ sources: ['custom'], scopes: ['project'], projectId: 'p-1' });
    expect(group('custom')?.textContent).toContain('proj-pg');
    expect(group('custom')?.textContent).not.toContain('linear');
    expect(rowByTitle('proj-pg').querySelector('.ext-tag')?.textContent?.trim()).toBe('kimi-code');
    expect(group('plugin')?.textContent).toContain('tools');
    expect(group('managed')?.textContent).toContain('org-policy');
  });

  it('toggles a custom server and dims the row', async () => {
    await mountView();
    await openMcpTab();

    rowByTitle('pg').querySelector<HTMLButtonElement>('[role="switch"]')!.click();
    await settle();

    expect(apiMock.setMcpEntryEnabled).toHaveBeenCalledWith({ scope: 'global' }, 'pg', false);
    expect(rowByTitle('pg').classList.contains('ext-item--dimmed')).toBe(true);
    expect(fakes.track).toHaveBeenCalledWith('extensions_manage_action', {
      object_type: 'mcp',
      origin: 'custom',
      scope: 'global',
      action: 'disable',
    });
  });

  it('surfaces OAuth status and actions inline like plugin details for both custom and plugin HTTP servers', async () => {
    authByName = { linear: 'oauth-required', 'plugin-acme:tools': 'oauth-required' };
    const actionButtons = (title: string) =>
      [...rowByTitle(title).querySelectorAll<HTMLButtonElement>('.ext-item__actions button')]
        .map((item) => item.textContent?.trim() ?? '')
        .filter((text) => text !== '');
    await mountView();
    await openMcpTab();
    await vi.waitFor(() => expect(actionButtons('tools')).toEqual(['授权']));
    expect(actionButtons('linear')).toEqual(['授权']);
    expect(rowByTitle('linear').querySelector('.ext-item__status')).toBeNull();

    [...rowByTitle('tools').querySelectorAll<HTMLButtonElement>('button')]
      .find((item) => item.textContent?.trim() === '授权')!
      .click();
    await settle();
    expect(apiMock.beginMcpAuth).toHaveBeenCalledWith({ source: 'plugin', pluginId: 'acme', serverName: 'tools' });
    expect(rowByTitle('tools').querySelector('.ext-item__title .mcp-row__auth-status')?.textContent).toContain('等待授权');
    expect(actionButtons('tools')).toEqual(['打开授权链接', '取消授权']);

    authByName = { linear: 'oauth-authorized', 'plugin-acme:tools': 'oauth-required' };
    apiMock.getMcpAuthStatuses.mockImplementation(async () =>
      Object.entries(authByName).map(([name, authStatus]) => ({ name, authStatus: authStatus as never })),
    );
    [...rowByTitle('linear').querySelectorAll<HTMLButtonElement>('button')]
      .find((item) => item.textContent?.trim() === '授权')!
      .click();
    await settle();
    expect(apiMock.beginMcpAuth).toHaveBeenCalledWith({ source: 'global', name: 'linear' });
  });

  it('shows a refresh failure toast with retry when a config file is broken', async () => {
    apiMock.listMcpEntries.mockRejectedValue(new DaemonApiError({
      code: 40001,
      msg: 'Invalid JSON in /work/broken/.mcp.json',
      requestId: 'req-1',
    }));
    await mountView();
    await openMcpTab();
    await settle();

    expect(fakes.toast).toHaveBeenCalledWith(expect.objectContaining({
      layout: 'bar',
      title: '刷新失败',
      actions: [expect.objectContaining({ label: '重试' })],
    }));
    expect(fakes.toast.mock.calls[0]![0]).not.toHaveProperty('message');
    expect(host.querySelector('.ext-load-error__title')?.textContent).toBe('列表加载失败');
    const detailsButton = [...host.querySelectorAll<HTMLButtonElement>('.ext-load-error button')]
      .find((button) => button.textContent?.includes('查看错误信息'))!;
    detailsButton.click();
    await settle();
    expect(document.body.querySelector('.ext-load-error__raw')?.textContent).toContain('/work/broken/.mcp.json');
  });

  it('opens the add MCP dialog from the inline empty custom section action', async () => {
    apiMock.listMcpEntries.mockResolvedValue([]);
    await mountView();
    await openMcpTab();

    const custom = group('custom')!;
    expect(custom.textContent).toContain('还没有自定义 MCP，可以按命令或地址添加');
    const addButton = [...custom.querySelectorAll<HTMLButtonElement>('button')]
      .find((button) => button.textContent?.trim() === '添加 MCP')!;
    addButton.click();
    await settle();

    expect(dialog()).not.toBeNull();
  });

  it('validates pasted JSON, rejects type sse, and saves after a needs-auth test passes', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    apiMock.testMcpEntry.mockResolvedValue({ status: 'needs-auth', message: 'OAuth required' });
    await mountView();
    await openMcpTab();

    await openAddMcpDialog();
    await settle();
    expect(dialogButton('保存').disabled).toBe(true);

    await typeJson('bad-json');
    expect(dialog()!.textContent).toContain('JSON 格式错误');
    expect(dialogButton('保存').disabled).toBe(true);

    await typeJson('{"mcpServers":{"legacy":{"type":"sse","url":"https://example.com/sse"}}}');
    expect(dialog()!.textContent).toContain('暂不支持 SSE（旧协议），请改用 HTTP 地址');
    expect(dialogButton('保存').disabled).toBe(true);

    const payload = JSON.stringify({ mcpServers: { docs: { command: 'npx', args: ['-y', '@example/docs'] } } });
    await typeJson(payload);
    expect(dialogButton('保存').disabled).toBe(false);

    dialogButton('保存').click();
    await vi.advanceTimersByTimeAsync(10);
    await settle();

    expect(apiMock.testMcpEntry).toHaveBeenCalledWith(
      { name: 'docs', entry: { command: 'npx', args: ['-y', '@example/docs'] } },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(apiMock.saveMcpEntries).toHaveBeenCalledWith(
      { scope: 'global' },
      'create',
      [{ name: 'docs', entry: { command: 'npx', args: ['-y', '@example/docs'] } }],
    );
    expect(dialog()).toBeNull();
    expect(fakes.toast).toHaveBeenCalledWith(expect.objectContaining({ variant: 'success', title: 'MCP 配置已保存' }));
    expect(fakes.track).toHaveBeenCalledWith('extensions_custom_add_result', { kind: 'mcp', result: 'success' });
  });

  it('keeps the dialog open and does not save when the connection test fails', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    apiMock.testMcpEntry.mockResolvedValue({ status: 'failed', message: 'connect ECONNREFUSED 127.0.0.1:9999' });
    await mountView();
    await openMcpTab();
    await openAddMcpDialog();
    await settle();

    await typeJson('{"mcpServers":{"down":{"url":"http://127.0.0.1:9999/mcp"}}}');
    dialogButton('保存').click();
    await vi.advanceTimersByTimeAsync(10);
    await settle();

    expect(dialog()).not.toBeNull();
    expect(dialog()!.textContent).toContain('connect ECONNREFUSED');
    expect(dialog()!.textContent).toContain('复制错误详情');
    expect(apiMock.saveMcpEntries).not.toHaveBeenCalled();
  });

  it('aborts an in-flight test when cancelling and never saves', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let aborted = false;
    apiMock.testMcpEntry.mockImplementation((_input: unknown, options?: { signal?: AbortSignal }) =>
      new Promise((_resolve, reject) => {
        options?.signal?.addEventListener('abort', () => {
          aborted = true;
          reject(new DOMException('Aborted', 'AbortError'));
        });
      }),
    );
    await mountView();
    await openMcpTab();
    await openAddMcpDialog();
    await settle();

    await typeJson('{"mcpServers":{"slow":{"command":"sleep","args":["30"]}}}');
    dialogButton('保存').click();
    await vi.advanceTimersByTimeAsync(10);
    await settle();
    expect(dialogButton('正在测试连接').disabled).toBe(true);

    dialogButton('取消').click();
    await settle();

    expect(aborted).toBe(true);
    expect(dialog()).toBeNull();
    expect(apiMock.saveMcpEntries).not.toHaveBeenCalled();
  });

  it('explains which scope already has the server on a 40944 conflict', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    apiMock.saveMcpEntries.mockRejectedValue(new DaemonApiError({
      code: 40944,
      msg: 'MCP server "pg" already exists',
      requestId: 'req-2',
      details: { conflicts: [{ name: 'pg', source: 'custom', scope: 'global', configPath: '/home/u/.kimi-code/mcp.json' }] },
    }));
    await mountView();
    await openMcpTab();
    await openAddMcpDialog();
    await settle();

    await typeJson('{"mcpServers":{"pg":{"command":"npx"}}}');
    dialogButton('保存').click();
    await vi.advanceTimersByTimeAsync(10);
    await settle();

    expect(dialog()!.textContent).toContain('服务器「pg」已存在于全局配置');
  });

  it('opens the edit dialog with the current entry, blocks renaming, and updates the project file', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await mountView();
    await openMcpTab();
    host.querySelector<HTMLButtonElement>('.ext-scope__trigger')!.click();
    await settle();
    [...document.body.querySelectorAll<HTMLElement>('.ext-scope__menu .ui-menu-item')][1]!.click();
    await settle();
    [...document.body.querySelectorAll<HTMLElement>('.ext-scope__submenu .ui-menu-item')][0]!.click();
    await settle();

    rowByTitle('proj-pg').querySelector<HTMLButtonElement>('.ext-item__main')!.click();
    await vi.advanceTimersByTimeAsync(10);
    await settle();

    expect(apiMock.readMcpEntry).toHaveBeenCalledWith({ scope: 'project', projectId: 'p-1' }, 'proj-pg');
    expect(dialog()!.textContent).toContain('编辑 proj-pg');
    expect(dialog()!.querySelector('textarea')!.value).toContain('"proj-pg"');

    await typeJson('{"mcpServers":{"renamed":{"command":"npx"}}}');
    expect(dialog()!.textContent).toContain('编辑时不支持修改服务器名称（proj-pg）');
    expect(dialogButton('保存').disabled).toBe(true);

    await typeJson('{"mcpServers":{"proj-pg":{"command":"npx","args":["-y","proj-pg","--readonly"]}}}');
    expect(dialogButton('保存').disabled).toBe(false);
    dialogButton('保存').click();
    await vi.advanceTimersByTimeAsync(10);
    await settle();

    expect(apiMock.testMcpEntry).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'proj-pg', projectId: 'p-1' }),
      expect.anything(),
    );
    expect(apiMock.saveMcpEntries).toHaveBeenCalledWith(
      { scope: 'project', projectId: 'p-1' },
      'update',
      [{ name: 'proj-pg', entry: { command: 'npx', args: ['-y', 'proj-pg', '--readonly'] } }],
    );
    expect(dialog()).toBeNull();
  });

  it('probes a disabled server without its enabled flag while keeping it disabled on save', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    apiMock.listMcpEntries.mockImplementation(async (query?: AppMcpEntriesQuery) =>
      query?.sources?.includes('custom') ? [entry({ name: 'pg', enabled: false })] : [],
    );
    apiMock.readMcpEntry.mockResolvedValue({
      name: 'pg',
      scope: 'global',
      configPath: '/home/u/.kimi-code/mcp.json',
      entry: { command: 'npx', args: ['-y', 'pg'], enabled: false },
    });
    await mountView();
    await openMcpTab();

    rowByTitle('pg').querySelector<HTMLButtonElement>('.ext-item__main')!.click();
    await vi.advanceTimersByTimeAsync(20);
    await settle();
    dialogButton('保存').click();
    await vi.advanceTimersByTimeAsync(20);
    await settle();

    const testedEntry = apiMock.testMcpEntry.mock.calls[0]?.[0]?.entry as Record<string, unknown>;
    expect(testedEntry.enabled).not.toBe(false);
    expect(apiMock.saveMcpEntries).toHaveBeenCalledWith(
      { scope: 'global' },
      'update',
      [{ name: 'pg', entry: { command: 'npx', args: ['-y', 'pg'], enabled: false } }],
    );
  });

  it('does not test or save when cancelled while pre-submit validation is still running', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let finishParse!: (value: unknown) => void;
    await mountView();
    await openMcpTab();
    await openAddMcpDialog();
    await settle();

    await typeJson('{"mcpServers":{"docs":{"command":"npx"}}}');
    expect(dialogButton('保存').disabled).toBe(false);

    apiMock.parseMcpEntries.mockImplementationOnce(() => new Promise((resolve) => {
      finishParse = resolve;
    }));
    const textarea = dialog()!.querySelector<HTMLTextAreaElement>('textarea')!;
    textarea.value = '{"mcpServers":{"docs":{"command":"npx","args":["-y","docs"]}}}';
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    await nextTick();

    dialogButton('保存').click();
    await vi.advanceTimersByTimeAsync(10);
    dialogButton('取消').click();
    finishParse({ servers: [{ name: 'docs', transport: 'stdio', entry: { command: 'npx', args: ['-y', 'docs'] } }], errors: [] });
    await vi.advanceTimersByTimeAsync(50);
    await settle();

    expect(apiMock.testMcpEntry).not.toHaveBeenCalled();
    expect(apiMock.saveMcpEntries).not.toHaveBeenCalled();
  });

  it('shows a toast and error state instead of stale global rows when switching to a project with a broken config', async () => {
    await mountView();
    await openMcpTab();
    expect(rowByTitle('pg')).toBeDefined();

    apiMock.listMcpEntries.mockImplementation(async (query?: AppMcpEntriesQuery) => {
      if (query?.projectId === 'p-1') {
        throw new DaemonApiError({ code: 40001, msg: 'Invalid JSON in /work/kimi-code/.mcp.json', requestId: 'req-7' });
      }
      return query?.sources?.includes('custom') ? globalEntries() : fixedEntries();
    });
    fakes.toast.mockClear();

    host.querySelector<HTMLButtonElement>('.ext-scope__trigger')!.click();
    await settle();
    [...document.body.querySelectorAll<HTMLElement>('.ext-scope__menu .ui-menu-item')][1]!.click();
    await settle();
    [...document.body.querySelectorAll<HTMLElement>('.ext-scope__submenu .ui-menu-item')][0]!.click();
    await settle();

    expect(fakes.toast).toHaveBeenCalledWith(expect.objectContaining({ title: '刷新失败' }));
    expect(host.querySelector('.ext-item__name')).toBeNull();
    expect(host.querySelector('.ext-load-error__title')?.textContent).toBe('列表加载失败');
    const detailsButton = [...host.querySelectorAll<HTMLButtonElement>('.ext-load-error button')]
      .find((button) => button.textContent?.includes('查看错误信息'))!;
    detailsButton.click();
    await settle();
    expect(document.body.querySelector('.ext-load-error__raw')?.textContent).toContain('/work/kimi-code/.mcp.json');
  });

  it('keeps OAuth state and flows separate for same-named servers in global and project scopes', async () => {
    authByName = { linear: 'oauth-required' };
    apiMock.listMcpEntries.mockImplementation(async (query?: AppMcpEntriesQuery) => {
      if (query?.sources?.includes('custom')) {
        if (query.projectId === 'p-1') {
          return [entry({ name: 'linear', scope: 'project', projectId: 'p-1', projectDir: '/work/kimi-code', transport: 'http', summary: 'https://proj.example.com/mcp' })];
        }
        return [entry({ name: 'linear', transport: 'http', summary: 'https://global.example.com/mcp' })];
      }
      return [];
    });
    apiMock.beginMcpAuth
      .mockResolvedValueOnce({ status: 'authorization-required', flowId: 'flow-global', authorizationUrl: 'https://auth.example.com/global' })
      .mockResolvedValueOnce({ status: 'authorization-required', flowId: 'flow-project', authorizationUrl: 'https://auth.example.com/project' });
    await mountView();
    await openMcpTab();
    await vi.waitFor(() =>
      expect([...rowByTitle('linear').querySelectorAll('button')].some((item) => item.textContent?.trim() === '授权')).toBe(true),
    );

    [...rowByTitle('linear').querySelectorAll<HTMLButtonElement>('button')]
      .find((item) => item.textContent?.trim() === '授权')!
      .click();
    await settle();
    expect(rowByTitle('linear').querySelector('.ext-item__title .mcp-row__auth-status')?.textContent).toContain('等待授权');

    host.querySelector<HTMLButtonElement>('.ext-scope__trigger')!.click();
    await settle();
    [...document.body.querySelectorAll<HTMLElement>('.ext-scope__menu .ui-menu-item')][1]!.click();
    await settle();
    [...document.body.querySelectorAll<HTMLElement>('.ext-scope__submenu .ui-menu-item')][0]!.click();
    await settle();
    await vi.waitFor(() => expect(apiMock.inspectMcpAuthStatuses).toHaveBeenCalledWith([{ source: 'global', name: 'linear' }], { cwd: '/work/kimi-code' }));
    await settle();

    expect([...rowByTitle('linear').querySelectorAll('button')].some((item) => item.textContent?.trim() === '授权')).toBe(true);
    expect(rowByTitle('linear').textContent).not.toContain('等待授权');

    [...rowByTitle('linear').querySelectorAll<HTMLButtonElement>('button')]
      .find((item) => item.textContent?.trim() === '授权')!
      .click();
    await settle();

    expect(apiMock.beginMcpAuth).toHaveBeenCalledTimes(2);
    expect(apiMock.beginMcpAuth).toHaveBeenNthCalledWith(2, { source: 'global', name: 'linear' }, { cwd: '/work/kimi-code' });
  });

  it('emits the authorization result telemetry after the OAuth flow finishes in the browser', async () => {
    authByName = { linear: 'oauth-required' };
    let finishAuth!: () => void;
    apiMock.completeMcpAuth.mockImplementationOnce(() => new Promise<null>((resolve) => {
      finishAuth = () => {
        authByName = { linear: 'oauth-authorized' };
        resolve(null);
      };
    }));
    await mountView();
    await openMcpTab();
    await vi.waitFor(() =>
      expect([...rowByTitle('linear').querySelectorAll('button')].some((item) => item.textContent?.trim() === '授权')).toBe(true),
    );

    [...rowByTitle('linear').querySelectorAll<HTMLButtonElement>('button')]
      .find((item) => item.textContent?.trim() === '授权')!
      .click();
    await settle();
    expect(fakes.track).not.toHaveBeenCalledWith('extensions_auth_result', expect.anything());

    finishAuth();
    await settle();

    expect(fakes.track).toHaveBeenCalledWith('extensions_auth_result', {
      origin: 'custom',
      scope: 'global',
      result: 'success',
    });
  });

  it('deletes a custom MCP server after confirmation and offers no delete for plugin or managed servers', async () => {
    apiMock.deleteMcpEntry.mockResolvedValue({ ok: true });
    await mountView();
    await openMcpTab();

    rowByTitle('org-policy').querySelector<HTMLButtonElement>('[aria-label="更多操作"]')?.click();
    await settle();
    expect(document.body.querySelector('.ext-row-menu__menu')).toBeNull();

    rowByTitle('pg').querySelector<HTMLButtonElement>('[aria-label="更多操作"]')!.click();
    await settle();
    const items = [...document.body.querySelectorAll<HTMLButtonElement>('.ext-row-menu__menu [role="menuitem"]')];
    expect(items.map((item) => item.textContent?.trim())).toEqual(['编辑', '删除']);
    expect(document.body.querySelector('.ext-row-menu__menu [role="separator"]')).not.toBeNull();
    items[1]!.click();
    await settle();

    const confirm = document.body.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(confirm.textContent).toContain('删除 MCP 服务器');
    expect(confirm.textContent).toContain('pg');
    [...confirm.querySelectorAll<HTMLButtonElement>('button')].find((item) => item.textContent?.trim() === '删除')!.click();
    await settle();

    expect(apiMock.deleteMcpEntry).toHaveBeenCalledWith({ scope: 'global' }, 'pg');
    expect(group('custom')?.textContent).not.toContain('pg');
    expect(fakes.toast).toHaveBeenCalledWith(expect.objectContaining({ title: '删除成功' }));
  });

  it('deletes the server from the bottom-left action of the edit dialog after confirmation', async () => {
    apiMock.deleteMcpEntry.mockResolvedValue({ ok: true });
    apiMock.readMcpEntry.mockResolvedValue({
      name: 'pg',
      scope: 'global',
      configPath: '/Users/me/.kimi-code/mcp.json',
      entry: { command: 'npx', args: ['-y', 'pg'] },
    });
    await mountView();
    await openMcpTab();

    rowByTitle('pg').querySelector<HTMLElement>('.ext-item__main')!.click();
    await settle();
    expect(dialog()?.textContent).toContain('编辑 pg');

    const editDialog = dialog()!;
    const deleteButton = [...editDialog.querySelectorAll<HTMLButtonElement>('.ui-dialog__foot button')]
      .find((item) => item.textContent?.trim() === '删除')!;
    expect(deleteButton).toBeDefined();
    deleteButton.click();
    await settle();

    const dialogs = [...document.body.querySelectorAll<HTMLElement>('[role="dialog"]')];
    const confirm = dialogs.find((item) => item.textContent?.includes('删除 MCP 服务器'))!;
    expect(confirm).toBeDefined();
    expect(confirm.textContent).toContain('pg');
    const editOverlay = editDialog.closest<HTMLElement>('.ui-dialog__overlay')!;
    const confirmOverlay = confirm.closest<HTMLElement>('.ui-dialog__overlay')!;
    const zOffset = (el: HTMLElement) => Number(el.style.zIndex.match(/\+\s*(\d+)/)?.[1] ?? 0);
    expect(zOffset(confirmOverlay)).toBeGreaterThan(zOffset(editOverlay));
    [...confirm.querySelectorAll<HTMLButtonElement>('button')].find((item) => item.textContent?.trim() === '删除')!.click();
    await settle();

    expect(apiMock.deleteMcpEntry).toHaveBeenCalledWith({ scope: 'global' }, 'pg');
    expect(dialog()).toBeNull();
    expect(group('custom')?.textContent).not.toContain('pg');
    expect(fakes.toast).toHaveBeenCalledWith(expect.objectContaining({ title: '删除成功' }));
  });
});

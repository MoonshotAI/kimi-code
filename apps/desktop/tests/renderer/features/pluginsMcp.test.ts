// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { computed, createApp, h, nextTick, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '../../../src/renderer/i18n';
import { IconResolverKey } from '../../../src/renderer/ui';
import { getIcon, type IconName } from '../../../src/renderer/ui/icons/icons';
import { DaemonApiError, type AppMcpEntriesQuery, AppMcpEntry, type AppPluginSummary } from '../../../src/renderer/core/api';
import { initClientApi, onToast, resetClientApi, setKimiClientDeps } from '../../../src/renderer/client/client';
import { setProductTracker } from '../../../src/renderer/client/contracts';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing';
import { __resetMcpAuthorizationForTests, __resetPluginsForTests, usePlugins } from '../../../src/renderer/client/composables';

const fakes = vi.hoisted(() => ({
  workspaces: [
    { id: 'p-1', name: 'KC 项目 1', root: '/work/kimi-code' },
    { id: 'p-ssh', name: 'remote-box', root: '/srv/app', hostId: 'ssh-1' },
  ] as { id: string; name: string; root: string; hostId?: string }[],
  activeWorkspaceId: null as string | null,
  track: vi.fn(),
  toast: vi.fn(),
}));

vi.mock('../../../src/renderer/client/composables', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/renderer/client/composables')>();
  return {
    ...actual,
    useKimiConnection: () => ({ connectEventsIfNeeded: vi.fn() }),
    useWorkspaceViews: () => ({
      workspacesView: computed(() => fakes.workspaces),
      visibleWorkspace: computed(() => fakes.workspaces.find((item) => item.id === fakes.activeWorkspaceId) ?? null),
    }),
  };
});

vi.mock('../../../src/renderer/client/stores', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/renderer/client/stores')>();
  return {
    ...actual,
    workspacesStore: () => ({ fsHome: null }),
    hostsStore: () => ({ hosts: [], unavailable: () => false }),
  };
});

vi.mock('../../../src/renderer/markdown', () => ({
  Markdown: { props: ['text'], template: '<div class="mock-markdown">{{ text }}</div>' },
}));

import ExtensionsView from '../../../src/renderer/features/plugins/ExtensionsView.vue';

const apiMock = {
  listPluginMarketplace: vi.fn(),
  listPlugins: vi.fn(),
  installPlugin: vi.fn(),
  listCapabilities: vi.fn(),
  getPluginInfo: vi.fn(),
  getMcpAuthStatuses: vi.fn(),
  inspectMcpAuthStatuses: vi.fn(),
  beginMcpAuth: vi.fn(),
  completeMcpAuth: vi.fn(),
  cancelMcpAuth: vi.fn(),
  resetMcpAuth: vi.fn(),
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
  [...host.querySelectorAll<HTMLButtonElement>('.ui-page-tabs__tab')]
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

function testBanner(): HTMLElement {
  const banner = dialog()?.querySelector<HTMLElement>('.mcp-form__test-result');
  expect(banner).toBeDefined();
  return banner!;
}

function serverRows(): HTMLElement[] {
  return [...(dialog()?.querySelectorAll<HTMLElement>('.mcp-form__server-row') ?? [])];
}

function reasonLines(): string[] {
  return [...testBanner().querySelectorAll<HTMLElement>('.mcp-form__test-reason')]
    .map((item) => item.textContent?.trim() ?? '');
}

function serversJson(names: readonly string[]): string {
  return JSON.stringify({
    mcpServers: Object.fromEntries(names.map((name) => [name, { url: `https://${name}.example.com/mcp` }])),
  });
}

function holdNextParse(): () => void {
  let release!: () => void;
  apiMock.parseMcpEntries.mockImplementationOnce((text: string) => new Promise((resolve) => {
    const parsed = JSON.parse(text) as { mcpServers: Record<string, Record<string, unknown>> };
    release = () => resolve({
      servers: Object.entries(parsed.mcpServers).map(([name, value]) => ({ name, transport: 'stdio' as const, entry: value })),
      errors: [],
    });
  }));
  return () => release();
}

async function openAddMcpDialog(): Promise<void> {
  host.querySelector<HTMLButtonElement>('.ext-add-btn')!.click();
  await settle();
}

async function refreshMcpTab(): Promise<void> {
  host.querySelector<HTMLButtonElement>('.ext-header__refresh')!.click();
  await settle();
}

async function chooseProjectScope(index = 0): Promise<void> {
  host.querySelector<HTMLButtonElement>('.ext-scope__trigger')!.click();
  await settle();
  [...document.body.querySelectorAll<HTMLElement>('.ext-scope__menu .ui-menu-item')][1]!.click();
  await settle();
  [...document.body.querySelectorAll<HTMLElement>('.ext-scope__submenu .ui-menu-item')][index]!.click();
  await settle();
}

const chooseFirstProjectScope = (): Promise<void> => chooseProjectScope(0);

async function readTooltip(element: HTMLElement): Promise<string | undefined> {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
  try {
    document.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 10, clientY: 10 }));
    element.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 24, clientY: 18 }));
    vi.advanceTimersByTime(200);
  } finally {
    vi.useRealTimers();
  }
  await settle();
  return document.querySelector('.ui-tip__bubble')?.textContent ?? undefined;
}

async function typeJson(value: string): Promise<void> {
  const textarea = dialog()!.querySelector<HTMLTextAreaElement>('textarea')!;
  textarea.value = value;
  textarea.dispatchEvent(new Event('input', { bubbles: true }));
  await vi.advanceTimersByTimeAsync(350);
  await settle();
}

let stopToastListener: (() => void) | undefined;

beforeEach(() => {
  setProductTracker({ track: (event, payload) => fakes.track(event, payload) });
  stopToastListener = onToast((event) => {
    if (event.type === 'show' && event.options !== undefined) {
      if (event.key === undefined) fakes.toast(event.options);
      else fakes.toast(event.options, event.key);
    }
  });
  vi.clearAllMocks();
  fakes.activeWorkspaceId = null;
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
  apiMock.resetMcpAuth.mockResolvedValue(null);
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
  apiMock.saveMcpEntries.mockResolvedValue([entry({ name: 'pg' })]);
  apiMock.testMcpEntry.mockResolvedValue({ status: 'connected', message: 'Connected to MCP server with 2 tools', toolCount: 2 });

  host = document.createElement('div');
  document.body.append(host);
});

afterEach(() => {
  stopToastListener?.();
  setProductTracker({ track: () => {} });
  vi.useRealTimers();
  vi.restoreAllMocks();
  app?.unmount();
  app = null;
  resetClientApi();
  host.remove();
  document.body.innerHTML = '';
});

describe('ExtensionsView MCP tab', () => {
  it('shows custom, plugin, and managed groups with descriptions and read-only states', async () => {
    await mountView();
    await openMcpTab();

    expect(host.querySelector('.ext-add-btn')?.textContent?.trim()).toBe('添加 MCP');
    expect(group('custom')?.querySelectorAll('.ext-item')).toHaveLength(2);
    expect(group('plugin')?.querySelectorAll('.ext-item')).toHaveLength(1);
    expect(group('managed')?.querySelectorAll('.ext-item')).toHaveLength(1);

    const pg = rowByTitle('pg');
    expect(pg.querySelector('[role="switch"]')).not.toBeNull();
    expect(pg.querySelector('[aria-label="更多操作"]')).not.toBeNull();
    expect(pg.querySelector('.mcp-row__transport')?.textContent).toBe('本地');
    expect(pg.querySelector('.mcp-row__summary')?.textContent).toBe('npx -y pg');
    const linear = rowByTitle('linear');
    expect(linear.querySelector('.mcp-row__transport')?.textContent).toBe('HTTP');
    expect(linear.querySelector('.mcp-row__summary')?.textContent).toBe('https://mcp.example.com/linear');

    const pluginRow = rowByTitle('tools');
    expect(pluginRow.textContent).toContain('来自 Acme Tools');
    expect(pluginRow.querySelector('.ext-item__desc')?.textContent).toBe('Acme 内部工具服务');
    expect(pluginRow.querySelector('.mcp-row__endpoint')).toBeNull();
    expect(pluginRow.querySelector('[role="switch"]')).toBeNull();

    pluginRow.querySelector<HTMLButtonElement>('[aria-label="更多操作"]')!.click();
    await settle();
    expect(
      [...document.body.querySelectorAll<HTMLButtonElement>('.ext-row-menu__menu [role="menuitem"]')]
        .map((item) => item.textContent?.trim()),
    ).toEqual(['管理所属插件']);

    const groupTitles = [...host.querySelectorAll('[data-mcp-group] .ext-group-title')].map((el) => el.textContent?.trim());
    expect(groupTitles).toEqual(['自定义', '来自插件', '企业']);

    const managedRow = rowByTitle('org-policy');
    expect(group('managed')?.contains(managedRow)).toBe(true);
    expect(managedRow.querySelector('[role="switch"]')).toBeNull();
    expect(managedRow.querySelector('.ext-row-menu')).toBeNull();
  });

  it('collapses custom MCP groups over five entries and toggles them', async () => {
    const servers = Array.from({ length: 7 }, (_, index) => entry({ name: `srv-${index + 1}` }));
    apiMock.listMcpEntries.mockImplementation(async (query?: AppMcpEntriesQuery) =>
      query?.sources?.includes('custom') ? servers : [],
    );
    await mountView();
    await openMcpTab();

    const names = () => [...group('custom')!.querySelectorAll('.ext-item__name')].map((el) => el.textContent?.trim());
    const toggle = () => group('custom')!.querySelector<HTMLButtonElement>('.ext-toggle-row');

    expect(names()).toEqual(['srv-1', 'srv-2', 'srv-3', 'srv-4', 'srv-5']);
    expect(toggle()?.textContent?.trim()).toBe('展开更多（2）');

    toggle()!.click();
    await settle();
    expect(names()).toHaveLength(7);
    expect(toggle()?.textContent?.trim()).toBe('收起');
  });

  it('switches scope to one project and shows only its custom servers', async () => {
    await mountView();
    await openMcpTab();
    apiMock.listMcpEntries.mockClear();

    await chooseFirstProjectScope();

    expect(apiMock.listMcpEntries).toHaveBeenCalledWith({ sources: ['custom'], scopes: ['project', 'global'], projectId: 'p-1' });
    expect(group('custom')?.querySelector('.ext-group-title')?.textContent?.trim()).toBe('自定义');
    expect(group('custom')?.textContent).toContain('proj-pg');
    expect(group('custom')?.textContent).not.toContain('linear');
    expect(rowByTitle('proj-pg').querySelector('.ext-source')?.textContent?.trim()).toBe('kimi-code');
    expect(group('plugin')?.textContent).toContain('tools');
    expect(group('managed')?.textContent).toContain('org-policy');
  });

  it('toggles a custom server', async () => {
    await mountView();
    await openMcpTab();

    rowByTitle('pg').querySelector<HTMLButtonElement>('[role="switch"]')!.click();
    await settle();

    expect(apiMock.setMcpEntryEnabled).toHaveBeenCalledWith({ scope: 'global' }, 'pg', false);
    expect(rowByTitle('pg').querySelector('[role="switch"]')?.getAttribute('aria-checked')).toBe('false');
    expect(fakes.track).toHaveBeenCalledWith('extension_manage_item_action', {
      object_type: 'mcp',
      target_id: 'pg',
      origin: 'custom',
      action: 'disable',
      outcome: 'ok',
    });
  });

  it('shows a retry toast when toggling a custom server fails', async () => {
    apiMock.setMcpEntryEnabled.mockRejectedValueOnce(new Error('disk busy'));
    await mountView();
    await openMcpTab();

    rowByTitle('pg').querySelector<HTMLButtonElement>('[role="switch"]')!.click();
    await settle();

    const failureToast = fakes.toast.mock.calls.at(-1)?.[0] as {
      variant: string;
      title: string;
      actions: { label: string; onClick: (ctx: { dismiss: () => void }) => void }[];
    };
    expect(failureToast).toMatchObject({
      tone: 'danger',
      title: '停用失败，请稍后重试',
      actions: [expect.objectContaining({ label: '重试' })],
    });

    failureToast.actions[0]!.onClick({ dismiss: () => {} });
    await settle();
    expect(apiMock.setMcpEntryEnabled).toHaveBeenCalledTimes(2);
    expect(rowByTitle('pg').querySelector('[role="switch"]')?.getAttribute('aria-checked')).toBe('false');
  });

  it('marks a custom server overridden by an enterprise server, hides its switch, and keeps the menu', async () => {
    apiMock.listMcpEntries.mockImplementation(async (query?: AppMcpEntriesQuery) =>
      query?.sources?.includes('custom')
        ? [entry({ name: 'pg', overriddenBy: { source: 'managed' } })]
        : [entry({ name: 'pg', source: 'managed', editable: false, managed: true })],
    );
    await mountView();
    await openMcpTab();

    const customRow = group('custom')!.querySelector<HTMLElement>('.ext-item')!;
    const badge = customRow.querySelector<HTMLElement>('.ext-status-badge--muted')!;
    expect(badge.textContent).toContain('已被覆盖');
    expect(
      [...customRow.querySelectorAll<HTMLButtonElement>('.ext-item__actions button')]
        .map((item) => item.getAttribute('aria-label')),
    ).toEqual(['更多操作']);

    expect(await readTooltip(badge)).toBe('当前生效的是企业版本');

    customRow.querySelector<HTMLButtonElement>('[aria-label="更多操作"]')!.click();
    await settle();
    expect(
      [...document.body.querySelectorAll<HTMLButtonElement>('.ext-row-menu__menu [role="menuitem"]')]
        .map((item) => item.textContent?.trim()),
    ).toEqual(['编辑', '删除']);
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
    expect(rowByTitle('linear').querySelector('.ext-item__title .ext-status-badge--warning')?.textContent).toContain('待授权');
    expect(rowByTitle('tools').querySelector('.ext-item__title .ext-status-badge--warning')?.textContent).toContain('待授权');

    [...rowByTitle('tools').querySelectorAll<HTMLButtonElement>('button')]
      .find((item) => item.textContent?.trim() === '授权')!
      .click();
    await settle();
    expect(apiMock.beginMcpAuth).toHaveBeenCalledWith({ source: 'plugin', pluginId: 'acme', serverName: 'tools' });
    const waitingRow = rowByTitle('tools');
    expect(waitingRow.querySelector('.ext-item__title .ext-status-badge--muted')?.textContent).toContain('等待授权');
    expect(waitingRow.querySelector('.ext-item__desc')?.textContent).toContain('Acme 内部工具服务');
    const openLink = waitingRow.querySelector<HTMLButtonElement>('.ext-item__title .ext-item__title-action button[aria-label="打开授权链接"]')!;
    expect(openLink).not.toBeNull();
    expect(
      [...waitingRow.querySelectorAll<HTMLElement>('.ext-item__title > *')].map((item) => item.className),
    ).toEqual(['ext-item__name', 'ext-status-badge ext-status-badge--muted', 'ext-item__title-action', 'ext-source']);
    expect(waitingRow.querySelector('.ext-item__title .ext-source')?.textContent?.trim()).toBe('来自 Acme Tools');
    const externalLinkPath = /d="([^"]+)"/.exec(getIcon('external-link')?.svg ?? '')?.[1];
    expect(externalLinkPath).toBeTruthy();
    expect(openLink.innerHTML).toContain(externalLinkPath!);
    expect(actionButtons('tools')).toEqual(['取消授权']);
    openLink.click();
    expect(window.open).toHaveBeenCalledWith('https://auth.example.com/authorize', '_blank', 'noopener,noreferrer');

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

  it('hides the authorized badge and reset action for plugin MCP servers while keeping them for custom ones', async () => {
    authByName = { linear: 'oauth-authorized', 'plugin-acme:tools': 'oauth-authorized' };
    await mountView();
    await openMcpTab();
    await vi.waitFor(() =>
      expect(rowByTitle('linear').querySelector('.ext-status-badge--success')?.textContent).toContain('已授权'),
    );

    const tools = rowByTitle('tools');
    expect(tools.querySelector('.ext-status-badge')).toBeNull();
    tools.querySelector<HTMLButtonElement>('[aria-label="更多操作"]')!.click();
    await settle();
    expect(
      [...document.body.querySelectorAll<HTMLButtonElement>('.ext-row-menu__menu [role="menuitem"]')]
        .map((item) => item.textContent?.trim()),
    ).toEqual(['管理所属插件']);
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
    expect(host.querySelector('.ext-load-error__raw .ui-log-block__content')?.textContent).toContain('Invalid JSON in /work/broken/.mcp.json');
    expect(host.querySelector('.ext-load-error__raw .ui-log-block__copy')).not.toBeNull();
  });

  it('shows scope-specific empty states for global and project custom servers', async () => {
    apiMock.listMcpEntries.mockImplementation(async (query?: AppMcpEntriesQuery) =>
      query?.sources?.includes('custom') ? [] : fixedEntries(),
    );
    await mountView();
    await openMcpTab();

    const emptyTitle = () => group('custom')?.querySelector('.ext-inline-empty__title')?.textContent?.trim();
    expect(emptyTitle()).toBe('暂无自定义服务器，可点击右上角「＋添加 MCP」配置');

    host.querySelector<HTMLButtonElement>('.ext-scope__trigger')!.click();
    await settle();
    [...document.body.querySelectorAll<HTMLElement>('.ext-scope__menu .ui-menu-item')][1]!.click();
    await settle();
    [...document.body.querySelectorAll<HTMLElement>('.ext-scope__submenu .ui-menu-item')][0]!.click();
    await settle();

    expect(emptyTitle()).toBe('该项目暂无 MCP 服务器');
  });

  it('shows a full-page empty state when no MCP servers exist and jumps to the marketplace', async () => {
    apiMock.listMcpEntries.mockResolvedValue([]);
    await mountView();
    await openMcpTab();

    const empty = host.querySelector<HTMLElement>('.ext-page-empty')!;
    expect(empty.querySelector('.ext-page-empty__title')?.textContent).toBe('暂无 MCP 服务器');
    expect(empty.querySelector('.ext-page-empty__hint')?.textContent).toBe('从市场安装插件，或点击右上角「＋添加 MCP」配置');

    [...empty.querySelectorAll<HTMLButtonElement>('button')]
      .find((button) => button.textContent?.trim() === '去市场看看')!
      .click();
    await settle();

    expect(host.querySelector('.ui-page-tabs__tab[aria-selected="true"]')?.textContent?.trim()).toBe('市场');
  });

  it('stays on the marketplace with the search intact after installing a plugin that provides MCP servers', async () => {
    apiMock.listPluginMarketplace.mockResolvedValue([
      {
        id: 'supabase',
        tier: 'curated',
        displayName: 'Supabase',
        version: '1.0.0',
        source: 'https://example.test/supabase.zip',
      },
    ]);
    apiMock.listPlugins.mockResolvedValue([]);
    apiMock.installPlugin.mockImplementation(async () => {
      const summary = { ...pluginSummary('supabase', 'Supabase'), catalogId: 'supabase' };
      apiMock.listPlugins.mockResolvedValue([summary]);
      apiMock.listMcpEntries.mockImplementation(async (query?: AppMcpEntriesQuery) =>
        query?.sources?.includes('custom')
          ? []
          : [entry({
              name: 'plugin-supabase:supabase',
              source: 'plugin',
              transport: 'http',
              summary: 'https://mcp.example.com/supabase',
              editable: false,
              plugin: { id: 'supabase', name: 'Supabase' },
            })],
      );
      return summary;
    });
    await mountView();

    const search = host.querySelector<HTMLInputElement>('.ext-search input')!;
    search.value = 'supa';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
    search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await nextTick();
    search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await settle();

    const supabaseRow = () => host.querySelector<HTMLButtonElement>('[data-plugin-row="supabase"]')!.closest('.ext-item')!;
    supabaseRow().querySelector<HTMLButtonElement>('.plugin-actions__quick-install')!.click();
    await settle();

    expect(host.querySelector('.ui-page-tabs__tab[aria-selected="true"]')?.textContent?.trim()).toBe('市场');
    expect(host.querySelector<HTMLInputElement>('.ext-search input')?.value).toBe('supa');
    expect(supabaseRow().querySelector('.plugin-actions__installed')?.getAttribute('aria-label')).toBe('已安装');
    expect(fakes.toast).toHaveBeenCalledWith(expect.objectContaining({ tone: 'success', title: '已安装 Supabase' }));
  });

  it('jumps to the installed MCP tab after adding a custom MCP from the marketplace', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const created = entry({ name: 'docs', transport: 'http', summary: 'https://docs.example.com/mcp' });
    let saved = false;
    apiMock.listMcpEntries.mockImplementation(async (query?: AppMcpEntriesQuery) => {
      if (query?.sources?.includes('custom')) return saved ? [created] : [];
      return [];
    });
    apiMock.saveMcpEntries.mockImplementation(async () => {
      saved = true;
      return [created];
    });
    await mountView();

    expect(host.querySelector('.ui-page-tabs__tab[aria-selected="true"]')?.textContent?.trim()).toBe('市场');
    host.querySelector<HTMLButtonElement>('.ext-add-btn')!.click();
    await settle();
    [...document.body.querySelectorAll<HTMLElement>('.ext-menu .ui-menu-item')]
      .find((item) => item.textContent?.trim() === '添加 MCP')!
      .click();
    await settle();

    await typeJson(serversJson(['docs']));
    dialogButton('保存').click();
    await vi.advanceTimersByTimeAsync(10);
    await settle();

    expect(host.querySelector('.ui-page-tabs__tab[aria-selected="true"]')?.textContent?.trim()).toBe('已安装');
    expect(host.querySelector('.ext-kind-tab[aria-selected="true"]')?.textContent?.trim()).toBe('MCP');
    expect(group('custom')?.textContent).toContain('docs');
  });

  it('clears a previous MCP search filter after adding a custom MCP', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const created = entry({ name: 'docs', transport: 'http', summary: 'https://docs.example.com/mcp' });
    let saved = false;
    apiMock.listMcpEntries.mockImplementation(async (query?: AppMcpEntriesQuery) => {
      if (query?.sources?.includes('custom')) return saved ? [...globalEntries(), created] : globalEntries();
      return [];
    });
    apiMock.saveMcpEntries.mockImplementation(async () => {
      saved = true;
      return [created];
    });
    await mountView();
    await openMcpTab();

    const search = host.querySelector<HTMLInputElement>('.ext-search input')!;
    search.value = 'linear';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await settle();
    expect(search.value).toBe('linear');

    [...host.querySelectorAll<HTMLButtonElement>('.ui-page-tabs__tab')]
      .find((tab) => tab.textContent?.trim() === '市场')!
      .click();
    await settle();
    host.querySelector<HTMLButtonElement>('.ext-add-btn')!.click();
    await settle();
    [...document.body.querySelectorAll<HTMLElement>('.ext-menu .ui-menu-item')]
      .find((item) => item.textContent?.trim() === '添加 MCP')!
      .click();
    await settle();

    await typeJson(serversJson(['docs']));
    dialogButton('保存').click();
    await vi.advanceTimersByTimeAsync(10);
    await settle();

    expect(host.querySelector('.ext-kind-tab[aria-selected="true"]')?.textContent?.trim()).toBe('MCP');
    expect(host.querySelector<HTMLInputElement>('.ext-search input')?.value).toBe('');
    expect(group('custom')?.textContent).toContain('docs');
    expect(group('custom')?.textContent).toContain('linear');
  });

  it('shows the Plugins breadcrumb for a plugin opened from the MCP list', async () => {
    await mountView();
    await openMcpTab();

    const pluginRow = rowByTitle('tools');
    pluginRow.querySelector<HTMLButtonElement>('[aria-label="更多操作"]')!.click();
    await settle();
    [...document.body.querySelectorAll<HTMLButtonElement>('.ext-row-menu__menu [role="menuitem"]')]
      .find((item) => item.textContent?.trim() === '管理所属插件')!
      .click();
    await settle();

    expect(host.querySelector('.plugin-details__back')?.textContent?.trim()).toBe('已安装');
    const title = host.querySelector('.plugin-details__title')?.textContent?.replace(/\s+/g, ' ').trim();
    expect(title).toBe('/ 插件 / Acme Tools');

    host.querySelector<HTMLButtonElement>('.plugin-details__back')!.click();
    await settle();
    expect(host.querySelector('.ext-kind-tab[aria-selected="true"]')?.textContent?.trim()).toBe('插件');
  });

  it('shows a selectable list for multiple servers and keeps the example hint for one', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await mountView();
    await openMcpTab();
    await openAddMcpDialog();
    await settle();

    const exampleHint = '参考示例格式填写，支持远程（Streamable HTTP）与本地命令（stdio）配置';
    const hintText = () => dialog()!.querySelector('.mcp-form__hint')?.textContent?.trim();
    const recognizedHead = () => dialog()!.querySelector('.mcp-form__recognized-head')?.textContent?.trim();
    expect(hintText()).toBe(exampleHint);
    expect(dialogButton('测试连接').disabled).toBe(true);

    await typeJson('bad-json');
    expect(hintText()).toBe(exampleHint);
    expect(dialogButton('测试连接').disabled).toBe(true);

    await typeJson(serversJson(['context7', 'local']));
    expect(recognizedHead()).toBe('已识别 2 个 MCP 服务器');
    expect(serverRows().map((row) => row.querySelector('.mcp-form__server-name')?.textContent?.trim())).toEqual(['context7', 'local']);
    expect(serverRows().map((row) => row.querySelector<HTMLInputElement>('input[type="checkbox"]')?.checked)).toEqual([true, true]);
    expect(dialogButton('测试连接').disabled).toBe(false);

    for (const row of serverRows()) row.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
    await settle();
    expect(dialogButton('测试连接').disabled).toBe(true);
    expect(dialogButton('保存').disabled).toBe(true);

    serverRows()[0]!.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
    await settle();
    expect(dialogButton('测试连接').disabled).toBe(false);
    expect(dialogButton('保存').disabled).toBe(false);

    await typeJson(serversJson(['context7']));
    expect(hintText()).toBe(exampleHint);
    expect(dialogButton('测试连接').disabled).toBe(false);

    await typeJson('');
    expect(hintText()).toBe(exampleHint);
    expect(dialogButton('测试连接').disabled).toBe(true);
  });

  it('shows the connecting state on the footer test button and checked rows, then the all-success banner', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const pending = new Map<string, (result: { status: 'connected'; message: string; toolCount: number }) => void>();
    apiMock.testMcpEntry.mockImplementation((name: string) => new Promise((resolve) => {
      pending.set(name, resolve);
    }));
    await mountView();
    await openMcpTab();
    await openAddMcpDialog();
    await settle();

    await typeJson(serversJson(['docs', 'remote-api', 'context7']));
    serverRows()[2]!.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
    await settle();

    dialogButton('测试连接').click();
    await settle();

    const testingButton = dialogButton('连接中…');
    expect(testingButton.disabled).toBe(true);
    expect(testingButton.querySelector('.ui-spinner')).toBeDefined();
    expect(dialogButton('保存').disabled).toBe(false);
    expect(serverRows().map((row) => row.querySelector('.mcp-form__server-status')?.className)).toEqual([
      'mcp-form__server-status mcp-form__server-status--testing',
      'mcp-form__server-status mcp-form__server-status--testing',
      'mcp-form__server-status mcp-form__server-status--idle',
    ]);
    expect(apiMock.testMcpEntry.mock.calls.map(([name]) => name)).toEqual(['docs', 'remote-api']);

    for (const resolve of pending.values()) resolve({ status: 'connected', message: 'ok', toolCount: 1 });
    await settle();

    expect(testBanner().classList.contains('mcp-form__test-result--success')).toBe(true);
    expect(testBanner().querySelector('.mcp-form__test-result-title')?.textContent?.trim()).toBe('全部连接成功（2 个）');
    expect(dialogButton('测试连接').disabled).toBe(false);
  });

  it('shows a single-server success banner and replaces it with the failure banner after editing and retesting', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await mountView();
    await openMcpTab();
    await openAddMcpDialog();
    await settle();

    await typeJson(serversJson(['docs']));
    dialogButton('测试连接').click();
    await settle();

    expect(testBanner().classList.contains('mcp-form__test-result--success')).toBe(true);
    expect(testBanner().textContent?.trim()).toBe('连接成功');
    expect(dialogButton('保存').disabled).toBe(false);
    expect(fakes.track).toHaveBeenCalledWith('extension_manage_mcp_test_finished', {
      mode: 'create',
      source_type: 'http',
      outcome: 'ok',
      server_count: 1,
      duration_ms: expect.any(Number),
    });

    apiMock.testMcpEntry.mockResolvedValue({ status: 'failed', message: 'HTTP 404 Not Found' });
    await typeJson(serversJson(['docs-v2']));
    dialogButton('测试连接').click();
    await settle();

    expect(testBanner().classList.contains('mcp-form__test-result--failed')).toBe(true);
    expect(fakes.track).toHaveBeenCalledWith('extension_manage_mcp_test_finished', expect.objectContaining({
      outcome: 'error',
      server_count: 1,
    }));
    expect(testBanner().querySelector('.mcp-form__test-result-title')?.textContent?.trim()).toBe('连接失败');
    expect(reasonLines()).toEqual(['Not Found，请检查服务器地址']);
  });

  it('copies sanitized raw error details for a single failure and switches the action to copied', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    apiMock.testMcpEntry.mockResolvedValue({
      status: 'failed',
      message: 'Streamable HTTP error: 404 at /Users/alice/mcp?token=abc123',
    });
    await mountView();
    await openMcpTab();
    await openAddMcpDialog();
    await settle();

    await typeJson(serversJson(['docs']));
    dialogButton('测试连接').click();
    await settle();

    expect(reasonLines()).toEqual(['Not Found，请检查服务器地址']);
    dialogButton('复制错误详情').click();
    await settle();

    expect(writeText).toHaveBeenCalledWith('docs：\nStreamable HTTP error: 404 at ~/mcp?token=[redacted]');
    expect(dialogButton('已复制').textContent?.trim()).toBe('已复制');
  });

  it('caps a mixed failure banner at two reason lines with an ellipsis and keeps the success note below', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    const longUpstream = 'Streamable HTTP error: Error POSTing to endpoint (HTTP 502): upstream connect error or disconnect/reset before headers';
    const messages: Record<string, { status: 'connected' | 'failed'; message: string }> = {
      docs: { status: 'failed', message: 'HTTP 404 Not Found' },
      'remote-api': { status: 'failed', message: longUpstream },
      'local-db': { status: 'failed', message: 'Timed out after 1200ms' },
      search: { status: 'failed', message: 'HTTP 401 Unauthorized' },
      files: { status: 'failed', message: 'spawn ENOENT' },
      analytics: { status: 'failed', message: 'connection refused' },
      context7: { status: 'connected', message: 'Connected' },
    };
    apiMock.testMcpEntry.mockImplementation(async (name: string) => messages[name]!);
    await mountView();
    await openMcpTab();
    await openAddMcpDialog();
    await settle();

    const names = Object.keys(messages);
    await typeJson(serversJson(names));
    dialogButton('测试连接').click();
    await settle();

    expect(testBanner().classList.contains('mcp-form__test-result--failed')).toBe(true);
    expect(testBanner().querySelector('.mcp-form__test-result-title')?.textContent?.trim()).toBe('6 个连接失败');
    expect(reasonLines()).toEqual([
      'docs：Not Found，请检查服务器地址',
      `remote-api：${longUpstream}…`,
    ]);
    expect(testBanner().querySelector('.mcp-form__test-others')?.textContent?.trim()).toBe('其余 1 个连接成功');
    expect(serverRows().map((row) => row.querySelector('.mcp-form__server-status')?.classList[1])).toEqual([
      'mcp-form__server-status--failed',
      'mcp-form__server-status--failed',
      'mcp-form__server-status--failed',
      'mcp-form__server-status--failed',
      'mcp-form__server-status--failed',
      'mcp-form__server-status--failed',
      'mcp-form__server-status--success',
    ]);

    dialogButton('复制错误详情').click();
    await settle();
    expect(writeText).toHaveBeenCalledWith([
      'docs：\nHTTP 404 Not Found',
      `remote-api：\n${longUpstream}`,
      'local-db：\nTimed out after 1200ms',
      'search：\nHTTP 401 Unauthorized',
      'files：\nspawn ENOENT',
      'analytics：\nconnection refused',
    ].join('\n\n'));
  });

  it('drops a trailing period before the overflow ellipsis and maps timeout and authorization reasons', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const messages: Record<string, string> = {
      docs: 'Timed out after 1200ms',
      'remote-api': 'upstream reset.',
      search: 'HTTP 403 Forbidden',
    };
    apiMock.testMcpEntry.mockImplementation(async (name: string) => ({ status: 'failed', message: messages[name]! }));
    await mountView();
    await openMcpTab();
    await openAddMcpDialog();
    await settle();

    await typeJson(serversJson(Object.keys(messages)));
    dialogButton('测试连接').click();
    await settle();

    expect(testBanner().querySelector('.mcp-form__test-result-title')?.textContent?.trim()).toBe('3 个连接失败');
    expect(reasonLines()).toEqual([
      'docs：连接超时，请检查网络或服务器地址',
      'remote-api：upstream reset…',
    ]);
  });

  it('bounds the failure banner and the recognized list height with single-line ellipsis', () => {
    const sfc = readFileSync(resolve(__dirname, '../../../src/renderer/features/plugins/mcp/McpEntryDialog.vue'), 'utf8');
    const css = Array.from(sfc.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g), (match) => match[1]).join('\n');
    const rule = (selector: string) => css.match(new RegExp(`\\${selector}\\s*\\{([^}]*)\\}`))?.[1] ?? '';

    expect(rule('.mcp-form__test-result')).toContain('max-height: 106px');
    expect(rule('.mcp-form__test-result')).toContain('overflow: hidden');
    expect(rule('.mcp-form__test-result')).toContain('border-radius: var(--radius-md)');
    expect(rule('.mcp-form__test-result')).not.toMatch(/^\s*border(-color|-width|-style)?:/m);
    expect(rule('.mcp-form__test-result--failed')).toContain('background: var(--color-danger-soft)');
    expect(rule('.mcp-form__test-result--success')).toContain('background: var(--color-success-soft)');
    expect(rule('.mcp-form__test-reason')).toContain('text-overflow: ellipsis');
    expect(rule('.mcp-form__test-reason')).toContain('white-space: nowrap');
    expect(rule('.mcp-form__server-list')).toContain('max-height: 154px');
    expect(rule('.mcp-form__server-list')).toContain('overflow-y: auto');
  });

  it('cancels an in-flight test when the JSON changes', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let observedSignal: AbortSignal | undefined;
    apiMock.testMcpEntry.mockImplementation((_name: string, _entry: unknown, _target: unknown, options?: { signal?: AbortSignal }) => {
      observedSignal = options?.signal;
      return new Promise((_resolve, reject) => {
        options?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
      });
    });
    await mountView();
    await openMcpTab();
    await openAddMcpDialog();
    await settle();

    await typeJson(serversJson(['docs']));
    dialogButton('测试连接').click();
    await settle();
    expect(dialogButton('连接中…').disabled).toBe(true);

    await typeJson(serversJson(['docs', 'remote-api']));
    expect(observedSignal?.aborted).toBe(true);
    expect(dialogButton('测试连接').disabled).toBe(false);
  });

  it('saves only the checked servers', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await mountView();
    await openMcpTab();
    await openAddMcpDialog();
    await settle();

    await typeJson(serversJson(['docs', 'remote-api', 'context7']));
    serverRows()[1]!.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
    await settle();
    dialogButton('保存').click();
    await vi.advanceTimersByTimeAsync(10);
    await settle();

    expect(apiMock.saveMcpEntries).toHaveBeenCalledWith(
      { scope: 'global' },
      'create',
      [
        { name: 'docs', entry: { url: 'https://docs.example.com/mcp' } },
        { name: 'context7', entry: { url: 'https://context7.example.com/mcp' } },
      ],
      undefined,
    );
  });

  it('saves only the servers checked when save was clicked even if the last one is unchecked while validating', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await mountView();
    await openMcpTab();
    await openAddMcpDialog();
    await settle();

    await typeJson(serversJson(['docs', 'remote-api']));
    serverRows()[1]!.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
    await settle();

    const releaseParse = holdNextParse();
    dialogButton('保存').click();
    await settle();
    serverRows()[0]!.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
    await settle();
    expect(serverRows().map((row) => row.querySelector<HTMLInputElement>('input[type="checkbox"]')?.checked)).toEqual([false, false]);

    releaseParse();
    await vi.advanceTimersByTimeAsync(10);
    await settle();

    expect(apiMock.saveMcpEntries).toHaveBeenCalledWith(
      { scope: 'global' },
      'create',
      [{ name: 'docs', entry: { url: 'https://docs.example.com/mcp' } }],
      undefined,
    );
  });

  it('tests only the servers checked when test was clicked even if the last one is unchecked while parsing', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await mountView();
    await openMcpTab();
    await openAddMcpDialog();
    await settle();

    await typeJson(serversJson(['docs', 'remote-api']));
    serverRows()[1]!.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
    await settle();

    const releaseParse = holdNextParse();
    dialogButton('测试连接').click();
    await settle();
    serverRows()[0]!.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
    await settle();

    releaseParse();
    await settle();

    expect(apiMock.testMcpEntry.mock.calls.map(([name]) => name)).toEqual(['docs']);
  });

  it('tests the edited server from the footer-left button and shows the failure banner', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    apiMock.readMcpEntry.mockResolvedValue({
      name: 'pg',
      scope: 'global',
      configPath: '/Users/me/.kimi-code/mcp.json',
      entry: { command: 'npx', args: ['-y', 'pg'] },
    });
    apiMock.testMcpEntry.mockResolvedValue({ status: 'failed', message: 'HTTP 404 Not Found' });
    await mountView();
    await openMcpTab();

    rowByTitle('pg').querySelector<HTMLElement>('.ext-item__main')!.click();
    await settle();
    await vi.advanceTimersByTimeAsync(350);
    await settle();

    const footerLabels = [...dialog()!.querySelectorAll<HTMLButtonElement>('.ui-dialog__foot button')]
      .map((button) => button.textContent?.trim());
    expect(footerLabels).toEqual(['测试连接', '删除', '取消', '保存']);

    dialogButton('测试连接').click();
    await settle();

    expect(apiMock.testMcpEntry).toHaveBeenCalledWith(
      'pg',
      { command: 'npx', args: ['-y', 'pg'] },
      { scope: 'global' },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(testBanner().querySelector('.mcp-form__test-result-title')?.textContent?.trim()).toBe('连接失败');
    expect(reasonLines()).toEqual(['Not Found，请检查服务器地址']);
    expect(dialogButton('保存').disabled).toBe(false);
  });

  it('validates JSON on save, rejects type sse, and saves without probing the connection', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await mountView();
    await openMcpTab();

    await openAddMcpDialog();
    await settle();
    expect(dialogButton('保存').disabled).toBe(true);

    const invalidConfigMessage = 'JSON 格式有误或缺少必填字段，请检查后保存';
    await typeJson('bad-json');
    expect(dialog()!.textContent).not.toContain(invalidConfigMessage);
    expect(dialogButton('保存').disabled).toBe(false);
    dialogButton('保存').click();
    await settle();
    expect(dialog()!.textContent).toContain(invalidConfigMessage);
    expect(dialogButton('保存').disabled).toBe(true);
    expect(apiMock.saveMcpEntries).not.toHaveBeenCalled();

    await typeJson('{"mcpServers":{"legacy":{"type":"sse","url":"https://example.com/sse"}}}');
    expect(dialog()!.textContent).not.toContain(invalidConfigMessage);
    expect(dialogButton('保存').disabled).toBe(false);
    dialogButton('保存').click();
    await settle();
    expect(dialog()!.textContent).toContain(invalidConfigMessage);
    expect(dialogButton('保存').disabled).toBe(true);

    const payload = JSON.stringify({ mcpServers: { docs: { command: 'npx', args: ['-y', '@example/docs'] } } });
    await typeJson(payload);
    expect(dialogButton('保存').disabled).toBe(false);

    dialogButton('保存').click();
    await vi.advanceTimersByTimeAsync(10);
    await settle();

    expect(apiMock.saveMcpEntries).toHaveBeenCalledWith(
      { scope: 'global' },
      'create',
      [{ name: 'docs', entry: { command: 'npx', args: ['-y', '@example/docs'] } }],
      undefined,
    );
    expect(dialog()).toBeNull();
    expect(fakes.toast).toHaveBeenCalledWith(expect.objectContaining({ tone: 'success', title: '已保存' }));
    expect(fakes.track).toHaveBeenCalledWith('extension_manage_custom_add_submit', { object_type: 'mcp', source_type: 'stdio' });
    expect(fakes.track).toHaveBeenCalledWith('extension_manage_custom_add_finished', { object_type: 'mcp', source_type: 'stdio', outcome: 'ok' });
  });

  it('saves an unreachable server directly without a connection test', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await mountView();
    await openMcpTab();
    await openAddMcpDialog();
    await settle();

    await typeJson('{"mcpServers":{"down":{"url":"http://127.0.0.1:9999/mcp"}}}');
    dialogButton('保存').click();
    await vi.advanceTimersByTimeAsync(10);
    await settle();

    expect(apiMock.saveMcpEntries).toHaveBeenCalledWith(
      { scope: 'global' },
      'create',
      [{ name: 'down', entry: { url: 'http://127.0.0.1:9999/mcp' } }],
      undefined,
    );
    expect(dialog()).toBeNull();
    expect(fakes.toast).toHaveBeenCalledWith(expect.objectContaining({ tone: 'success', title: '已保存' }));
  });

  it('closes without reporting success when cancelled while saving', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let finishSave!: () => void;
    apiMock.saveMcpEntries.mockImplementationOnce(() => new Promise((resolve) => {
      finishSave = () => resolve([]);
    }));
    await mountView();
    await openMcpTab();
    await openAddMcpDialog();
    await settle();

    await typeJson('{"mcpServers":{"slow":{"command":"sleep","args":["30"]}}}');
    dialogButton('保存').click();
    await vi.advanceTimersByTimeAsync(10);
    await settle();
    expect(dialogButton('保存').disabled).toBe(true);
    expect(dialogButton('保存').getAttribute('aria-busy')).toBe('true');

    dialogButton('取消').click();
    await settle();
    expect(dialog()).toBeNull();

    finishSave();
    await settle();
    expect(fakes.toast).not.toHaveBeenCalledWith(expect.objectContaining({ title: '已保存' }));
    expect(fakes.track).not.toHaveBeenCalledWith('extension_manage_custom_add_finished', expect.objectContaining({ outcome: 'ok' }));
  });

  it('asks to overwrite on a same-name global conflict and keeps the input when cancelled', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    apiMock.saveMcpEntries
      .mockRejectedValueOnce(new DaemonApiError({
        code: 40944,
        msg: 'MCP server "pg" already exists',
        requestId: 'req-2',
        details: { conflicts: [{ name: 'pg', source: 'custom', scope: 'global', configPath: '/home/u/.kimi-code/mcp.json' }] },
      }))
      .mockRejectedValueOnce(new DaemonApiError({
        code: 40944,
        msg: 'MCP server "pg" already exists',
        requestId: 'req-3',
        details: { conflicts: [{ name: 'pg', source: 'custom', scope: 'global', configPath: '/home/u/.kimi-code/mcp.json' }] },
      }))
      .mockResolvedValueOnce([entry({ name: 'pg' })]);
    await mountView();
    await openMcpTab();
    await openAddMcpDialog();
    await settle();

    const payload = '{"mcpServers":{"pg":{"command":"npx"}}}';
    await typeJson(payload);
    dialogButton('保存').click();
    await vi.advanceTimersByTimeAsync(10);
    await settle();

    expect(dialog()).toBeNull();
    const confirm = () => [...document.body.querySelectorAll<HTMLElement>('[role="dialog"]')]
      .find((item) => item.textContent?.includes('替换同名 MCP 服务器'));
    expect(confirm()?.textContent).toContain('全局已有名为「pg」的 MCP 服务器，替换后原来的配置会被覆盖');
    expect(
      [...confirm()!.querySelectorAll<HTMLElement>('.ext-same-name__item')].map((item) => [
        item.querySelector('.ext-same-name__label')?.textContent?.trim(),
        item.querySelector('.ext-same-name__name')?.textContent?.trim(),
        item.querySelector('.ext-same-name__meta')?.textContent?.trim(),
      ]),
    ).toEqual([
      ['将添加', 'pg', '全局｜自定义｜本地｜npx'],
      ['将被替换', 'pg', '全局｜自定义｜本地｜npx -y pg'],
    ]);

    expect(fakes.track).toHaveBeenCalledWith('extension_manage_overwrite_dialog', { target_type: 'mcp', action: 'view' });

    [...confirm()!.querySelectorAll<HTMLButtonElement>('button')].find((item) => item.textContent?.trim() === '取消')!.click();
    await settle();
    expect(confirm()).toBeUndefined();
    expect(dialog()?.querySelector('textarea')?.value).toBe(payload);
    const overwriteActions = () => fakes.track.mock.calls
      .filter(([event, payload]) => event === 'extension_manage_overwrite_dialog' && (payload as { action: string }).action === 'cancel');
    expect(overwriteActions()).toHaveLength(1);

    dialogButton('保存').click();
    await vi.advanceTimersByTimeAsync(10);
    await settle();
    [...confirm()!.querySelectorAll<HTMLButtonElement>('button')].find((item) => item.textContent?.trim() === '替换')!.click();
    await settle();
    expect(fakes.track).toHaveBeenCalledWith('extension_manage_overwrite_dialog', { target_type: 'mcp', action: 'confirm' });

    expect(apiMock.saveMcpEntries).toHaveBeenLastCalledWith(
      { scope: 'global' },
      'create',
      [{ name: 'pg', entry: { command: 'npx' } }],
      { overwrite: true },
    );
    expect(confirm()).toBeUndefined();
    expect(dialog()).toBeNull();
    expect(fakes.toast).toHaveBeenCalledWith(expect.objectContaining({ tone: 'success', title: '已保存' }));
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
    expect(dialogButton('保存').disabled).toBe(false);
    dialogButton('保存').click();
    await settle();
    expect(dialog()!.textContent).toContain('编辑时不支持修改服务器名称（proj-pg）');
    expect(dialogButton('保存').disabled).toBe(true);

    await typeJson('{"mcpServers":{"proj-pg":{"command":"npx","args":["-y","proj-pg","--readonly"]}}}');
    expect(dialogButton('保存').disabled).toBe(false);
    dialogButton('保存').click();
    await vi.advanceTimersByTimeAsync(10);
    await settle();

    expect(apiMock.saveMcpEntries).toHaveBeenCalledWith(
      { scope: 'project', projectId: 'p-1' },
      'update',
      [{ name: 'proj-pg', entry: { command: 'npx', args: ['-y', 'proj-pg', '--readonly'] } }],
      undefined,
    );
    expect(dialog()).toBeNull();
  });

  it('keeps a disabled server disabled on save', async () => {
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

    expect(apiMock.saveMcpEntries).toHaveBeenCalledWith(
      { scope: 'global' },
      'update',
      [{ name: 'pg', entry: { command: 'npx', args: ['-y', 'pg'], enabled: false } }],
      undefined,
    );
  });

  it('does not save when cancelled while save-time validation is still running', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let finishParse!: (value: unknown) => void;
    await mountView();
    await openMcpTab();
    await openAddMcpDialog();
    await settle();

    await typeJson('{"mcpServers":{"docs":{"command":"npx","args":["-y","docs"]}}}');
    apiMock.parseMcpEntries.mockImplementationOnce(() => new Promise((resolve) => {
      finishParse = resolve;
    }));
    expect(dialogButton('保存').disabled).toBe(false);

    dialogButton('保存').click();
    await vi.advanceTimersByTimeAsync(10);
    dialogButton('取消').click();
    finishParse({ servers: [{ name: 'docs', transport: 'stdio', entry: { command: 'npx', args: ['-y', 'docs'] } }], errors: [] });
    await vi.advanceTimersByTimeAsync(50);
    await settle();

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
    expect(host.querySelector('.ext-load-error__raw .ui-log-block__content')?.textContent).toContain('Invalid JSON in /work/kimi-code/.mcp.json');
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
    expect(rowByTitle('linear').querySelector('.ext-status-badge--muted')?.textContent).toContain('等待授权');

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

  it('puts cancel authorization in the row menu when authorized and toasts instead of inline errors on auth failure', async () => {
    authByName = { linear: 'oauth-authorized' };
    await mountView();
    await openMcpTab();
    await vi.waitFor(() =>
      expect(rowByTitle('linear').querySelector('.ext-status-badge--success')?.textContent).toContain('已授权'),
    );
    expect(
      [...rowByTitle('linear').querySelectorAll<HTMLButtonElement>('.ext-item__actions button')]
        .map((item) => item.textContent?.trim() ?? '')
        .filter((text) => text !== ''),
    ).toEqual([]);

    rowByTitle('linear').querySelector<HTMLButtonElement>('[aria-label="更多操作"]')!.click();
    await settle();
    const menuItems = [...document.body.querySelectorAll<HTMLButtonElement>('.ext-row-menu__menu [role="menuitem"]')];
    expect(menuItems.map((item) => item.textContent?.trim())).toEqual(['编辑', '取消授权', '删除']);
    menuItems[1]!.click();
    await settle();
    const confirm = [...document.body.querySelectorAll<HTMLElement>('[role="dialog"]')]
      .find((item) => item.textContent?.includes('确定要取消 linear 的授权吗'))!;
    expect(confirm).toBeDefined();
    [...confirm.querySelectorAll<HTMLButtonElement>('button')].find((item) => item.textContent?.trim() === '取消授权')!.click();
    await settle();
    expect(apiMock.resetMcpAuth).toHaveBeenCalledWith({ source: 'global', name: 'linear' });

    authByName = { linear: 'oauth-required', 'plugin-acme:tools': 'oauth-required' };
    apiMock.inspectMcpAuthStatuses.mockImplementation(async (locators: ({ source: 'global'; name: string } | { source: 'plugin'; pluginId: string; serverName: string })[]) =>
      locators.map((item) => {
        const runtimeName = item.source === 'plugin' ? `plugin-${item.pluginId}:${item.serverName}` : item.name;
        return { name: runtimeName, authStatus: authByName[runtimeName] ?? 'not-applicable' };
      }),
    );
    await refreshMcpTab();
    await vi.waitFor(() =>
      expect(rowByTitle('tools').querySelector('.ext-status-badge--warning')?.textContent).toContain('待授权'),
    );
    apiMock.beginMcpAuth.mockRejectedValueOnce(new DaemonApiError({
      code: 40929,
      msg: 'failed to start OAuth flow for "tools": Incompatible auth server: does not support dynamic client registration',
      requestId: 'req-config',
      details: { reason: 'config' },
    }));
    fakes.toast.mockClear();
    [...rowByTitle('tools').querySelectorAll<HTMLButtonElement>('button')]
      .find((item) => item.textContent?.trim() === '授权')!
      .click();
    await settle();

    expect(rowByTitle('tools').querySelector('.ext-status-badge--warning')?.textContent).toContain('待授权');
    expect(fakes.toast).toHaveBeenCalledWith(expect.objectContaining({
      tone: 'danger',
      title: '授权失败，请检查 MCP 配置中的认证信息',
      actions: [expect.objectContaining({ label: '复制错误详情' })],
    }));
  });

  it('toasts a retryable authorization failure when OAuth fails for a non-configuration reason', async () => {
    authByName = { linear: 'oauth-required' };
    let rejectComplete!: (error: unknown) => void;
    apiMock.completeMcpAuth.mockImplementationOnce(() => new Promise<null>((_resolve, reject) => {
      rejectComplete = reject;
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
    fakes.toast.mockClear();

    rejectComplete(new DaemonApiError({
      code: 40929,
      msg: 'OAuth flow for "linear" failed: OAuth callback timed out',
      requestId: 'req-timeout',
    }));
    await settle();

    expect(rowByTitle('linear').querySelector('.ext-status-badge--warning')?.textContent).toContain('待授权');
    expect([...rowByTitle('linear').querySelectorAll('button')].some((item) => item.textContent?.trim() === '授权')).toBe(true);
    expect(fakes.toast).toHaveBeenCalledWith(expect.objectContaining({
      tone: 'danger',
      title: '授权失败，请稍后重试',
      actions: [expect.objectContaining({ label: '复制错误详情' })],
    }));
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
    expect(fakes.track).not.toHaveBeenCalledWith('extension_manage_oauth_finished', expect.anything());

    finishAuth();
    await settle();

    expect(fakes.track).toHaveBeenCalledWith('extension_manage_oauth_finished', {
      object_type: 'mcp',
      entry: 'status_badge',
      target_id: 'linear',
      origin: 'custom',
      outcome: 'ok',
    });
  });

  it('returns to pending authorization when cancelling a waiting row even if completion rejects first', async () => {
    authByName = { linear: 'oauth-required' };
    let rejectComplete!: (error: unknown) => void;
    let resolveCancel!: (value: null) => void;
    apiMock.completeMcpAuth.mockImplementationOnce(() => new Promise<null>((_resolve, reject) => {
      rejectComplete = reject;
    }));
    apiMock.cancelMcpAuth.mockImplementationOnce(() => {
      rejectComplete(new DaemonApiError({
        code: 40929,
        msg: 'OAuth flow for "linear" failed: OAuth authorization wait cancelled',
        requestId: 'req-cancel',
        details: { reason: 'cancelled' },
      }));
      return new Promise<null>((resolve) => {
        resolveCancel = resolve;
      });
    });
    await mountView();
    await openMcpTab();
    await vi.waitFor(() =>
      expect([...rowByTitle('linear').querySelectorAll('button')].some((item) => item.textContent?.trim() === '授权')).toBe(true),
    );

    [...rowByTitle('linear').querySelectorAll<HTMLButtonElement>('button')]
      .find((item) => item.textContent?.trim() === '授权')!
      .click();
    await settle();

    const waitingRow = rowByTitle('linear');
    expect(waitingRow.querySelector('.ext-item__title .ext-status-badge--muted')?.textContent).toContain('等待授权');
    expect(waitingRow.querySelector('.ext-item__title .ext-item__title-action button[aria-label="打开授权链接"]')).not.toBeNull();
    expect(
      [...waitingRow.querySelectorAll<HTMLElement>('.ext-item__title > *')].map((item) => item.className),
    ).toEqual(['ext-item__name', 'ext-status-badge ext-status-badge--muted', 'ext-item__title-action']);
    waitingRow.querySelector<HTMLButtonElement>('[aria-label="更多操作"]')!.click();
    await settle();
    expect(
      [...document.body.querySelectorAll<HTMLButtonElement>('.ext-row-menu__menu [role="menuitem"]')]
        .map((item) => item.textContent?.trim()),
    ).toEqual(['编辑', '删除']);
    document.body.click();
    await settle();

    [...rowByTitle('linear').querySelectorAll<HTMLButtonElement>('.ext-item__actions button')]
      .find((item) => item.textContent?.trim() === '取消授权')!
      .click();
    await settle();
    resolveCancel(null);
    await settle();

    expect(apiMock.cancelMcpAuth).toHaveBeenCalledWith('flow-1');
    expect(rowByTitle('linear').querySelector('.ext-status-badge--warning')?.textContent).toContain('待授权');
    expect([...rowByTitle('linear').querySelectorAll('button')].some((item) => item.textContent?.trim() === '授权')).toBe(true);
    expect(fakes.track).toHaveBeenCalledWith('extension_manage_oauth_finished', {
      object_type: 'mcp',
      entry: 'status_badge',
      target_id: 'linear',
      origin: 'custom',
      outcome: 'cancelled',
    });
  });

  it('returns to pending authorization when the browser callback denies access', async () => {
    authByName = { linear: 'oauth-required' };
    let rejectComplete!: (error: unknown) => void;
    apiMock.completeMcpAuth.mockImplementationOnce(() => new Promise<null>((_resolve, reject) => {
      rejectComplete = reject;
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

    rejectComplete(new DaemonApiError({
      code: 40929,
      msg: 'OAuth flow for "linear" failed: OAuth error: access_denied',
      requestId: 'req-denied',
      details: { reason: 'cancelled' },
    }));
    await settle();

    expect(rowByTitle('linear').querySelector('.ext-status-badge--warning')?.textContent).toContain('待授权');
    expect([...rowByTitle('linear').querySelectorAll('button')].some((item) => item.textContent?.trim() === '授权')).toBe(true);
    expect(fakes.track).toHaveBeenCalledWith('extension_manage_oauth_finished', {
      object_type: 'mcp',
      entry: 'status_badge',
      target_id: 'linear',
      origin: 'custom',
      outcome: 'cancelled',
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
    items[1]!.click();
    await settle();

    const confirm = document.body.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(confirm.textContent).toContain('删除 MCP 服务器');
    expect(confirm.textContent).toContain('pg');
    [...confirm.querySelectorAll<HTMLButtonElement>('button')].find((item) => item.textContent?.trim() === '删除')!.click();
    await settle();

    expect(apiMock.deleteMcpEntry).toHaveBeenCalledWith({ scope: 'global' }, 'pg');
    expect(group('custom')?.textContent).not.toContain('pg');
    expect(fakes.toast).toHaveBeenCalledWith(expect.objectContaining({ title: '已删除服务器 pg' }));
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
    [...confirm.querySelectorAll<HTMLButtonElement>('button')].find((item) => item.textContent?.trim() === '删除')!.click();
    await settle();

    expect(apiMock.deleteMcpEntry).toHaveBeenCalledWith({ scope: 'global' }, 'pg');
    expect(dialog()).toBeNull();
    expect(group('custom')?.textContent).not.toContain('pg');
    expect(fakes.toast).toHaveBeenCalledWith(expect.objectContaining({ title: '已删除服务器 pg' }));
  });

  it('warns before adding a global server whose name exists in the current project and saves on confirm', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    fakes.activeWorkspaceId = 'p-1';
    apiMock.listMcpEntries.mockImplementation(async (query?: AppMcpEntriesQuery) => {
      if (!query?.sources?.includes('custom')) return fixedEntries();
      const global = [entry({ name: 'linear', transport: 'http', summary: 'https://mcp.example.com/linear' })];
      if (query.projectId !== 'p-1') return global;
      return [
        ...global,
        entry({ name: 'docs', scope: 'project', projectId: 'p-1', projectDir: '/work/kimi-code', enabled: false }),
      ];
    });
    await mountView();
    await openMcpTab();
    await openAddMcpDialog();

    const payload = '{"mcpServers":{"docs":{"command":"npx","args":["-y","docs"]}}}';
    await typeJson(payload);
    dialogButton('保存').click();
    await vi.advanceTimersByTimeAsync(10);
    await settle();

    const confirm = () => [...document.body.querySelectorAll<HTMLElement>('[role="dialog"]')]
      .find((item) => item.textContent?.includes('已存在同名 MCP 服务器'));
    expect(confirm()?.textContent)
      .toContain('「KC 项目 1」项目中存在同名 MCP，在该项目会话中当前同名全局 MCP 将被项目 MCP 覆盖');

    [...confirm()!.querySelectorAll<HTMLButtonElement>('button')].find((item) => item.textContent?.trim() === '取消')!.click();
    await settle();
    expect(dialog()?.querySelector('textarea')?.value).toBe(payload);

    dialogButton('保存').click();
    await vi.advanceTimersByTimeAsync(10);
    await settle();
    [...confirm()!.querySelectorAll<HTMLButtonElement>('button')].find((item) => item.textContent?.trim() === '继续添加')!.click();
    await settle();

    expect(apiMock.saveMcpEntries).toHaveBeenCalledWith(
      { scope: 'global' },
      'create',
      [{ name: 'docs', entry: { command: 'npx', args: ['-y', 'docs'] } }],
      undefined,
    );
    expect(fakes.toast).toHaveBeenCalledWith(expect.objectContaining({ tone: 'success', title: '已保存' }));
  });

  it('checks same-name conflicts against the active project while the list is filtered to another project', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    fakes.workspaces.push({ id: 'p-2', name: 'KC 项目 2', root: '/work/other' });
    try {
      fakes.activeWorkspaceId = 'p-1';
      apiMock.listMcpEntries.mockImplementation(async (query?: AppMcpEntriesQuery) => {
        if (!query?.sources?.includes('custom')) return fixedEntries();
        if (query.projectId === 'p-1') {
          return [entry({ name: 'alpha-only', scope: 'project', projectId: 'p-1', projectDir: '/work/kimi-code' })];
        }
        if (query.projectId === 'p-2') {
          return [entry({ name: 'beta-only', scope: 'project', projectId: 'p-2', projectDir: '/work/other' })];
        }
        return [];
      });
      await mountView();
      await openMcpTab();
      await chooseProjectScope(1);

      const confirm = () => [...document.body.querySelectorAll<HTMLElement>('[role="dialog"]')]
        .find((item) => item.textContent?.includes('已存在同名 MCP 服务器'));

      await openAddMcpDialog();
      await typeJson(serversJson(['beta-only']));
      dialogButton('保存').click();
      await vi.advanceTimersByTimeAsync(10);
      await settle();

      expect(apiMock.saveMcpEntries).toHaveBeenCalledWith(
        { scope: 'global' },
        'create',
        [{ name: 'beta-only', entry: { url: 'https://beta-only.example.com/mcp' } }],
        undefined,
      );
      expect(fakes.toast).toHaveBeenCalledWith(expect.objectContaining({ tone: 'success', title: '已保存' }));

      await chooseProjectScope(1);
      await openAddMcpDialog();
      await typeJson(serversJson(['alpha-only']));
      dialogButton('保存').click();
      await vi.advanceTimersByTimeAsync(10);
      await settle();

      expect(confirm()?.textContent)
        .toContain('「KC 项目 1」项目中存在同名 MCP，在该项目会话中当前同名全局 MCP 将被项目 MCP 覆盖');

      [...confirm()!.querySelectorAll<HTMLButtonElement>('button')].find((item) => item.textContent?.trim() === '继续添加')!.click();
      await settle();

      expect(apiMock.saveMcpEntries).toHaveBeenLastCalledWith(
        { scope: 'global' },
        'create',
        [{ name: 'alpha-only', entry: { url: 'https://alpha-only.example.com/mcp' } }],
        undefined,
      );
    } finally {
      fakes.workspaces.pop();
    }
  });

  it('keeps the last entry when one JSON repeats a server name', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await mountView();
    await openMcpTab();
    await openAddMcpDialog();

    await typeJson('{"mcpServers":{"docs":{"command":"first"},"docs":{"command":"last"}}}');
    dialogButton('保存').click();
    await vi.advanceTimersByTimeAsync(10);
    await settle();

    expect(apiMock.saveMcpEntries).toHaveBeenCalledWith(
      { scope: 'global' },
      'create',
      [{ name: 'docs', entry: { command: 'last' } }],
      undefined,
    );
    expect(fakes.toast).toHaveBeenCalledWith(expect.objectContaining({ tone: 'success', title: '已保存' }));
  });

  it('shows an info hint on a global server shadowed by the current project and keeps its switch usable', async () => {
    fakes.activeWorkspaceId = 'p-1';
    apiMock.listMcpEntries.mockImplementation(async (query?: AppMcpEntriesQuery) => {
      if (!query?.sources?.includes('custom')) return fixedEntries();
      const global = [entry({ name: 'docs', transport: 'http', summary: 'https://global.example.com/mcp' })];
      if (query.projectId !== 'p-1') return global;
      return [
        ...global,
        entry({ name: 'docs', scope: 'project', projectId: 'p-1', projectDir: '/work/kimi-code', transport: 'http' }),
      ];
    });
    apiMock.setMcpEntryEnabled.mockResolvedValue(entry({ name: 'docs', enabled: false }));
    await mountView();
    await openMcpTab();

    const row = rowByTitle('docs');
    const info = row.querySelector<HTMLElement>('.ext-override-info')!;
    expect(info.getAttribute('aria-label'))
      .toBe('「KC 项目 1」项目中存在同名 MCP，在该项目会话中当前同名全局 MCP 将被项目 MCP 覆盖');
    expect(await readTooltip(info))
      .toBe('「KC 项目 1」项目中存在同名 MCP，在该项目会话中当前同名全局 MCP 将被项目 MCP 覆盖');

    const toggle = row.querySelector<HTMLButtonElement>('[role="switch"]')!;
    expect(toggle.disabled).toBe(false);
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    toggle.click();
    await settle();
    expect(apiMock.setMcpEntryEnabled).toHaveBeenCalledWith({ scope: 'global' }, 'docs', false);
  });

  it('shows an info hint after the source tag on a project server overriding an enabled global one', async () => {
    apiMock.listMcpEntries.mockImplementation(async (query?: AppMcpEntriesQuery) => {
      if (!query?.sources?.includes('custom')) return fixedEntries();
      if (query.projectId !== 'p-1') return globalEntries();
      return [
        ...globalEntries(),
        entry({ name: 'pg', scope: 'project', projectId: 'p-1', projectDir: '/work/kimi-code', summary: 'npx -y project-pg' }),
      ];
    });
    await mountView();
    await openMcpTab();
    await chooseFirstProjectScope();

    const title = rowByTitle('pg').querySelector<HTMLElement>('.ext-item__title')!;
    expect(
      [...title.querySelectorAll<HTMLElement>('.ext-item__name, .ext-source, .ext-override-info')]
        .map((item) => item.className),
    ).toEqual(['ext-item__name', 'ext-source', 'ext-override-info']);
    expect(await readTooltip(title.querySelector<HTMLElement>('.ext-override-info')!))
      .toBe('在该项目中会覆盖同名全局 MCP');
  });
});

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { __resetPluginsForTests, usePlugins } from '../src/composables/usePlugins';
import { DaemonApiError, type AppMcpEntriesQuery, type AppMcpEntry } from '@moonshot-ai/app-core/api';
import { initClientApi } from '../src/client/api';
import { createFakeKimiWebApi } from '../src/testing/fakeKimiWebApi';
import { __resetMcpAuthorizationForTests, useMcpAuthorization } from '../src/composables/useMcpAuthorization';
import { mcpConflictDetails, mcpTargetOf, useMcpEntries } from '../src/composables/useMcpEntries';

const apiMock = {
  listMcpEntries: vi.fn(),
  setMcpEntryEnabled: vi.fn(),
  getMcpAuthStatuses: vi.fn(),
  inspectMcpAuthStatuses: vi.fn(),
};

initClientApi(createFakeKimiWebApi(apiMock as never));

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

beforeEach(() => {
  vi.clearAllMocks();
  __resetMcpAuthorizationForTests();
  __resetPluginsForTests();
  usePlugins().state.installed = [];
  apiMock.getMcpAuthStatuses.mockResolvedValue([]);
  apiMock.inspectMcpAuthStatuses.mockResolvedValue([]);
  apiMock.listMcpEntries.mockImplementation(async (query?: AppMcpEntriesQuery) => {
    if (query?.sources?.includes('custom')) {
      return [entry({ name: 'pg', scope: query.scopes?.[0] ?? 'global', ...(query.projectId === undefined ? {} : { projectId: query.projectId, projectDir: '/work/proj' }) })];
    }
    return [
      entry({ name: 'plugin-acme:tools', source: 'plugin', editable: false, transport: 'http', plugin: { id: 'acme', name: 'Acme' } }),
      entry({ name: 'plugin-org:wiki', source: 'plugin', editable: false, managed: true, transport: 'http', plugin: { id: 'org', name: 'Org' } }),
      entry({ name: 'org-policy', source: 'managed', editable: false, managed: true }),
    ];
  });
});

describe('useMcpEntries', () => {
  it('loads global custom entries alongside plugin and managed entries', async () => {
    const mcp = useMcpEntries();
    await mcp.refresh(null);

    expect(apiMock.listMcpEntries).toHaveBeenCalledWith({ sources: ['custom'], scopes: ['global'] });
    expect(apiMock.listMcpEntries).toHaveBeenCalledWith({ sources: ['plugin', 'managed'] });
    expect(mcp.groups.value.custom.map((item) => item.name)).toEqual(['pg']);
    expect(mcp.groups.value.plugin.map((item) => item.name)).toEqual(['plugin-acme:tools']);
    expect(mcp.groups.value.managed.map((item) => item.name)).toEqual(['plugin-org:wiki', 'org-policy']);
  });

  it('hides MCP entries from disabled plugins', async () => {
    const plugins = usePlugins();
    plugins.state.installed = [{
      id: 'acme',
      displayName: 'Acme',
      enabled: false,
      state: 'ok',
      skillCount: 0,
      mcpServerCount: 1,
      enabledMcpServerCount: 0,
      hookCount: 0,
      commandCount: 0,
      hasErrors: false,
      source: 'local-path',
      origin: 'marketplace',
      installedAt: '2026-01-01T00:00:00Z',
    }];
    const mcp = useMcpEntries();
    await mcp.refresh(null);

    expect(mcp.groups.value.plugin).toEqual([]);
    expect(mcp.entries.value.some((item) => item.plugin?.id === 'acme')).toBe(false);
  });

  it('narrows custom entries to one project and probes OAuth with the project cwd', async () => {
    const mcp = useMcpEntries();
    await mcp.refresh('proj-1');
    await vi.waitFor(() => expect(apiMock.inspectMcpAuthStatuses).toHaveBeenCalled());

    expect(apiMock.listMcpEntries).toHaveBeenCalledWith({ sources: ['custom'], scopes: ['project'], projectId: 'proj-1' });
    expect(mcpTargetOf(mcp.groups.value.custom[0]!)).toEqual({ scope: 'project', projectId: 'proj-1' });
    expect(apiMock.getMcpAuthStatuses).toHaveBeenCalledWith({ cwd: '/work/proj' });
  });

  it('toggles a project server against its project target and updates the row', async () => {
    apiMock.setMcpEntryEnabled.mockResolvedValue(entry({ name: 'pg', scope: 'project', projectId: 'proj-1', enabled: false }));
    const mcp = useMcpEntries();
    await mcp.refresh('proj-1');

    await expect(mcp.setEnabled(mcp.groups.value.custom[0]!, false)).resolves.toBe(true);

    expect(apiMock.setMcpEntryEnabled).toHaveBeenCalledWith({ scope: 'project', projectId: 'proj-1' }, 'pg', false);
    expect(mcp.groups.value.custom[0]?.enabled).toBe(false);
  });

  it('refuses to toggle read-only plugin or managed servers', async () => {
    const mcp = useMcpEntries();
    await mcp.refresh(null);

    await expect(mcp.setEnabled(mcp.groups.value.plugin[0]!, false)).resolves.toBe(false);
    await expect(mcp.setEnabled(mcp.groups.value.managed[0]!, false)).resolves.toBe(false);
    expect(apiMock.setMcpEntryEnabled).not.toHaveBeenCalled();
  });

  it('refuses to toggle a custom server overridden by a managed server', async () => {
    apiMock.listMcpEntries.mockImplementation(async (query?: AppMcpEntriesQuery) =>
      query?.sources?.includes('custom')
        ? [entry({ name: 'pg', overriddenBy: { source: 'managed' } })]
        : [entry({ name: 'pg', source: 'managed', editable: false, managed: true })],
    );
    const mcp = useMcpEntries();
    await mcp.refresh(null);

    await expect(mcp.setEnabled(mcp.groups.value.custom[0]!, false)).resolves.toBe(false);
    expect(apiMock.setMcpEntryEnabled).not.toHaveBeenCalled();
  });

  it('keeps the previous list when manually refreshing the same scope fails', async () => {
    const mcp = useMcpEntries();
    await mcp.refresh('proj-1');
    apiMock.listMcpEntries.mockRejectedValue(new DaemonApiError({
      code: 40001,
      msg: 'Invalid JSON in /work/proj/.mcp.json',
      requestId: 'req-1',
    }));

    await mcp.refresh('proj-1');

    expect(mcp.error.value).toContain('/work/proj/.mcp.json');
    expect(mcp.groups.value.custom).toHaveLength(1);
    expect(mcp.loaded.value).toBe(true);
  });

  it('extracts conflict details from a 40944 DaemonApiError', () => {
    const conflictError = new DaemonApiError({
      code: 40944,
      msg: 'MCP server "pg" already exists',
      requestId: 'req-2',
      details: { conflicts: [{ name: 'pg', source: 'custom', scope: 'global', configPath: '/home/u/.kimi-code/mcp.json' }] },
    });

    expect(mcpConflictDetails(conflictError)).toEqual([
      { name: 'pg', source: 'custom', scope: 'global', configPath: '/home/u/.kimi-code/mcp.json' },
    ]);
    expect(mcpConflictDetails(new Error('other'))).toEqual([]);
  });

  it('inspects plugin servers with plugin locators so custom servers in the same batch still get live OAuth discovery', async () => {
    apiMock.listMcpEntries.mockImplementation(async (query?: AppMcpEntriesQuery) =>
      query?.sources?.includes('custom')
        ? [entry({ name: 'linear', transport: 'http', summary: 'https://mcp.example.com/linear' })]
        : [entry({ name: 'plugin-acme:tools', source: 'plugin', editable: false, transport: 'http', plugin: { id: 'acme', name: 'Acme' } })],
    );
    apiMock.inspectMcpAuthStatuses.mockImplementation(async (locators: { source: string; name?: string; pluginId?: string; serverName?: string }[]) => {
      for (const locator of locators) {
        if (locator.source === 'global' && locator.name?.startsWith('plugin-')) {
          throw new DaemonApiError({ code: 40408, msg: `MCP server "${locator.name}" was not found`, requestId: 'req-4' });
        }
      }
      return [{ name: 'linear', authStatus: 'oauth-required' as const }];
    });

    const mcp = useMcpEntries();
    await mcp.refresh(null);
    await vi.waitFor(() => expect(useMcpAuthorization().states['global:linear']?.status).toBe('oauth-required'));

    expect(apiMock.inspectMcpAuthStatuses).toHaveBeenCalledWith(
      expect.arrayContaining([
        { source: 'global', name: 'linear' },
        { source: 'plugin', pluginId: 'acme', serverName: 'tools' },
      ]),
      undefined,
    );
  });

  it('probes a custom HTTP server for OAuth right after enabling it', async () => {
    apiMock.listMcpEntries.mockImplementation(async (query?: AppMcpEntriesQuery) =>
      query?.sources?.includes('custom')
        ? [entry({ name: 'linear', transport: 'http', enabled: false })]
        : [],
    );
    apiMock.setMcpEntryEnabled.mockResolvedValue(entry({ name: 'linear', transport: 'http', enabled: true }));
    const mcp = useMcpEntries();
    await mcp.refresh(null);
    apiMock.inspectMcpAuthStatuses.mockClear();

    await mcp.setEnabled(mcp.groups.value.custom[0]!, true);
    await vi.waitFor(() => expect(apiMock.inspectMcpAuthStatuses).toHaveBeenCalledWith([{ source: 'global', name: 'linear' }], undefined));
  });

  it('clears stale rows from another scope when switching to a project whose config fails to load', async () => {
    const mcp = useMcpEntries();
    await mcp.refresh(null);
    expect(mcp.groups.value.custom).toHaveLength(1);

    apiMock.listMcpEntries.mockRejectedValueOnce(new DaemonApiError({
      code: 40001,
      msg: 'Invalid JSON in /work/proj/.mcp.json',
      requestId: 'req-5',
    }));
    await mcp.refresh('proj-1');

    expect(mcp.groups.value.custom).toHaveLength(0);
    expect(mcp.loaded.value).toBe(false);
    expect(mcp.error.value).toContain('/work/proj/.mcp.json');

    await mcp.refresh('proj-1');
    expect(mcp.groups.value.custom).toHaveLength(1);
  });
});

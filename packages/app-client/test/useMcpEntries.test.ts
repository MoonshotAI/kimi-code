import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DaemonApiError, type AppMcpEntriesQuery, type AppMcpEntry } from '@moonshot-ai/app-core/api';
import { initClientApi } from '../src/client/api';
import { createFakeKimiWebApi } from '../src/testing/fakeKimiWebApi';
import { __resetMcpAuthorizationForTests } from '../src/composables/useMcpAuthorization';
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
  apiMock.getMcpAuthStatuses.mockResolvedValue([]);
  apiMock.inspectMcpAuthStatuses.mockResolvedValue([]);
  apiMock.listMcpEntries.mockImplementation(async (query?: AppMcpEntriesQuery) => {
    if (query?.sources?.includes('custom')) {
      return [entry({ name: 'pg', scope: query.scopes?.[0] ?? 'global', ...(query.projectId === undefined ? {} : { projectId: query.projectId, projectDir: '/work/proj' }) })];
    }
    return [
      entry({ name: 'plugin-acme:tools', source: 'plugin', editable: false, transport: 'http', plugin: { id: 'acme', name: 'Acme' } }),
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
    expect(mcp.groups.value.managed.map((item) => item.name)).toEqual(['org-policy']);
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

  it('keeps the previous list when a broken config file fails a refresh', async () => {
    const mcp = useMcpEntries();
    await mcp.refresh(null);
    apiMock.listMcpEntries.mockRejectedValue(new DaemonApiError({
      code: 40001,
      msg: 'Invalid JSON in /work/proj/.mcp.json',
      requestId: 'req-1',
    }));

    await mcp.refresh('proj-1');

    expect(mcp.error.value).toContain('/work/proj/.mcp.json');
    expect(mcp.groups.value.custom).toHaveLength(1);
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
});

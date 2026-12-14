import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppPluginSummary, AppSkillEntriesQuery, AppSkillEntry } from '@moonshot-ai/app-core/api';
import { initClientApi } from '../src/client/api';
import { createFakeKimiWebApi } from '../src/testing/fakeKimiWebApi';
import { usePlugins, __resetPluginsForTests } from '../src/composables/usePlugins';
import { useSkills } from '../src/composables/useSkills';

const apiMock = {
  listSkillEntries: vi.fn(),
  setSkillEntryEnabled: vi.fn(),
  getPluginInfo: vi.fn(),
};

initClientApi(createFakeKimiWebApi(apiMock as never));

function skillEntry(overrides: Partial<AppSkillEntry>): AppSkillEntry {
  return {
    name: 'skill',
    description: 'desc',
    source: 'custom',
    scope: 'global',
    enabled: true,
    toggleable: true,
    ...overrides,
  };
}

function pluginSummary(id: string, enabled: boolean, skillCount = 1): AppPluginSummary {
  return {
    id,
    displayName: `Plugin ${id}`,
    enabled,
    state: 'ok',
    skillCount,
    mcpServerCount: 0,
    enabledMcpServerCount: 0,
    hookCount: 0,
    commandCount: 0,
    hasErrors: false,
    source: 'local-path',
    origin: 'marketplace',
    installedAt: '2026-01-01T00:00:00Z',
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

beforeEach(() => {
  vi.clearAllMocks();
  __resetPluginsForTests();
  const plugins = usePlugins();
  plugins.state.installed = [];
  apiMock.listSkillEntries.mockImplementation(async (query?: AppSkillEntriesQuery) => {
    if (query?.sources?.includes('custom')) {
      return [skillEntry({ name: 'notes', path: '/skills/notes/SKILL.md', scope: query.scopes?.[0] ?? 'global' })];
    }
    return [
      skillEntry({ name: 'plugin-skill', source: 'plugin', toggleable: false, plugin: { id: 'acme', name: 'Acme' } }),
      skillEntry({ name: 'write-goal', source: 'builtin', toggleable: false }),
    ];
  });
  apiMock.getPluginInfo.mockResolvedValue({ skills: [], mcpServers: [] });
});

describe('useSkills', () => {
  it('loads global custom skills together with plugin and builtin skills', async () => {
    const skills = useSkills();
    await skills.refresh(null);

    expect(apiMock.listSkillEntries).toHaveBeenCalledWith({ sources: ['custom'], scopes: ['global'] });
    expect(apiMock.listSkillEntries).toHaveBeenCalledWith({ sources: ['plugin', 'builtin'] });
    expect(skills.groups.value.custom.map((item) => item.name)).toEqual(['notes']);
    expect(skills.groups.value.plugin.map((item) => item.name)).toEqual(['plugin-skill']);
    expect(skills.groups.value.builtin.map((item) => item.name)).toEqual(['write-goal']);
    expect(skills.loaded.value).toBe(true);
  });

  it('places skills from managed plugins into the managed group', async () => {
    const plugins = usePlugins();
    plugins.state.installed = [{ ...pluginSummary('acme', true, 1), managed: true }];
    const skills = useSkills();
    await skills.refresh(null);

    expect(skills.groups.value.managed.map((item) => item.name)).toEqual(['plugin-skill']);
    expect(skills.groups.value.plugin).toEqual([]);
  });

  it('narrows custom skills to one project without changing plugin and builtin groups', async () => {
    const skills = useSkills();
    await skills.refresh('proj-1');

    expect(apiMock.listSkillEntries).toHaveBeenCalledWith({ sources: ['custom'], scopes: ['project'], projectId: 'proj-1' });
    expect(skills.groups.value.custom[0]?.scope).toBe('project');
    expect(skills.groups.value.plugin).toHaveLength(1);
    expect(skills.groups.value.builtin).toHaveLength(1);
  });

  it('lists skills of disabled plugins as unavailable and drops the copy once re-enabled', async () => {
    const plugins = usePlugins();
    plugins.state.installed = [pluginSummary('off-plugin', false, 1)];
    apiMock.getPluginInfo.mockResolvedValue({
      skills: [{ name: 'paused-skill', description: 'From disabled plugin' }],
      mcpServers: [],
    });

    const skills = useSkills();
    await skills.refresh(null);

    expect(apiMock.getPluginInfo).toHaveBeenCalledWith('off-plugin', undefined);
    const paused = skills.groups.value.plugin.find((item) => item.name === 'paused-skill');
    expect(paused).toMatchObject({ enabled: false, toggleable: false, plugin: { id: 'off-plugin', name: 'Plugin off-plugin' } });
    expect(skills.pluginDisabled(paused!)).toBe(true);

    plugins.state.installed = [pluginSummary('off-plugin', true, 1)];
    await skills.refresh(null);
    expect(skills.groups.value.plugin.some((item) => item.plugin?.id === 'off-plugin')).toBe(false);
  });

  it('toggles a custom skill by path and updates the entry in place', async () => {
    apiMock.setSkillEntryEnabled.mockResolvedValue(
      skillEntry({ name: 'notes', path: '/skills/notes/SKILL.md', enabled: false }),
    );
    const skills = useSkills();
    await skills.refresh(null);

    const target = skills.groups.value.custom[0]!;
    await expect(skills.setEnabled(target, false)).resolves.toBe(true);

    expect(apiMock.setSkillEntryEnabled).toHaveBeenCalledWith('/skills/notes/SKILL.md', false);
    expect(skills.groups.value.custom[0]?.enabled).toBe(false);
    expect(skills.rowErrors['/skills/notes/SKILL.md']).toBeUndefined();
  });

  it('keeps the current state and records the error when toggling fails', async () => {
    apiMock.setSkillEntryEnabled.mockRejectedValue(new Error('permission denied'));
    const skills = useSkills();
    await skills.refresh(null);

    const target = skills.groups.value.custom[0]!;
    await expect(skills.setEnabled(target, false)).resolves.toBe(false);

    expect(skills.groups.value.custom[0]?.enabled).toBe(true);
    expect(skills.rowErrors['/skills/notes/SKILL.md']).toBe('permission denied');
  });

  it('ignores toggle requests for plugin and builtin skills', async () => {
    const skills = useSkills();
    await skills.refresh(null);

    await expect(skills.setEnabled(skills.groups.value.builtin[0]!, false)).resolves.toBe(false);
    expect(apiMock.setSkillEntryEnabled).not.toHaveBeenCalled();
  });

  it('drops stale list responses when the selected project changes quickly', async () => {
    const slow = deferred<AppSkillEntry[]>();
    apiMock.listSkillEntries.mockImplementation(async (query?: AppSkillEntriesQuery) => {
      if (query?.projectId === 'slow-project') return slow.promise;
      if (query?.sources?.includes('custom')) {
        return [skillEntry({ name: 'fast-skill', scope: 'project', projectId: query.projectId })];
      }
      return [];
    });

    const skills = useSkills();
    const first = skills.refresh('slow-project');
    const second = skills.refresh('fast-project');
    await second;
    slow.resolve([skillEntry({ name: 'stale-skill', scope: 'project', projectId: 'slow-project' })]);
    await first;

    expect(skills.groups.value.custom.map((item) => item.name)).toEqual(['fast-skill']);
  });
});

import { computed, watch, type MaybeRefOrGetter } from 'vue';
import type {
  AppPluginSummary,
  AppSkillEntriesQuery,
  AppSkillEntry,
  AppSkillFileContent,
  AppSkillFileEntry,
  AppSkillFileTarget,
} from '../../../core/api';
import { getClientApi } from '../../client/api';
import { extensionListErrorMessage, useExtensionList } from '../plugins/useExtensionList';
import { useEnabledPluginEntries, usePlugins } from '../plugins/usePlugins';
import { useWorkspaceViews } from '../useWorkspaceViews';

function sameSkill(a: AppSkillEntry, b: AppSkillEntry): boolean {
  if (a.source === 'plugin') return b.source === 'plugin' && a.plugin?.id === b.plugin?.id && a.name === b.name;
  if (a.source === 'builtin') return b.source === 'builtin' && a.name === b.name;
  return b.source === 'custom' && b.scope === a.scope && b.projectId === a.projectId && b.path === a.path;
}

export function useSkills(options?: { locale?: MaybeRefOrGetter<string> }) {
  const { state: pluginsState } = usePlugins({ locale: options?.locale });
  const list = useExtensionList<AppSkillEntry>();
  const { entries, loaded, busy, rowErrors } = list;

  const visibleEntries = useEnabledPluginEntries(entries);
  const { activeWorkspaceId, isLocalWorkspace } = useWorkspaceViews();
  let loadedProjectId: string | null | undefined;
  watch([activeWorkspaceId, isLocalWorkspace], () => {
    if (loadedProjectId === null) void refresh(null);
  });

  const groups = computed(() => {
    const managedPluginIds = new Set(
      pluginsState.installed.filter((plugin) => plugin.managed === true).map((plugin) => plugin.id),
    );
    return {
      custom: visibleEntries.value.filter((entry) => entry.source === 'custom'),
      managed: visibleEntries.value.filter(
        (entry) => entry.source === 'plugin' && entry.plugin !== undefined && managedPluginIds.has(entry.plugin.id),
      ),
      plugin: visibleEntries.value.filter(
        (entry) => entry.source === 'plugin' && (entry.plugin === undefined || !managedPluginIds.has(entry.plugin.id)),
      ),
      builtin: visibleEntries.value.filter((entry) => entry.source === 'builtin'),
    };
  });

  async function refresh(projectId: string | null): Promise<void> {
    const contextProjectId = projectId ?? (isLocalWorkspace.value ? activeWorkspaceId.value : null);
    const counterpartQuery: AppSkillEntriesQuery | null = projectId !== null
      ? { sources: ['custom'], scopes: ['global'] }
      : contextProjectId === null
        ? null
        : { sources: ['custom'], scopes: ['project'], projectId: contextProjectId };
    await list.runRefresh(
      async () => {
        const api = getClientApi();
        const customQuery: AppSkillEntriesQuery = projectId === null
          ? { sources: ['custom'], scopes: ['global'] }
          : { sources: ['custom'], scopes: ['project'], projectId };
        const [custom, fixed, counterpart] = await Promise.all([
          api.listSkillEntries(customQuery),
          api.listSkillEntries({
            sources: ['plugin', 'builtin'],
            ...(projectId === null ? {} : { projectId }),
          }),
          counterpartQuery === null ? Promise.resolve([]) : api.listSkillEntries(counterpartQuery),
        ]);
        const enabledCounterpartNames = new Set(counterpart.filter((entry) => entry.enabled).map((entry) => entry.name.toLocaleLowerCase()));
        const related = custom.map((entry) => {
          if (entry.overriddenBy !== undefined || !entry.enabled || !enabledCounterpartNames.has(entry.name.toLocaleLowerCase())) return entry;
          if (projectId === null && contextProjectId !== null) {
            return { ...entry, shadowedByProject: { projectId: contextProjectId } };
          }
          return projectId === null ? entry : { ...entry, coversGlobal: true };
        });
        return [...related, ...fixed.filter((entry) => !related.some((existing) => sameSkill(existing, entry)))];
      },
      () => {
        loadedProjectId = projectId;
      },
      () => {
        if (loadedProjectId === projectId) return;
        entries.value = [];
        loaded.value = false;
      },
    );
  }

  async function setEnabled(entry: AppSkillEntry, enabled: boolean): Promise<boolean> {
    const path = entry.path;
    if (!entry.toggleable || entry.overriddenBy !== undefined || path === undefined || busy[path] === true) return false;
    busy[path] = true;
    delete rowErrors[path];
    try {
      const updated = await getClientApi().setSkillEntryEnabled(path, enabled);
      entries.value = entries.value.map((item) =>
        item.path === path && sameSkill(item, entry) ? { ...item, name: updated.name, description: updated.description, enabled: updated.enabled } : item,
      );
      if (loaded.value) await refresh(loadedProjectId ?? null);
      return true;
    } catch (err) {
      rowErrors[path] = extensionListErrorMessage(err);
      return false;
    } finally {
      delete busy[path];
    }
  }

  async function remove(entry: AppSkillEntry): Promise<boolean> {
    const path = entry.path;
    if (entry.source !== 'custom' || path === undefined || busy[path] === true) return false;
    busy[path] = true;
    delete rowErrors[path];
    try {
      await getClientApi().deleteSkillEntry(path);
      entries.value = entries.value.filter((item) => item.path !== path);
      if (loaded.value) await refresh(loadedProjectId ?? null);
      return true;
    } catch (err) {
      rowErrors[path] = extensionListErrorMessage(err);
      return false;
    } finally {
      delete busy[path];
    }
  }

  function isPluginInstalled(pluginId: string): AppPluginSummary | undefined {
    return pluginsState.installed.find((plugin) => plugin.id === pluginId);
  }

  function fileTarget(entry: AppSkillEntry): AppSkillFileTarget | undefined {
    if (entry.source === 'builtin') return { builtin: entry.name };
    return entry.path === undefined ? undefined : { path: entry.path };
  }

  async function listFiles(entry: AppSkillEntry): Promise<AppSkillFileEntry[]> {
    const target = fileTarget(entry);
    if (target === undefined) return [];
    return getClientApi().listSkillFiles(target);
  }

  async function readFile(entry: AppSkillEntry, file: string): Promise<AppSkillFileContent> {
    const target = fileTarget(entry);
    if (target === undefined) throw new Error(`Skill "${entry.name}" has no files`);
    return getClientApi().readSkillFile(target, file);
  }

  return {
    ...list,
    entries: visibleEntries,
    groups,
    isPluginInstalled,
    refresh,
    setEnabled,
    remove,
    listFiles,
    readFile,
  };
}

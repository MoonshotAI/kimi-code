import { computed, reactive, ref, toValue, type MaybeRefOrGetter } from 'vue';
import { isDaemonApiError, type AppSkillEntriesQuery, type AppSkillEntry, type AppPluginSummary } from '@moonshot-ai/app-core/api';
import { getClientApi } from '../client/api';
import { usePlugins } from './usePlugins';

function skillErrorMessage(error: unknown): string {
  if (isDaemonApiError(error)) return error.message;
  return error instanceof Error ? error.message : String(error);
}

function sameSkill(a: AppSkillEntry, b: AppSkillEntry): boolean {
  if (a.source === 'plugin') return b.source === 'plugin' && a.plugin?.id === b.plugin?.id && a.name === b.name;
  if (a.source === 'builtin') return b.source === 'builtin' && a.name === b.name;
  return b.source === 'custom' && b.scope === a.scope && b.projectId === a.projectId && b.path === a.path;
}

export function useSkills(options?: { locale?: MaybeRefOrGetter<string> }) {
  const { state: pluginsState } = usePlugins({ locale: options?.locale });
  const entries = ref<AppSkillEntry[]>([]);
  const loading = ref(false);
  const loaded = ref(false);
  const error = ref<string | null>(null);
  const busy = reactive<Record<string, boolean>>({});
  const rowErrors = reactive<Record<string, string | undefined>>({});
  let requestGeneration = 0;

  const groups = computed(() => ({
    custom: entries.value.filter((entry) => entry.source === 'custom'),
    plugin: entries.value.filter((entry) => entry.source === 'plugin'),
    builtin: entries.value.filter((entry) => entry.source === 'builtin'),
  }));

  function pluginDisabled(entry: AppSkillEntry): boolean {
    if (entry.source !== 'plugin' || entry.plugin === undefined) return false;
    const plugin = pluginsState.installed.find((item) => item.id === entry.plugin?.id);
    return plugin !== undefined && !plugin.enabled;
  }

  async function loadDisabledPluginSkills(): Promise<AppSkillEntry[]> {
    const disabled = pluginsState.installed.filter((plugin) => !plugin.enabled && plugin.skillCount > 0);
    if (disabled.length === 0) return [];
    const api = getClientApi();
    const locale = toValue(options?.locale);
    const infos = await Promise.all(
      disabled.map(async (plugin) => ({
        plugin,
        info: await api.getPluginInfo(plugin.id, locale).catch(() => undefined),
      })),
    );
    const rows: AppSkillEntry[] = [];
    for (const { plugin, info } of infos) {
      if (info === undefined) continue;
      for (const skill of info.skills) {
        rows.push({
          name: skill.name,
          description: skill.description ?? '',
          source: 'plugin',
          scope: 'global',
          plugin: { id: plugin.id, name: plugin.displayName },
          enabled: false,
          toggleable: false,
        });
      }
    }
    return rows.toSorted((a, b) => a.name.localeCompare(b.name));
  }

  async function refresh(projectId: string | null): Promise<void> {
    const generation = ++requestGeneration;
    loading.value = true;
    error.value = null;
    const customQuery: AppSkillEntriesQuery = projectId === null
      ? { sources: ['custom'], scopes: ['global'] }
      : { sources: ['custom'], scopes: ['project'], projectId };
    try {
      const api = getClientApi();
      const [custom, fixed, disabledPluginEntries] = await Promise.all([
        api.listSkillEntries(customQuery),
        api.listSkillEntries({ sources: ['plugin', 'builtin'] }),
        loadDisabledPluginSkills(),
      ]);
      if (generation !== requestGeneration) return;
      const merged: AppSkillEntry[] = [...custom];
      for (const entry of [...fixed, ...disabledPluginEntries]) {
        if (!merged.some((existing) => sameSkill(existing, entry))) merged.push(entry);
      }
      entries.value = merged;
      loaded.value = true;
    } catch (err) {
      if (generation !== requestGeneration) return;
      error.value = skillErrorMessage(err);
    } finally {
      if (generation === requestGeneration) loading.value = false;
    }
  }

  async function setEnabled(entry: AppSkillEntry, enabled: boolean): Promise<boolean> {
    const path = entry.path;
    if (!entry.toggleable || path === undefined || busy[path] === true) return false;
    busy[path] = true;
    delete rowErrors[path];
    try {
      const updated = await getClientApi().setSkillEntryEnabled(path, enabled);
      entries.value = entries.value.map((item) =>
        item.path === path && sameSkill(item, entry) ? { ...item, name: updated.name, description: updated.description, enabled: updated.enabled } : item,
      );
      return true;
    } catch (err) {
      rowErrors[path] = skillErrorMessage(err);
      return false;
    } finally {
      delete busy[path];
    }
  }

  function isPluginInstalled(pluginId: string): AppPluginSummary | undefined {
    return pluginsState.installed.find((plugin) => plugin.id === pluginId);
  }

  return {
    entries,
    groups,
    loading,
    loaded,
    error,
    busy,
    rowErrors,
    pluginDisabled,
    isPluginInstalled,
    refresh,
    setEnabled,
  };
}

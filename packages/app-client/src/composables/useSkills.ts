import { computed, toValue, type MaybeRefOrGetter } from 'vue';
import type { AppSkillEntriesQuery, AppSkillEntry, AppPluginSummary } from '@moonshot-ai/app-core/api';
import { getClientApi } from '../client/api';
import { extensionListErrorMessage, useExtensionList } from './useExtensionList';
import { usePlugins } from './usePlugins';

function sameSkill(a: AppSkillEntry, b: AppSkillEntry): boolean {
  if (a.source === 'plugin') return b.source === 'plugin' && a.plugin?.id === b.plugin?.id && a.name === b.name;
  if (a.source === 'builtin') return b.source === 'builtin' && a.name === b.name;
  return b.source === 'custom' && b.scope === a.scope && b.projectId === a.projectId && b.path === a.path;
}

export function useSkills(options?: { locale?: MaybeRefOrGetter<string> }) {
  const { state: pluginsState } = usePlugins({ locale: options?.locale });
  const list = useExtensionList<AppSkillEntry>();
  const { entries, busy, rowErrors } = list;

  const groups = computed(() => {
    const managedPluginIds = new Set(
      pluginsState.installed.filter((plugin) => plugin.managed === true).map((plugin) => plugin.id),
    );
    return {
      custom: entries.value.filter((entry) => entry.source === 'custom'),
      managed: entries.value.filter(
        (entry) => entry.source === 'plugin' && entry.plugin !== undefined && managedPluginIds.has(entry.plugin.id),
      ),
      plugin: entries.value.filter(
        (entry) => entry.source === 'plugin' && (entry.plugin === undefined || !managedPluginIds.has(entry.plugin.id)),
      ),
      builtin: entries.value.filter((entry) => entry.source === 'builtin'),
    };
  });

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
    const customQuery: AppSkillEntriesQuery = projectId === null
      ? { sources: ['custom'], scopes: ['global'] }
      : { sources: ['custom'], scopes: ['project'], projectId };
    await list.runRefresh(async () => {
      const api = getClientApi();
      const [custom, fixed, disabledPluginEntries] = await Promise.all([
        api.listSkillEntries(customQuery),
        api.listSkillEntries({ sources: ['plugin', 'builtin'] }),
        loadDisabledPluginSkills(),
      ]);
      const merged: AppSkillEntry[] = [...custom];
      for (const entry of [...fixed, ...disabledPluginEntries]) {
        if (!merged.some((existing) => sameSkill(existing, entry))) merged.push(entry);
      }
      return merged;
    });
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
      rowErrors[path] = extensionListErrorMessage(err);
      return false;
    } finally {
      delete busy[path];
    }
  }

  function isPluginInstalled(pluginId: string): AppPluginSummary | undefined {
    return pluginsState.installed.find((plugin) => plugin.id === pluginId);
  }

  return {
    ...list,
    groups,
    pluginDisabled,
    isPluginInstalled,
    refresh,
    setEnabled,
  };
}

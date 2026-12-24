import { computed, watch } from 'vue';
import {
  isDaemonApiError,
  type AppMcpEditTarget,
  type AppMcpEntriesQuery,
  type AppMcpEntry,
  type AppMcpServerConflict,
  type AppMcpServerLocator,
} from '../../../core/api';
import { getClientApi } from '../../client/api';
import { extensionListErrorMessage, useExtensionList } from '../plugins/useExtensionList';
import { customMcpAuthStateKey, useMcpAuthorization } from './useMcpAuthorization';
import { useEnabledPluginEntries } from '../plugins/usePlugins';
import { useWorkspaceViews } from '../useWorkspaceViews';

export const MCP_SERVER_CONFLICT_CODE = 40944;

export function mcpEntryKey(entry: Pick<AppMcpEntry, 'source' | 'scope' | 'projectId' | 'name'>): string {
  return [entry.source, entry.scope, entry.projectId ?? '', entry.name].join(':');
}

export function mcpTargetOf(entry: Pick<AppMcpEntry, 'scope' | 'projectId'>): AppMcpEditTarget {
  return entry.scope === 'project' && entry.projectId !== undefined
    ? { scope: 'project', projectId: entry.projectId }
    : { scope: 'global' };
}

export const mcpErrorMessage = extensionListErrorMessage;

export function mcpConflictDetails(error: unknown): readonly AppMcpServerConflict[] {
  if (!isDaemonApiError(error) || error.code !== MCP_SERVER_CONFLICT_CODE) return [];
  const details = error.details as { conflicts?: unknown } | null | undefined;
  if (details === null || details === undefined || typeof details !== 'object' || !Array.isArray(details.conflicts)) {
    return [];
  }
  return details.conflicts as AppMcpServerConflict[];
}

function authLocatorOf(entry: AppMcpEntry): AppMcpServerLocator | undefined {
  if (entry.source !== 'plugin' || entry.plugin === undefined) return undefined;
  const prefix = `plugin-${entry.plugin.id}:`;
  const serverName = entry.name.startsWith(prefix) ? entry.name.slice(prefix.length) : entry.name;
  return { source: 'plugin', pluginId: entry.plugin.id, serverName };
}

export function useMcpEntries() {
  const authorization = useMcpAuthorization();
  const list = useExtensionList<AppMcpEntry>();
  const { entries, loaded, busy, rowErrors } = list;
  const visibleEntries = useEnabledPluginEntries(entries);
  const { activeWorkspaceId, isLocalWorkspace } = useWorkspaceViews();
  let loadedProjectId: string | null | undefined;
  watch([activeWorkspaceId, isLocalWorkspace], () => {
    if (loadedProjectId === null) void refresh(null);
  });

  const groups = computed(() => ({
    custom: visibleEntries.value.filter((entry) => entry.source === 'custom'),
    managed: visibleEntries.value.filter((entry) => entry.source !== 'custom' && entry.managed),
    plugin: visibleEntries.value.filter((entry) => entry.source === 'plugin' && !entry.managed),
  }));

  function refreshAuthorization(items: readonly AppMcpEntry[]): void {
    const targets = items
      .filter((entry) =>
        entry.overriddenBy === undefined &&
        entry.shadowedByProject === undefined &&
        (entry.source === 'custom' || (entry.source === 'plugin' && entry.enabled)),
      )
      .map((entry) => {
        const locator = authLocatorOf(entry);
        return {
          name: entry.name,
          transport: entry.transport,
          enabled: entry.enabled,
          ...(entry.source === 'custom' ? { stateKey: customMcpAuthStateKey(entry) } : {}),
          ...(locator === undefined ? {} : { locator }),
          ...(entry.scope === 'project' && entry.projectDir !== undefined ? { cwd: entry.projectDir } : {}),
        };
      });
    void authorization.refreshServers(targets).catch(() => undefined);
  }

  async function refresh(projectId: string | null): Promise<void> {
    const contextProjectId = projectId ?? (isLocalWorkspace.value ? activeWorkspaceId.value : null);
    const customQuery: AppMcpEntriesQuery = projectId === null
      ? { sources: ['custom'], scopes: ['global'] }
      : { sources: ['custom'], scopes: ['project'], projectId };
    const counterpartQuery: AppMcpEntriesQuery | null = projectId !== null
      ? { sources: ['custom'], scopes: ['global'] }
      : contextProjectId === null
        ? null
        : { sources: ['custom'], scopes: ['project'], projectId: contextProjectId };
    await list.runRefresh(
      async () => {
        const api = getClientApi();
        const [custom, fixed, counterpart] = await Promise.all([
          api.listMcpEntries(customQuery),
          api.listMcpEntries({ sources: ['plugin', 'managed'] }),
          counterpartQuery === null ? Promise.resolve([]) : api.listMcpEntries(counterpartQuery),
        ]);
        const enabledCounterpartNames = new Set(counterpart.filter((entry) => entry.enabled).map((entry) => entry.name));
        const related = custom.map((entry) => {
          if (entry.overriddenBy !== undefined || !entry.enabled || !enabledCounterpartNames.has(entry.name)) return entry;
          if (projectId === null && contextProjectId !== null) {
            return { ...entry, shadowedByProject: { projectId: contextProjectId } };
          }
          return projectId === null ? entry : { ...entry, coversGlobal: true };
        });
        return [...related, ...fixed];
      },
      (merged) => {
        loadedProjectId = projectId;
        refreshAuthorization(merged);
      },
      () => {
        if (loadedProjectId === projectId) return;
        entries.value = [];
        loaded.value = false;
      },
    );
  }

  async function setEnabled(entry: AppMcpEntry, enabled: boolean): Promise<boolean> {
    const key = mcpEntryKey(entry);
    if (!entry.editable || entry.overriddenBy !== undefined || busy[key] === true) return false;
    busy[key] = true;
    delete rowErrors[key];
    try {
      const updated = await getClientApi().setMcpEntryEnabled(mcpTargetOf(entry), entry.name, enabled);
      entries.value = entries.value.map((item) =>
        mcpEntryKey(item) === key
          ? {
              ...item,
              enabled: updated.enabled,
              ...(updated.enabled ? {} : { shadowedByProject: undefined, coversGlobal: undefined }),
            }
          : item,
      );
      if (updated.enabled && loaded.value) await refresh(loadedProjectId ?? null);
      return true;
    } catch (err) {
      rowErrors[key] = extensionListErrorMessage(err);
      return false;
    } finally {
      delete busy[key];
    }
  }

  async function remove(entry: AppMcpEntry): Promise<boolean> {
    const key = mcpEntryKey(entry);
    if (entry.source !== 'custom' || !entry.editable || busy[key] === true) return false;
    busy[key] = true;
    delete rowErrors[key];
    try {
      await getClientApi().deleteMcpEntry(mcpTargetOf(entry), entry.name);
      entries.value = entries.value.filter((item) => mcpEntryKey(item) !== key);
      return true;
    } catch (err) {
      rowErrors[key] = extensionListErrorMessage(err);
      return false;
    } finally {
      delete busy[key];
    }
  }

  return {
    ...list,
    entries: visibleEntries,
    groups,
    refresh,
    setEnabled,
    remove,
  };
}

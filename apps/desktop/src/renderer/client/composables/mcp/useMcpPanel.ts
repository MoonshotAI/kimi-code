import { computed, ref } from 'vue';
import { useKimiI18n } from '../../../i18n';
import type { AppMcpEntry, AppMcpEntryTransport } from '../../../core/api';
import { customMcpAuthStateKey, type McpAuthorizationTarget, type McpAuthorizationViewState, type useMcpAuthorization } from './useMcpAuthorization';
import { mcpEntryKey, mcpTargetOf } from './useMcpEntries';
import { mcpTransportLabel } from './mcpPresentation';
import { isMcpAuthAuthorized, isMcpAuthCancellable, isMcpAuthVisible, type McpAuthErrorKind } from './mcpAuthPresentation';
import { useMcpAuthFlow, type McpAuthOutcome } from './useMcpAuthFlow';
import { itemProjectLabel, matchesItemQuery } from '../plugins/itemUtils';
import { useDeleteConfirm } from '../plugins/useDeleteConfirm';

export interface McpPanelGroups {
  custom: AppMcpEntry[];
  plugin: AppMcpEntry[];
  managed: AppMcpEntry[];
}

export interface McpPanelSection {
  key: string;
  title: string;
  rows: readonly AppMcpEntry[];
  showEmpty?: boolean;
}

export interface McpPanelMenuItem {
  key: string;
  label: string;
  icon?: 'pencil' | 'plugin' | 'log-out' | 'trash';
  danger?: boolean;
  separatorBefore?: boolean;
}

const OUTCOME_RESULT: Record<McpAuthOutcome, 'success' | 'cancelled' | 'failed'> = {
  ok: 'success',
  cancelled: 'cancelled',
  error: 'failed',
};

export function useMcpPanel(options: {
  search: () => string;
  groups: () => McpPanelGroups;
  busy: () => Record<string, boolean> | undefined;
  projectId: () => string | null;
  projectNameOf: () => ((projectId: string | undefined) => string | undefined) | undefined;
  enabledGlobalNames: () => ReadonlySet<string>;
  enabledProjectNames: () => ReadonlySet<string>;
  shadowProjectId: () => string | null;
  authorization: ReturnType<typeof useMcpAuthorization>;
  onEdit: (entry: AppMcpEntry) => void;
  onDelete: (entry: AppMcpEntry) => void;
  onManagePlugin: (pluginId: string) => void;
  onAuthorized: (
    entry: AppMcpEntry,
    result: 'success' | 'cancelled' | 'failed',
    error: string | undefined,
    errorKind: McpAuthErrorKind | undefined,
  ) => void;
}) {
  const { t } = useKimiI18n();
  const { states } = options.authorization;

  const normalizedQuery = computed(() => options.search().trim().toLocaleLowerCase());
  const searching = computed(() => normalizedQuery.value !== '');
  const emptyCustomText = computed(() =>
    options.projectId() === null ? t('plugins.mcp.emptyCustom') : t('plugins.mcp.emptyProject'),
  );
  const isEmpty = computed(() => {
    const groups = options.groups();
    return groups.custom.length === 0 && groups.managed.length === 0 && groups.plugin.length === 0;
  });

  const sections = computed<McpPanelSection[]>(() => {
    const query = normalizedQuery.value;
    const groups = options.groups();
    const filterBy = (entry: AppMcpEntry) =>
      matchesItemQuery(query, [entry.name, displayName(entry), entry.description, entry.summary, entry.plugin?.name]);
    return [
      { key: 'custom', title: t('plugins.mcp.customServers'), rows: groups.custom.filter(filterBy), showEmpty: true },
      { key: 'plugin', title: t('plugins.mcp.fromPlugins'), rows: groups.plugin.filter(filterBy) },
      { key: 'managed', title: t('settings.plugins.managed'), rows: groups.managed.filter(filterBy) },
    ];
  });

  function displayName(entry: AppMcpEntry): string {
    if (entry.source === 'plugin' && entry.plugin !== undefined) {
      const prefix = `plugin-${entry.plugin.id}:`;
      if (entry.name.startsWith(prefix)) return entry.name.slice(prefix.length);
    }
    return entry.name;
  }

  function transportLabel(transport: AppMcpEntryTransport): string {
    return mcpTransportLabel(transport, t);
  }

  function projectLabel(entry: AppMcpEntry): string {
    return itemProjectLabel(entry, options.projectNameOf());
  }

  function overrideHint(entry: AppMcpEntry): string | undefined {
    if (entry.source !== 'custom' || entry.overriddenBy !== undefined) return undefined;
    if (entry.scope === 'global' && options.enabledProjectNames().has(entry.name)) {
      const projectId = options.shadowProjectId();
      const name = (projectId === null ? undefined : options.projectNameOf()?.(projectId)) ?? projectId ?? '';
      return t('plugins.mcp.shadowedByProject', { project: name });
    }
    if (entry.scope === 'project' && options.enabledGlobalNames().has(entry.name)) {
      return t('plugins.mcp.overridesGlobal');
    }
    return undefined;
  }

  function authStateKeyOf(entry: AppMcpEntry): string {
    return entry.source === 'custom' ? customMcpAuthStateKey(entry) : entry.name;
  }

  function authState(entry: AppMcpEntry): McpAuthorizationViewState | undefined {
    if (!entry.enabled || entry.transport === 'stdio' || entry.source === 'managed' || entry.overriddenBy !== undefined) {
      return undefined;
    }
    return states[authStateKeyOf(entry)];
  }

  function authVisible(entry: AppMcpEntry): boolean {
    const state = authState(entry);
    if (!isMcpAuthVisible(state)) return false;
    if (entry.source === 'plugin' && isMcpAuthAuthorized(state) && state.phase === 'idle' && state.error === undefined) {
      return false;
    }
    return true;
  }

  function authTargetOf(entry: AppMcpEntry): McpAuthorizationTarget {
    if (entry.source === 'plugin' && entry.plugin !== undefined) {
      return {
        pluginId: entry.plugin.id,
        serverName: displayName(entry),
        runtimeName: authStateKeyOf(entry),
      };
    }
    const target = mcpTargetOf(entry);
    return {
      source: 'global',
      name: entry.name,
      runtimeName: authStateKeyOf(entry),
      ...(target.scope === 'project' && entry.projectDir !== undefined ? { cwd: entry.projectDir } : {}),
    };
  }

  function canResetAuth(entry: AppMcpEntry): boolean {
    if (entry.source !== 'custom') return false;
    const state = authState(entry);
    return isMcpAuthAuthorized(state) && state?.phase === 'idle';
  }

  function menuItems(entry: AppMcpEntry): McpPanelMenuItem[] {
    const items: McpPanelMenuItem[] = [];
    const custom = entry.source === 'custom' && entry.editable;
    if (custom) {
      items.push({ key: 'edit', label: t('plugins.mcp.edit'), icon: 'pencil' });
    } else if (entry.source === 'plugin' && entry.plugin !== undefined) {
      items.push({ key: 'manage-plugin', label: t('plugins.mcp.managePlugin'), icon: 'plugin' });
    }
    if (canResetAuth(entry)) {
      items.push({ key: 'reset-auth', label: t('plugins.cancelAuthorization'), icon: 'log-out', danger: true });
    }
    if (custom) {
      items.push({ key: 'delete', label: t('plugins.delete'), icon: 'trash', danger: true });
    }
    return items;
  }

  function hasActions(entry: AppMcpEntry): boolean {
    return entry.editable || menuItems(entry).length > 0 || authVisible(entry);
  }

  function onRowSelect(entry: AppMcpEntry): void {
    if (entry.source === 'custom' && entry.editable) options.onEdit(entry);
  }

  const pendingAuthEntry = ref<AppMcpEntry | null>(null);
  const resetTarget = ref<AppMcpEntry>();

  const authFlow = useMcpAuthFlow({
    authorization: options.authorization,
    requireIdle: false,
    onSettled: ({ outcome, error, errorKind }) => {
      const entry = pendingAuthEntry.value;
      if (entry === null) return;
      pendingAuthEntry.value = null;
      options.onAuthorized(entry, OUTCOME_RESULT[outcome], error, errorKind);
    },
  });

  async function startAuthorize(entry: AppMcpEntry): Promise<void> {
    const before = authState(entry);
    if (before?.phase === 'waiting' || before?.phase === 'starting') {
      if (before.openBlocked && before.authorizationUrl !== undefined) {
        window.open(before.authorizationUrl, '_blank', 'noopener,noreferrer');
      }
      return;
    }
    pendingAuthEntry.value = entry;
    await authFlow.start(authTargetOf(entry));
  }

  async function confirmReset(): Promise<void> {
    const entry = resetTarget.value;
    if (entry === undefined) return;
    resetTarget.value = undefined;
    await authFlow.resetWithToast(authTargetOf(entry));
  }

  const {
    target: deleteTarget,
    busy: deleteBusy,
    open: openDelete,
    close: closeDelete,
  } = useDeleteConfirm<AppMcpEntry>((entry) => options.busy()?.[mcpEntryKey(entry)] === true);

  function canCancelAuth(entry: AppMcpEntry): boolean {
    return isMcpAuthCancellable(authState(entry));
  }

  function waitingAuthorizationUrl(entry: AppMcpEntry): string | undefined {
    const state = authState(entry);
    return state?.phase === 'waiting' ? state.authorizationUrl : undefined;
  }

  function openAuthorizationLink(entry: AppMcpEntry): void {
    const url = waitingAuthorizationUrl(entry);
    if (url !== undefined) window.open(url, '_blank', 'noopener,noreferrer');
  }

  function cancelAuth(entry: AppMcpEntry): void {
    void authFlow.cancel(authStateKeyOf(entry));
  }

  function onMenuSelect(entry: AppMcpEntry, key: string): void {
    if (key === 'edit') options.onEdit(entry);
    if (key === 'delete') openDelete(entry);
    if (key === 'reset-auth') resetTarget.value = entry;
    if (key === 'manage-plugin' && entry.plugin !== undefined) options.onManagePlugin(entry.plugin.id);
  }

  return {
    sections,
    emptyCustomText,
    isEmpty,
    searching,
    displayName,
    transportLabel,
    projectLabel,
    overrideHint,
    authState,
    authVisible,
    isMcpAuthAuthorized,
    canCancelAuth,
    waitingAuthorizationUrl,
    openAuthorizationLink,
    cancelAuth,
    menuItems,
    hasActions,
    onRowSelect,
    onMenuSelect,
    startAuthorize,
    deleteTarget,
    deleteBusy,
    closeDelete,
    resetTarget,
    confirmReset,
  };
}

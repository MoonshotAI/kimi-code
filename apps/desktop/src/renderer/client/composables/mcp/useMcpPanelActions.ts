import { ref, type Ref } from 'vue';
import { useKimiI18n } from '../../../i18n';
import type { AppMcpEntry } from '../../../core/api';
import { mcpEntryKey, type useMcpEntries } from './useMcpEntries';
import type { McpAuthErrorKind } from './mcpAuthPresentation';
import { notifyMcpAuthOutcome } from './useMcpAuthFlow';
import { trackExtensionManageItemAction, trackExtensionManageOAuthFinished } from '../plugins/pluginsTelemetry';
import { showRetryToast, showSuccessToast } from '../plugins/retryToast';

export function useMcpPanelActions(options: {
  mcp: ReturnType<typeof useMcpEntries>;
  mcpProjectId: Ref<string | null>;
  currentProjectId: Ref<string | null>;
}) {
  const { mcp, mcpProjectId, currentProjectId } = options;
  const { t } = useKimiI18n();

  const dialogOpen = ref(false);
  const editingEntry = ref<AppMcpEntry | null>(null);

  function openCreate(): void {
    editingEntry.value = null;
    dialogOpen.value = true;
  }

  function openEdit(entry: AppMcpEntry): void {
    editingEntry.value = entry;
    dialogOpen.value = true;
  }

  function closeDialog(): void {
    dialogOpen.value = false;
  }

  async function onToggle(entry: AppMcpEntry, enabled: boolean): Promise<void> {
    const ok = await mcp.setEnabled(entry, enabled);
    trackExtensionManageItemAction({
      objectType: 'mcp',
      targetId: entry.name,
      origin: entry.source === 'plugin' ? 'plugin' : 'custom',
      action: enabled ? 'enable' : 'disable',
      outcome: ok ? 'ok' : 'error',
    });
    if (ok) return;
    showRetryToast(
      t(enabled ? 'plugins.enableFailed' : 'plugins.disableFailed'),
      t('plugins.retry'),
      () => onToggle(entry, enabled),
    );
  }

  async function onDelete(entry: AppMcpEntry): Promise<void> {
    const ok = await mcp.remove(entry);
    trackExtensionManageItemAction({ objectType: 'mcp', targetId: entry.name, origin: 'custom', outcome: ok ? 'ok' : 'error' });
    if (ok) {
      if (editingEntry.value !== null && mcpEntryKey(editingEntry.value) === mcpEntryKey(entry)) {
        dialogOpen.value = false;
        editingEntry.value = null;
      }
      showSuccessToast(t('plugins.deleteMcpSucceeded', { name: entry.name }));
      return;
    }
    showRetryToast(t('plugins.deleteFailedBusy'), t('plugins.retry'), () => onDelete(entry));
  }

  function onAuthorized(
    entry: AppMcpEntry,
    result: 'success' | 'cancelled' | 'failed',
    error?: string,
    errorKind?: McpAuthErrorKind,
  ): void {
    const prefix = entry.plugin === undefined ? undefined : `plugin-${entry.plugin.id}:`;
    const name = prefix !== undefined && entry.name.startsWith(prefix) ? entry.name.slice(prefix.length) : entry.name;
    const outcome = result === 'success' ? 'ok' : result === 'cancelled' ? 'cancelled' : 'error';
    trackExtensionManageOAuthFinished({
      objectType: 'mcp',
      entry: 'status_badge',
      targetId: entry.source === 'plugin' ? (entry.plugin?.id ?? name) : name,
      origin: entry.source === 'plugin' ? 'marketplace' : 'custom',
      outcome,
    });
    notifyMcpAuthOutcome(t, outcome, name, error, errorKind);
  }

  async function onSaved(mode: 'create' | 'update'): Promise<void> {
    dialogOpen.value = false;
    if (mode === 'create' && mcpProjectId.value !== null) mcpProjectId.value = null;
    await mcp.refresh(mcpProjectId.value, currentProjectId.value);
    showSuccessToast(t('plugins.mcp.saved'));
  }

  return {
    dialogOpen,
    editingEntry,
    openCreate,
    openEdit,
    closeDialog,
    onToggle,
    onDelete,
    onAuthorized,
    onSaved,
  };
}

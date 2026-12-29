import { computed, type ComputedRef, type Ref } from 'vue';
import { useKimiI18n } from '../../../i18n';
import type { AppSkillEntry } from '../../../core/api';
import type { useSkills } from './useSkills';
import { skillEntryKey } from '../plugins/itemUtils';
import { trackExtensionManageItemAction } from '../plugins/pluginsTelemetry';
import { showRetryToast, showSuccessToast } from '../plugins/retryToast';
import { useDeleteConfirm } from '../plugins/useDeleteConfirm';

export function useSkillActions(options: {
  skills: ReturnType<typeof useSkills>;
  selectedSkillKey: Ref<string | null>;
  projectNameById: ComputedRef<ReadonlyMap<string, string>>;
}) {
  const { skills, selectedSkillKey, projectNameById } = options;
  const { t } = useKimiI18n();

  const {
    target: deleteTarget,
    busy: deleteBusy,
    open: openDelete,
    close: closeDelete,
  } = useDeleteConfirm<AppSkillEntry>(
    (entry) => entry.path !== undefined && skills.busy[entry.path] === true,
    (deleted) => {
      if (selectedSkillKey.value === skillEntryKey(deleted)) selectedSkillKey.value = null;
    },
  );

  const deleteMessage = computed(() => {
    const entry = deleteTarget.value;
    if (entry === undefined) return '';
    if (entry.scope === 'project') {
      const project = projectNameById.value.get(entry.projectId ?? '')
        ?? entry.projectDir
        ?? t('plugins.skills.deleteScopeProjectUnknown');
      return t('plugins.skills.deleteConfirmMessageProject', { project, name: entry.name });
    }
    return t('plugins.skills.deleteConfirmMessageGlobal', { name: entry.name });
  });

  async function onToggle(entry: AppSkillEntry, enabled: boolean): Promise<void> {
    const ok = await skills.setEnabled(entry, enabled);
    trackExtensionManageItemAction({
      objectType: 'skill',
      targetId: entry.name,
      origin: entry.source,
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

  async function onDelete(entry: AppSkillEntry): Promise<void> {
    const ok = await skills.remove(entry);
    trackExtensionManageItemAction({ objectType: 'skill', targetId: entry.name, origin: 'custom', outcome: ok ? 'ok' : 'error' });
    if (ok) {
      if (deleteTarget.value !== undefined && skillEntryKey(deleteTarget.value) === skillEntryKey(entry)) {
        closeDelete();
      }
      if (selectedSkillKey.value === skillEntryKey(entry)) selectedSkillKey.value = null;
      showSuccessToast(t('plugins.deleteSkillSucceeded', { name: entry.name }));
      return;
    }
    closeDelete();
    showRetryToast(t('plugins.deleteFailedBusy'), t('plugins.retry'), () => onDelete(entry));
  }

  return {
    deleteTarget,
    deleteBusy,
    deleteMessage,
    openDelete,
    closeDelete,
    onToggle,
    onDelete,
  };
}

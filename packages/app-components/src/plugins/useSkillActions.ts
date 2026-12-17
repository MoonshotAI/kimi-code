import { computed, type ComputedRef, type Ref } from 'vue';
import { useI18n } from 'vue-i18n';
import type { AppSkillEntry } from '@moonshot-ai/app-core/api';
import type { useSkills } from '@moonshot-ai/app-client/composables';
import { workspacesStore } from '@moonshot-ai/app-client/stores';
import { shortenHomePath } from '../worktree/sessionDirectoryDisplay';
import { skillEntryKey } from './itemUtils';
import { trackPluginManageItemAction } from './pluginsTelemetry';
import { showRetryToast, showSuccessToast } from './retryToast';
import { useDeleteConfirm } from './useDeleteConfirm';

export function useSkillActions(options: {
  skills: ReturnType<typeof useSkills>;
  selectedSkillKey: Ref<string | null>;
  projectNameById: ComputedRef<ReadonlyMap<string, string>>;
}) {
  const { skills, selectedSkillKey, projectNameById } = options;
  const { t } = useI18n();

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
    const projectName = entry.scope === 'project' ? projectNameById.value.get(entry.projectId ?? '') : undefined;
    const scope = entry.scope === 'project'
      ? projectName !== undefined
        ? t('plugins.skills.deleteScopeProject', { name: projectName })
        : t('plugins.skills.deleteScopeProjectUnknown')
      : t('plugins.skills.deleteScopeGlobal');
    const dir = entry.path?.replace(/[\\/]?SKILL\.md$/i, '') ?? '';
    return t('plugins.skills.deleteConfirmMessage', {
      scope,
      name: entry.name,
      dir: shortenHomePath(dir, workspacesStore().fsHome),
    });
  });

  async function onToggle(entry: AppSkillEntry, enabled: boolean): Promise<void> {
    const ok = await skills.setEnabled(entry, enabled);
    if (ok) return;
    showRetryToast(
      t(enabled ? 'plugins.enableFailed' : 'plugins.disableFailed'),
      t('plugins.retry'),
      () => onToggle(entry, enabled),
    );
  }

  async function onDelete(entry: AppSkillEntry): Promise<void> {
    const ok = await skills.remove(entry);
    trackPluginManageItemAction({ objectType: 'skill', targetId: entry.name, origin: 'custom', outcome: ok ? 'ok' : 'error' });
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

import { onScopeDispose, ref, watch, type Ref } from 'vue';

import {
  followUiPreferences,
  hasDesktopBridge,
  isDesktop,
  loadCliSessionImportNoticeDismissed,
  saveCliSessionImportNoticeDismissed,
  UI_PREFERENCE_KEYS,
} from '@moonshot-ai/app-core/lib';
import { useKimiI18n } from '@moonshot-ai/app-i18n';

import { getClientApi } from '../client/api';
import { uiPreferencesStore } from '../stores/uiPreferences';
import { useConfirmDialog } from './useConfirmDialog';

export type CliSessionImportNoticeEvent = 'shown' | 'acknowledge' | 'dismiss';

export interface CliSessionImportNoticeOptions {
  enabled: Ref<boolean>;
  onEvent?: (event: CliSessionImportNoticeEvent) => void;
}

export function useCliSessionImportNotice(options: CliSessionImportNoticeOptions): void {
  if (!isDesktop && !hasDesktopBridge()) return;

  const { t } = useKimiI18n();
  const confirmDialog = useConfirmDialog();
  const preferences = uiPreferencesStore();
  const dismissed = ref(loadCliSessionImportNoticeDismissed());
  const pending = ref(false);
  const showing = ref(false);
  let attempted = false;

  const stopFollowing = followUiPreferences([UI_PREFERENCE_KEYS.cliSessionImportNoticeDismissed], () => {
    dismissed.value = loadCliSessionImportNoticeDismissed();
  });

  const stop = watch(
    [options.enabled, dismissed, confirmDialog.isConfirmOpen, pending, () => preferences.synced],
    ([enabled, isDismissed, confirmOpen, isPending, synced]) => {
      if (!enabled || !synced || isDismissed || showing.value) return;
      if (!attempted) {
        attempted = true;
        void getClientApi()
          .getSessionImportHint('desktop')
          .then((hint) => {
            if (hint.clientKinds.includes('cli')) pending.value = true;
          })
          .catch(() => {});
        return;
      }
      if (!isPending || confirmOpen) return;
      showing.value = true;
      void (async () => {
        options.onEvent?.('shown');
        const result = await confirmDialog.confirmWithReason({
          title: t('cliSessionImport.noticeTitle'),
          message: t('cliSessionImport.noticeMessage'),
          confirmLabel: t('cliSessionImport.noticeConfirm'),
          variant: 'primary',
          hideCancel: true,
        });
        showing.value = false;
        pending.value = false;
        if (result.reason === 'superseded') return;
        saveCliSessionImportNoticeDismissed(true);
        dismissed.value = true;
        options.onEvent?.(result.reason === 'confirm' ? 'acknowledge' : 'dismiss');
      })();
    },
    { immediate: true },
  );

  onScopeDispose(() => {
    stop();
    stopFollowing();
  });
}

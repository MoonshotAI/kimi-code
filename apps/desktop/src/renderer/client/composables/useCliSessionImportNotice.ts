import { onScopeDispose, ref, watch } from 'vue';

import {
  followUiPreferences,
  hasDesktopBridge,
  isDesktop,
  loadCliSessionImportNoticeDismissed,
  saveCliSessionImportNoticeDismissed,
  UI_PREFERENCE_KEYS,
} from '@moonshot-ai/app-core/lib';
import { useKimiI18n } from '@moonshot-ai/app-i18n';

import { cliSessionImportStore } from '../stores/cliSessionImport';
import { uiPreferencesStore } from '../stores/uiPreferences';
import { useConfirmDialog } from './useConfirmDialog';

export type CliSessionImportNoticeEvent = 'shown' | 'acknowledge' | 'dismiss';

export interface CliSessionImportNoticeOptions {
  onEvent?: (event: CliSessionImportNoticeEvent) => void;
}

export interface CliSessionImportNotice {
  evaluate(): Promise<boolean>;
  show(): void;
}

export function useCliSessionImportNotice(options: CliSessionImportNoticeOptions = {}): CliSessionImportNotice {
  if (!isDesktop && !hasDesktopBridge()) return { evaluate: async () => false, show: () => {} };

  const { t } = useKimiI18n();
  const confirmDialog = useConfirmDialog();
  const preferences = uiPreferencesStore();
  const dismissed = ref(loadCliSessionImportNoticeDismissed());
  let showing = false;
  const stopWatchers: Array<() => void> = [];

  stopWatchers.push(followUiPreferences([UI_PREFERENCE_KEYS.cliSessionImportNoticeDismissed], () => {
    dismissed.value = loadCliSessionImportNoticeDismissed();
  }));

  function whenSynced(): Promise<void> {
    if (preferences.synced) return Promise.resolve();
    return new Promise((resolve) => {
      const stop = watch(() => preferences.synced, (synced) => {
        if (!synced) return;
        stop();
        resolve();
      });
      stopWatchers.push(stop);
    });
  }

  async function evaluate(): Promise<boolean> {
    await whenSynced();
    if (dismissed.value) return false;
    return cliSessionImportStore().hasCandidates().catch(() => false);
  }

  async function present(): Promise<void> {
    options.onEvent?.('shown');
    const result = await confirmDialog.confirmWithReason({
      title: t('cliSessionImport.noticeTitle'),
      message: t('cliSessionImport.noticeMessage'),
      confirmLabel: t('cliSessionImport.noticeConfirm'),
      variant: 'primary',
      hideCancel: true,
    });
    showing = false;
    if (result.reason === 'superseded') return;
    saveCliSessionImportNoticeDismissed(true);
    dismissed.value = true;
    options.onEvent?.(result.reason === 'confirm' ? 'acknowledge' : 'dismiss');
  }

  function show(): void {
    if (showing || dismissed.value) return;
    showing = true;
    if (!confirmDialog.isConfirmOpen.value) {
      void present();
      return;
    }
    const stop = watch(confirmDialog.isConfirmOpen, (open) => {
      if (open) return;
      stop();
      void present();
    });
    stopWatchers.push(stop);
  }

  onScopeDispose(() => {
    for (const stop of stopWatchers) stop();
  });

  return { evaluate, show };
}

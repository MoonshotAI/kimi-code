import { useI18n } from 'vue-i18n';
import { useConfirmDialog } from '@moonshot-ai/app-client/composables';

export function useDiscardQuestion(changed: () => boolean, close: () => void): () => Promise<void> {
  const { t } = useI18n();
  const { confirm } = useConfirmDialog();
  let asking = false;

  return async () => {
    if (asking) return;
    if (changed()) {
      asking = true;
      const discard = await confirm({
        title: t('projectDetails.discard.title'),
        message: t('projectDetails.discard.message'),
        confirmLabel: t('projectDetails.discard.confirm'),
        cancelLabel: t('projectDetails.discard.keep'),
        variant: 'danger',
        initialFocus: 'cancel',
      }).finally(() => {
        asking = false;
      });
      if (!discard) return;
    }
    close();
  };
}

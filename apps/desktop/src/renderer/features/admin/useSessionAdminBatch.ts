import { ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { useKimiWebClient } from '../../client/client';
import { planAdminBatchToast, type SessionAdminBatchDirection } from '../../client/client';
import { useSessionToasts, useSessionAdmin } from '../../client/composables';

export function useSessionAdminBatch() {
  const client = useKimiWebClient();
  const { showActionToast } = useSessionToasts();
  const { archiveSessions, restoreSessions } = useSessionAdmin();
  const { t } = useI18n();

  const sessionAdminBatchRunning = ref<SessionAdminBatchDirection | null>(null);

  async function runSessionAdminBatch(direction: SessionAdminBatchDirection, ids: string[]): Promise<void> {
    if (ids.length === 0 || sessionAdminBatchRunning.value !== null) return;
    sessionAdminBatchRunning.value = direction;
    try {
      const outcome =
        direction === 'archive' ? await archiveSessions(ids) : await restoreSessions(ids);
      const plan = planAdminBatchToast(direction, outcome);
      if (plan === null) {
        client.notify({
          severity: 'error',
          title: t(
            direction === 'archive' ? 'admin.batchDoneFailedNotice' : 'admin.batchReopenFailedNotice',
            { n: outcome.failed },
          ),
        });
        return;
      }
      showActionToast({ kind: 'adminBatch', plan });
    } finally {
      sessionAdminBatchRunning.value = null;
    }
  }

  return { sessionAdminBatchRunning, runSessionAdminBatch };
}

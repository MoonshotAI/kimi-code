import type { ReadRequestOptions } from '../../core/api';
import { getClientApi } from '../client/api';
import { t } from '../client/deps';
import { formatMissingDirsWarning } from '../lib/missingDirsWarning';
import { connectionStore } from '../stores/connection';
import { sessionsStore } from '../stores/sessions';
import { warningsStore, type OperationFailureOptions } from '../stores/warnings';

export function useWarningActions() {
  function pushOperationFailure(
    operation: string,
    err: unknown,
    opts?: OperationFailureOptions,
  ): void {
    warningsStore().pushOperationFailure(operation, err, opts, {
      activeSessionId: sessionsStore().activeSessionId,
      connection: connectionStore().connection,
    });
  }

  function refreshSessionWarnings(sessionId: string, options?: ReadRequestOptions): void {
    if (options?.signal?.aborted) return;
    const api = getClientApi();
    const store = warningsStore();
    const finishRead = store.beginSessionWarningRead(sessionId);
    void (options === undefined
      ? api.getSessionWarnings(sessionId)
      : api.getSessionWarnings(sessionId, options))
      .then((list) => {
        if (!finishRead() || options?.signal?.aborted || !sessionsStore().sessions.some((s) => s.id === sessionId)) return;
        let hasMissingDirs = false;
        for (const warning of list) {
          if (warning.code === 'additional-dirs-missing') {
            hasMissingDirs = true;
            const formatted = formatMissingDirsWarning(t, warning);
            if (formatted) {
              store.updateMissingDirsWarning(sessionId, formatted);
              continue;
            }
          }
          const key = `${warning.code} ${warning.message}`;
          if (store.hasSessionWarningShown(sessionId, key)) continue;
          store.markSessionWarningShown(sessionId, key);
          store.pushWarning({ severity: warning.severity, title: `${t('warnings.noteLabel')}: ${warning.message}` });
        }
        if (!hasMissingDirs) store.updateMissingDirsWarning(sessionId);
      })
      .catch(finishRead);
  }

  return {
    pushOperationFailure,
    refreshSessionWarnings,
  };
}

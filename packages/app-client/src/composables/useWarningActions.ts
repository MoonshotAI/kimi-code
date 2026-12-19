import type { ReadRequestOptions } from '@moonshot-ai/app-core/api';
import { getClientApi } from '../client/api';
import { t } from '../client/deps';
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
    void (options === undefined
      ? api.getSessionWarnings(sessionId)
      : api.getSessionWarnings(sessionId, options))
      .then((list) => {
        if (options?.signal?.aborted || !sessionsStore().sessions.some((s) => s.id === sessionId)) return;
        const store = warningsStore();
        const label = t('warnings.noteLabel');
        for (const warning of list) {
          const key = `${warning.code} ${warning.message}`;
          if (store.hasSessionWarningShown(sessionId, key)) continue;
          store.markSessionWarningShown(sessionId, key);
          store.pushWarning({ severity: warning.severity, title: `${label}: ${warning.message}` });
        }
      })
      .catch(() => {
      });
  }

  return {
    pushOperationFailure,
    refreshSessionWarnings,
  };
}

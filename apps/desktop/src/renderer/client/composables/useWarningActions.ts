import type { ReadRequestOptions } from '../../core/api';
import { getClientApi } from '../client/api';
import { t } from '../client/deps';
import { formatMissingDirsWarning } from '../lib/missingDirsWarning';
import { connectionStore } from '../stores/connection';
import { sessionListStore } from '../stores/sessionList';
import { sessionsStore } from '../stores/sessions';
import { warningsStore, type OperationFailureOptions } from '../stores/warnings';

export function resolveWarningSessionTitle(sessionId: string | undefined): string | undefined {
  if (!sessionId) return undefined;
  const raw =
    sessionsStore().sessions.find((s) => s.id === sessionId)?.title ??
    sessionListStore().doneSessions.find((s) => s.id === sessionId)?.title;
  const trimmed = raw?.trim();
  return trimmed || undefined;
}

export function captureWarningSession(
  targetSessionId?: string,
): Pick<OperationFailureOptions, 'sessionId' | 'sessionTitle'> {
  const sessionId = targetSessionId ?? sessionsStore().activeSessionId;
  const sessionTitle = resolveWarningSessionTitle(sessionId);
  return {
    sessionId,
    ...(sessionTitle !== undefined ? { sessionTitle } : {}),
  };
}

export function capturedWarningSessionOptions(
  snapshot: Pick<OperationFailureOptions, 'sessionId' | 'sessionTitle'>,
  overrideSessionId?: string | null,
): Pick<OperationFailureOptions, 'sessionId' | 'sessionTitle'> | undefined {
  if (overrideSessionId) return { sessionId: overrideSessionId };
  if (snapshot.sessionId !== undefined) return snapshot;
  if (sessionsStore().activeSessionId !== undefined) return { sessionId: undefined };
  return undefined;
}

export function useWarningActions() {
  function pushOperationFailure(
    operation: string,
    err: unknown,
    opts?: OperationFailureOptions,
  ): void {
    warningsStore().pushOperationFailure(operation, err, opts, {
      activeSessionId: sessionsStore().activeSessionId,
      resolveSessionTitle: resolveWarningSessionTitle,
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

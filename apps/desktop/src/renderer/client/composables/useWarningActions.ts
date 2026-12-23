import type { ReadRequestOptions } from '../../core/api';
import { getClientApi } from '../client/api';
import { t } from '../client/deps';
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

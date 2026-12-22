import type { AppSession } from '@moonshot-ai/app-core/api';
import { approvalsStore } from '../stores/approvals';
import { connectionStore, type SessionWorkBaselineRun } from '../stores/connection';
import { sessionListStore } from '../stores/sessionList';
import { sessionsStore } from '../stores/sessions';

function applySessionWorkBaseline(
  sessions: AppSession[],
  run: SessionWorkBaselineRun,
): void {
  const baselineById = new Map(sessions.map((session) => [session.id, session] as const));
  let sessionsChanged = false;
  const authoritativePendingBySession = new Map<
    string,
    'none' | 'approval' | 'question'
  >();
  const nextSessions = sessionsStore().sessions.map((session) => {
    const baseline = baselineById.get(session.id);
    if (baseline === undefined) return session;
    const workChanged = run.workEventSessions.has(session.id);
    const pendingSource = run.pendingEventSourceBySession.get(session.id);
    const busy = workChanged ? session.busy || session.mainTurnActive === true : baseline.busy;
    const mainTurnActive =
      workChanged
        ? session.mainTurnActive
        : baseline.mainTurnActive ?? (busy ? session.mainTurnActive : false);
    const pendingInteraction =
      pendingSource === 'work'
        ? session.pendingInteraction
        : pendingSource === 'interaction'
          ? (approvalsStore().approvalsBySession[session.id]?.length ?? 0) > 0
            ? 'approval'
            : (approvalsStore().questionsBySession[session.id]?.length ?? 0) > 0
              ? 'question'
              : 'none'
          : baseline.pendingInteraction ?? (busy ? session.pendingInteraction : 'none');
    if (
      (pendingSource === 'work' ||
        (pendingSource === undefined &&
          (baseline.pendingInteraction !== undefined || !baseline.busy))) &&
      pendingInteraction !== undefined
    ) {
      authoritativePendingBySession.set(session.id, pendingInteraction);
    }
    const lastTurnReason = workChanged ? session.lastTurnReason : baseline.lastTurnReason;
    const title = run.titleEventSessions.has(session.id) ? session.title : baseline.title;
    const cwd = workChanged ? session.cwd : baseline.cwd;
    const worktree =
      workChanged || JSON.stringify(session.worktree) === JSON.stringify(baseline.worktree)
        ? session.worktree
        : baseline.worktree;
    if (
      session.busy === busy &&
      session.mainTurnActive === mainTurnActive &&
      session.pendingInteraction === pendingInteraction &&
      session.lastTurnReason === lastTurnReason &&
      session.title === title &&
      session.cwd === cwd &&
      session.worktree === worktree
    ) {
      return session;
    }
    sessionsChanged = true;
    return {
      ...session,
      busy,
      mainTurnActive,
      pendingInteraction,
      lastTurnReason,
      title,
      cwd,
      worktree,
    };
  });
  if (sessionsChanged) sessionsStore().setSessions(nextSessions);
  for (const [sessionId, pendingInteraction] of authoritativePendingBySession) {
    if (pendingInteraction === 'none') {
      approvalsStore().clearSessionApprovals(sessionId);
      approvalsStore().clearSessionQuestions(sessionId);
    } else if (pendingInteraction === 'question') {
      approvalsStore().clearSessionApprovals(sessionId);
    }
  }
}

async function reconcileSessionWorkAfterReconnect(): Promise<void> {
  const run: SessionWorkBaselineRun = {
    workEventSessions: new Set(),
    titleEventSessions: new Set(),
    pendingEventSourceBySession: new Map(),
  };
  connectionStore().beginSessionWorkBaseline(run);

  try {
    const result = await sessionListStore().listAllSessionsGlobal();
    if (!connectionStore().isSessionWorkBaselineCurrent(run) || !connectionStore().connected)
      return;
    applySessionWorkBaseline(result.sessions, run);
    connectionStore().clearSessionWorkBaseline();
    connectionStore().resetSessionWorkBaselineBackoff();
  } catch (error) {
    if (!connectionStore().isSessionWorkBaselineCurrent(run) || !connectionStore().connected)
      return;
    connectionStore().clearSessionWorkBaseline();
    connectionStore().scheduleSessionWorkBaselineRetry(error, retrySessionWorkBaseline);
  }
}

function retrySessionWorkBaseline(): void {
  void reconcileSessionWorkAfterReconnect();
}

export function useSessionWorkReconcile() {
  return { reconcileSessionWorkAfterReconnect };
}

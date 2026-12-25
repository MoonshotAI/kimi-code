import type { AppApprovalRequest, AppQuestionRequest } from '../../core/api';
import type { ConversationContinuation } from '../../core/conversation';
import { sessionReadScope } from '../client/observationScope';
import { approvalsStore } from '../stores/approvals';
import { filesStore } from '../stores/files';
import { goalStore } from '../stores/goal';
import { modelsStore } from '../stores/models';
import { notificationsStore } from '../stores/notifications';
import { promptStore } from '../stores/prompt';
import { sessionListStore } from '../stores/sessionList';
import { sessionRatingStore } from '../stores/sessionRating';
import { sessionsStore } from '../stores/sessions';
import { sessionViewsStore } from '../stores/sessionViews';
import { refreshChangesForSession } from './useChanges';
import { useMainConversation } from './useMainConversation';
import { projectRequestThread } from './projectRequests';
import { shouldNotifyCompletion } from './useNotification';
import { projectNotificationSettings } from './useProjectNotifications';
import { useSessionInfo } from './useSessionInfo';
import { useSessionSelection } from './useSessionSelection';
import { useWarningActions } from './useWarningActions';
import { useWorkspaceFiles } from './useWorkspaceFiles';

const notifiedInteractionIdsBySession = new Map<string, Set<string>>();

function markInteractionNotified(sessionId: string, interactionId: string): boolean {
  let notified = notifiedInteractionIdsBySession.get(sessionId);
  if (notified === undefined) {
    notified = new Set();
    notifiedInteractionIdsBySession.set(sessionId, notified);
  }
  if (notified.has(interactionId)) return false;
  notified.add(interactionId);
  return true;
}

function clearInteractionNotified(sessionId: string, interactionId: string): void {
  notifiedInteractionIdsBySession.get(sessionId)?.delete(interactionId);
}

function forgetInteractionNotifications(sessionId: string): void {
  notifiedInteractionIdsBySession.delete(sessionId);
}

function isUserWatching(sid: string): boolean {
  return (
    sid === sessionsStore().activeSessionId &&
    typeof document !== 'undefined' &&
    document.visibilityState === 'visible' &&
    document.hasFocus()
  );
}

function isWindowHidden(): boolean {
  return typeof document !== 'undefined' && document.visibilityState !== 'visible';
}

function openNotifiedSession(sid: string): void {
  const { selectSession } = useSessionSelection();
  void selectSession(sid, { source: 'notification' });
}

function mayNotifySession(sid: string, request: { agentId?: string; threadId?: string } = {}): boolean {
  const asker = request.threadId ?? request.agentId;
  const settings = projectNotificationSettings(sid);
  if (settings === undefined) return true;
  const fromThread = asker !== undefined && projectRequestThread(sid, asker) !== undefined;
  return settings.enabled && settings.coordinator && !fromThread;
}

export function useInteractionNotifications() {
  const { isMainCompactingOrStarting } = useMainConversation();
  const { refresh: refreshSessionInfo } = useSessionInfo();
  const { refreshSessionWarnings } = useWarningActions();
  const { loadGitStatus } = useWorkspaceFiles();

  function onMainTurnEnd(
    sid: string,
    status: 'idle' | 'aborted',
    opts: {
      firstTurn: boolean;
      promptId?: string;
      ratingTurnId?: string;
      continuation?: ConversationContinuation;
    },
  ): void {
    const goalActive = goalStore().goalBySession[sid]?.status === 'active';
    const compactionPending = promptStore().pendingCompactionBySession[sid] !== undefined || isMainCompactingOrStarting(sid);

    if (opts.firstTurn) {
      sessionListStore().maybeGenerateSessionTitle(sid);
    }
    if (opts.ratingTurnId !== undefined) {
      sessionRatingStore().noteMainTurnEnded(sid, opts.ratingTurnId, () => isUserWatching(sid));
    }

    const readOptions = sid === sessionsStore().activeSessionId
      ? sessionReadScope.options(sid)
      : sessionReadScope.offscreenOptions(sid);
    void loadGitStatus(sid, readOptions);
    refreshChangesForSession(sid);
    void refreshSessionInfo(sid, readOptions);
    refreshSessionWarnings(sid, readOptions);
    void modelsStore().loadSkillsForSession(sid, readOptions);
    if (sid === sessionsStore().activeSessionId) {
      const diffRoot = filesStore().selectedDiffRoot;
      if (diffRoot !== undefined) void loadGitStatus(sid, { ...readOptions, root: diffRoot });
      if (status === 'idle' && !goalActive && !compactionPending && isWindowHidden()) {
        sessionViewsStore().markUnread(sid);
      }
    } else if (status === 'idle' && !goalActive && !compactionPending) {
      sessionViewsStore().markUnread(sid);
    }

    const hasPendingApproval = (approvalsStore().approvalsBySession[sid] ?? []).length > 0;
    const hasPendingQuestion = (approvalsStore().questionsBySession[sid] ?? []).length > 0;
    if (mayNotifySession(sid) && !goalActive && !compactionPending && shouldNotifyCompletion(status, hasPendingApproval, hasPendingQuestion, opts.continuation)) {
      notificationsStore().maybeNotifyCompletion(sid, {
        isUserWatching: isUserWatching(sid),
        sessionTitle: sessionsStore().sessions.find((s) => s.id === sid)?.title ?? '',
        promptId: opts.promptId,
        onClick: () => {
          openNotifiedSession(sid);
        },
      });
    }
  }

  function onQuestionRequested(sid: string, question: AppQuestionRequest): void {
    if (!mayNotifySession(sid, question)) return;
    const first = question.questions[0];
    const header = first?.header?.trim() ?? '';
    const questionText = first?.question?.trim() ?? '';
    const preview =
      header && questionText ? `${header}: ${questionText}` : questionText || header;

    notificationsStore().maybeNotifyQuestion({
      isUserWatching: isUserWatching(sid),
      sessionTitle: sessionsStore().sessions.find((s) => s.id === sid)?.title ?? '',
      questionPreview: preview,
      questionId: question.questionId,
      onClick: () => {
        openNotifiedSession(sid);
      },
    });
  }

  function onApprovalRequested(sid: string, approval: AppApprovalRequest): void {
    if (!mayNotifySession(sid, approval)) return;
    notificationsStore().maybeNotifyApproval({
      isUserWatching: isUserWatching(sid),
      sessionTitle: sessionsStore().sessions.find((s) => s.id === sid)?.title ?? '',
      toolName: approval.toolName,
      approvalId: approval.approvalId,
      onClick: () => {
        openNotifiedSession(sid);
      },
    });
  }

  return {
    isUserWatching,
    markInteractionNotified,
    clearInteractionNotified,
    forgetInteractionNotifications,
    onMainTurnEnd,
    onQuestionRequested,
    onApprovalRequested,
  };
}

import type { AppApprovalRequest, AppQuestionRequest } from '../../core/api';
import type { ConversationContinuation } from '../../core/conversation';
import {
  isVisibleToClient,
  notificationKindForStatus,
  turnEndAttention,
  type SessionAttentionNotificationKind,
  type SessionDisplayStatus,
} from '../../core/lib';
import { sessionReadScope } from '../client/observationScope';
import { filesStore } from '../stores/files';
import { goalStore } from '../stores/goal';
import { modelsStore } from '../stores/models';
import { notificationsStore } from '../stores/notifications';
import { promptStore } from '../stores/prompt';
import { sessionListStore } from '../stores/sessionList';
import { sessionRatingStore } from '../stores/sessionRating';
import { sessionsStore } from '../stores/sessions';
import { sessionViewsStore } from '../stores/sessionViews';
import { useHostProfile } from '../../core/composables';
import { refreshChangesForSession } from './useChanges';
import { useMainConversation } from './useMainConversation';
import { useSessionInfo } from './useSessionInfo';
import { useSessionSelection } from './useSessionSelection';
import { useSessionViews } from './useSessionViews';
import { isUserWatching } from './useUserWatching';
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

function openNotifiedSession(sid: string): void {
  const { selectSession } = useSessionSelection();
  void selectSession(sid, { source: 'notification' });
}

export function useInteractionNotifications() {
  const { isMainCompactingOrStarting } = useMainConversation();
  const { sessionStatusFor } = useSessionViews();
  const { refresh: refreshSessionInfo } = useSessionInfo();
  const { refreshSessionWarnings } = useWarningActions();
  const { loadGitStatus } = useWorkspaceFiles();

  function isVisibleForNotifications(sid: string): boolean {
    const session = sessionsStore().sessions.find((s) => s.id === sid);
    if (!session) return false;
    return isVisibleToClient(session.visibility, useHostProfile().visibilityKind.value);
  }

  function shouldNotifyInteraction(sid: string, kind: SessionAttentionNotificationKind): boolean {
    if (!isVisibleForNotifications(sid)) return false;
    return notificationKindForStatus(sessionStatusFor(sid).status) === kind;
  }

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
    const visibleToHost = isVisibleForNotifications(sid);
    const goalActive = goalStore().goalBySession[sid]?.status === 'active';
    const compactionPending = promptStore().pendingCompactionBySession[sid] !== undefined || isMainCompactingOrStarting(sid);

    if (opts.firstTurn && visibleToHost) {
      sessionListStore().maybeGenerateSessionTitle(sid);
    }
    if (opts.ratingTurnId !== undefined && visibleToHost) {
      sessionRatingStore().noteMainTurnEnded(sid, opts.ratingTurnId, () => isUserWatching(sid));
    }

    const readOptions = sid === sessionsStore().activeSessionId
      ? sessionReadScope.options(sid)
      : sessionReadScope.offscreenOptions(sid);
    if (visibleToHost || sid === sessionsStore().activeSessionId) {
      void loadGitStatus(sid, readOptions);
      refreshChangesForSession(sid);
      void refreshSessionInfo(sid, readOptions);
      refreshSessionWarnings(sid, readOptions);
      void modelsStore().loadSkillsForSession(sid, readOptions);
    }
    if (sid === sessionsStore().activeSessionId) {
      const diffRoot = filesStore().selectedDiffRoot;
      if (diffRoot !== undefined) void loadGitStatus(sid, { ...readOptions, root: diffRoot });
    }

    if (!visibleToHost) return;

    const watching = isUserWatching(sid);
    const postTurnStatus: SessionDisplayStatus =
      status !== 'idle'
        ? 'aborted'
        : sessionStatusFor(sid, {
            busy: opts.continuation === 'turn' || compactionPending,
            unread: !watching,
          }).status;
    const attention = turnEndAttention({
      status: postTurnStatus,
      goalActive,
      compactionPending,
      continuation: opts.continuation,
    });
    if (attention.markUnread) sessionViewsStore().markUnread(sid);
    if (attention.notifyCompletion) {
      notificationsStore().maybeNotifyCompletion(sid, {
        isUserWatching: watching,
        sessionTitle: sessionsStore().sessions.find((s) => s.id === sid)?.title ?? '',
        promptId: opts.promptId,
        onClick: () => {
          openNotifiedSession(sid);
        },
      });
    }
  }

  function onQuestionRequested(sid: string, question: AppQuestionRequest): void {
    if (!shouldNotifyInteraction(sid, 'question')) return;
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
    if (!shouldNotifyInteraction(sid, 'approval')) return;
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

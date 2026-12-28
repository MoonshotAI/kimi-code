import type { AppApprovalRequest, AppQuestionRequest } from '../../core/api';
import type { ConversationContinuation } from '../../core/conversation';
import {
  notificationKindForStatus,
  turnEndAttention,
  type SessionAttentionNotificationKind,
  type SessionDisplayStatus,
  type SessionPendingCounts,
} from '../../core/lib';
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
import { projectNotificationSettings } from './useProjectNotifications';
import { useSessionInfo } from './useSessionInfo';
import { useSessionSelection } from './useSessionSelection';
import { useSessionViews } from './useSessionViews';
import { isUserReading, isUserWatching } from './useUserWatching';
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

interface Asker {
  agentId?: string;
  threadId?: string;
}

function isFromThread(sid: string, request: Asker): boolean {
  const asker = request.threadId ?? request.agentId;
  return asker !== undefined && projectRequestThread(sid, asker) !== undefined;
}

function mayNotifySession(sid: string, request: Asker = {}): boolean {
  const settings = projectNotificationSettings(sid);
  if (settings === undefined) return true;
  return settings.enabled && settings.coordinator && !isFromThread(sid, request);
}

function coordinatorPending(sid: string): SessionPendingCounts | undefined {
  if (projectNotificationSettings(sid) === undefined) return undefined;
  const own = (requests: readonly Asker[] = []) => requests.filter((request) => !isFromThread(sid, request)).length;
  const { approvalsBySession, questionsBySession } = approvalsStore();
  const local = sessionViewsStore().localApprovalCounts[sid] ?? 0;
  return { approvals: local + own(approvalsBySession[sid]), questions: own(questionsBySession[sid]) };
}

export function useInteractionNotifications() {
  const { isMainCompactingOrStarting } = useMainConversation();
  const { sessionStatusFor } = useSessionViews();
  const { refresh: refreshSessionInfo } = useSessionInfo();
  const { refreshSessionWarnings } = useWarningActions();
  const { loadGitStatus } = useWorkspaceFiles();

  function shouldNotifyInteraction(sid: string, kind: SessionAttentionNotificationKind): boolean {
    return notificationKindForStatus(sessionStatusFor(sid, { pending: coordinatorPending(sid) }).status) === kind;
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
    }

    const watching = isUserWatching(sid);
    const postTurnStatus: SessionDisplayStatus =
      status !== 'idle'
        ? 'aborted'
        : sessionStatusFor(sid, {
            busy: opts.continuation === 'turn' || compactionPending,
            unread: !watching,
            pending: coordinatorPending(sid),
          }).status;
    const attention = turnEndAttention({
      status: postTurnStatus,
      goalActive,
      compactionPending,
      continuation: opts.continuation,
    });
    const unseen = watching && !isUserReading(sid) && status === 'idle'
      ? turnEndAttention({
        status: sessionStatusFor(sid, { busy: opts.continuation === 'turn' || compactionPending, unread: true, pending: coordinatorPending(sid) }).status,
        goalActive,
        compactionPending,
        continuation: opts.continuation,
      }).markUnread
      : false;
    if (attention.markUnread || unseen) sessionViewsStore().markUnread(sid);
    if (attention.notifyCompletion && mayNotifySession(sid)) {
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
    if (!mayNotifySession(sid, question) || !shouldNotifyInteraction(sid, 'question')) return;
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
    if (!mayNotifySession(sid, approval) || !shouldNotifyInteraction(sid, 'approval')) return;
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

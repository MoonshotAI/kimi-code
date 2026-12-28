import { watch } from 'vue';
import {
  buildAgentErrorNotice,
  isBusinessMembershipRevokedCode,
  isModelTurnErrorNotice,
} from '../../core/api';
import {
  turnResult,
  type CompactionItem,
  type ConversationNotice,
  type ConversationTurn,
} from '../../core/conversation';
import { t } from '../client/deps';
import { clearTurnFileHistorySession } from '../client/turnFileHistory';
import { openModelPicker } from '../contracts';
import { authStore } from '../stores/auth';
import { modelSwitchConfirmStore } from '../stores/modelSwitchConfirm';
import { promptStore } from '../stores/prompt';
import { sessionRatingStore } from '../stores/sessionRating';
import { sessionRuntimeStore } from '../stores/sessionRuntime';
import { sessionViewsStore } from '../stores/sessionViews';
import { sessionsStore } from '../stores/sessions';
import { warningsStore } from '../stores/warnings';
import { useConfirmDialog } from './useConfirmDialog';
import type { ConversationEntry, ConversationPoolListener } from './useConversations';
import { useInteractionNotifications } from './useInteractionNotifications';
import { useMainConversation } from './useMainConversation';
import { useOptimisticPrompts } from './useOptimisticPrompts';
import { usePromptPipeline } from './usePromptPipeline';
import { usePromptPrediction } from './usePromptPrediction';
import { useSessionHost } from './useSessionHost';
import { useSessionMutations } from './useSessionMutations';
import { useSideChat } from './useSideChat';

function latestCompactionOf(turns: readonly ConversationTurn[]): { key: string; item: CompactionItem } | undefined {
  for (let index = turns.length - 1; index >= 0; index -= 1) {
    const turn = turns[index]!;
    const item = turn.items.findLast(
      (candidate): candidate is CompactionItem => candidate.type === 'system' && candidate.kind === 'compaction',
    );
    if (item !== undefined) return { key: `${turn.turn_id}\u0000${item.item_id}`, item };
  }
  return undefined;
}

function extractNoticeProviderErrorCode(detail: string | undefined): string | undefined {
  if (!detail) return undefined;
  try {
    const parsed: unknown = JSON.parse(detail);
    if (typeof parsed !== 'object' || parsed === null) return undefined;
    const details = (parsed as { details?: unknown }).details;
    if (typeof details !== 'object' || details === null) return undefined;
    const code = (details as { providerErrorCode?: unknown }).providerErrorCode;
    return typeof code === 'string' && code.length > 0 ? code : undefined;
  } catch {
    return undefined;
  }
}

function settleCompaction(
  sessionId: string,
  outcome: 'completed' | 'cancelled',
): void {
  promptStore().noteCompactionSettled(sessionId);
  if (modelSwitchConfirmStore().hasCompactionWait(sessionId)) {
    modelSwitchConfirmStore().noteCompactionSettled(sessionId, outcome);
  }
}

function createMainTurnLifecycle() {
  const { mainCompacting, mainTurnRunning, mainTurnsOf, openerPromptId } = useMainConversation();
  const {
    promptIdOf,
    pruneEchoedPrompts: pruneEchoedOptimisticPrompts,
    keepQueuedOptimisticPrompts,
    noteAgentRunRecorded,
    settleMissedPrompts,
  } = useOptimisticPrompts();
  const { handlePredictionTurnStarted, reducePredictionTurnEnded, handlePredictionTurnsRemoved } = usePromptPrediction();
  const { onMainTurnEnd } = useInteractionNotifications();
  const { scheduleSessionRowRefresh } = useSessionMutations();
  const { isLocalManagedSession } = useSessionHost();
  const { confirm } = useConfirmDialog();

  const promptedUnavailableModels = new Map<string, string>();

  function maybePromptUnavailableModel(sessionId: string, model: string): void {
    if (sessionId !== sessionsStore().activeSessionId) return;
    if (promptedUnavailableModels.get(sessionId) === model) return;
    promptedUnavailableModels.set(sessionId, model);
    void confirm({
      title: t('warnings.modelUnavailable.title'),
      message: t('warnings.modelUnavailable.message', { model }),
      confirmLabel: t('warnings.modelUnavailable.change'),
      variant: 'primary',
      action: () => openModelPicker(sessionId),
    });
  }

  watch(
    () => sessionsStore().activeSessionId,
    (sessionId) => {
      if (sessionId === undefined) return;
      const model = sessionRuntimeStore().unavailableModelBySession[sessionId];
      if (model !== undefined) maybePromptUnavailableModel(sessionId, model);
    },
  );

  const failedCompactionSettled = new Set<string>();
  const failedCompactionErrorDue = new Set<string>();
  const latestCompactionKeyByEntry = new WeakMap<ConversationEntry, string | undefined>();
  const turnPhasesByEntry = new WeakMap<ConversationEntry, Map<string, 'running' | 'settled'>>();

  function observeMainCompaction(sessionId: string): void {
    if (!mainCompacting(sessionId)) return;
    failedCompactionSettled.delete(sessionId);
    failedCompactionErrorDue.delete(sessionId);
    promptStore().noteCompactionStarted(sessionId);
  }

  function forgetMainTurnState(sessionId: string): void {
    failedCompactionSettled.delete(sessionId);
    failedCompactionErrorDue.delete(sessionId);
  }

  function settleMainCompaction(entry: ConversationEntry, initial: boolean): void {
    const latest = latestCompactionOf(entry.view.turns);
    const seen = latestCompactionKeyByEntry.get(entry);
    latestCompactionKeyByEntry.set(entry, latest?.key);
    if (initial || latest === undefined || latest.key === seen) return;
    if (latest.item.error === undefined) {
      settleCompaction(entry.sessionId, 'completed');
      return;
    }
    failedCompactionSettled.add(entry.sessionId);
    settleCompaction(entry.sessionId, 'cancelled');
  }

  function observeMainRating(sessionId: string): void {
    const last = mainTurnsOf(sessionId).findLast((turn) => turn.kind === 'agent');
    sessionRatingStore().observeTurn(sessionId, last?.turn_id, last?.status === 'running');
  }

  function turnPhasesOf(entry: ConversationEntry): Map<string, 'running' | 'settled'> {
    let phases = turnPhasesByEntry.get(entry);
    if (phases === undefined) {
      phases = new Map();
      turnPhasesByEntry.set(entry, phases);
    }
    return phases;
  }

  function pruneEchoedPrompts(sid: string): void {
    if (promptStore().hasHeldFirstPrompt(sid)) {
      const { syncWorktreeHold } = usePromptPipeline();
      syncWorktreeHold(sid);
    }
    pruneEchoedOptimisticPrompts(sid);
  }

  function onMainPage(entry: ConversationEntry, previous: readonly ConversationTurn[], initial: boolean): void {
    const sessionId = entry.sessionId;
    settleMainCompaction(entry, initial);
    if (!initial) {
      if (promptStore().hasUnsettledCompaction(sessionId) && !mainCompacting(sessionId)) {
        settleCompaction(sessionId, 'cancelled');
      }
      clearTurnFileHistorySession(sessionId);
    }
    settleMissedPrompts(sessionId);
    const phases = turnPhasesOf(entry);
    const frontier = initial ? Infinity : Math.max(-1, ...previous.map((turn) => turn.ordinal));
    const pending = new Set((promptStore().optimisticMessagesBySession[sessionId] ?? []).map(promptIdOf));
    for (const turn of entry.view.turns) {
      const phase = phases.get(turn.turn_id);
      const opener = openerPromptId(turn);
      const ours = opener !== undefined && pending.has(opener);
      const fresh = phase === 'running' || (phase === undefined && (turn.ordinal > frontier || ours));
      if (turn.status === 'running') phases.set(turn.turn_id, 'running');
      else if (fresh) settleMainTurnEnd(entry, turn);
      else phases.set(turn.turn_id, 'settled');
    }
    const tail = entry.view.turns.findLast((turn) => turn.kind === 'agent');
    if (tail !== undefined) {
      if (tail.status === 'running') handlePredictionTurnStarted(sessionId);
      else reducePredictionTurnEnded(sessionId, tail);
    }
    if (
      initial ||
      mainTurnRunning(sessionId) ||
      mainCompacting(sessionId) ||
      promptStore().pendingCompactionBySession[sessionId] !== undefined ||
      promptStore().inFlightBySession[sessionId] === true
    ) {
      pruneEchoedPrompts(sessionId);
      return;
    }
    keepQueuedOptimisticPrompts(sessionId);
    const { resumeQueueIfIdle } = usePromptPipeline();
    resumeQueueIfIdle(sessionId);
  }

  function onMainTurnsRemoved(entry: ConversationEntry, turnIds: readonly string[]): void {
    promptStore().settleContinueTurnStart(entry.sessionId);
    handlePredictionTurnsRemoved(entry.sessionId, turnIds);
    const phases = turnPhasesOf(entry);
    for (const turnId of turnIds) phases.delete(turnId);
    clearTurnFileHistorySession(entry.sessionId);
    pruneEchoedPrompts(entry.sessionId);
  }

  function onMainTurnStarted(entry: ConversationEntry, turn: ConversationTurn): void {
    handlePredictionTurnStarted(entry.sessionId);
    turnPhasesOf(entry).set(turn.turn_id, 'running');
    scheduleSessionRowRefresh(entry.sessionId);
  }

  function onMainTurnEnded(entry: ConversationEntry, turn: ConversationTurn): void {
    if (turnPhasesOf(entry).get(turn.turn_id) === 'running') settleMainTurnEnd(entry, turn);
  }

  function settleMainTurnEnd(entry: ConversationEntry, turn: ConversationTurn): void {
    const sessionId = entry.sessionId;
    promptStore().settleContinueTurnStart(sessionId);
    turnPhasesOf(entry).set(turn.turn_id, 'settled');
    pruneEchoedPrompts(sessionId);
    const { resumeQueueIfIdle } = usePromptPipeline();
    resumeQueueIfIdle(sessionId);
    reducePredictionTurnEnded(sessionId, turn);
    if (isBusinessMembershipRevokedCode(turn.error?.provider_error_code) && isLocalManagedSession(sessionId)) {
      void authStore().handleBusinessMembershipRevoked();
    }
    if (turn.kind !== 'agent') return;
    scheduleSessionRowRefresh(sessionId);
    onMainTurnEnd(sessionId, turnResult(turn) === 'completed' ? 'idle' : 'aborted', {
      firstTurn: turn.ordinal === 0,
      promptId: openerPromptId(turn),
      ratingTurnId: turn.turn_id,
      continuation: turn.continuation,
    });
  }

  function onMainNotice(sessionId: string, notice: ConversationNotice): void {
    if (notice.level === 'error' && isLocalManagedSession(sessionId)) {
      const providerErrorCode = extractNoticeProviderErrorCode(notice.detail);
      if (isBusinessMembershipRevokedCode(providerErrorCode)) {
        void authStore().handleBusinessMembershipRevoked();
        return;
      }
    }
    if (notice.code === 'model.not_configured') {
      if (sessionRuntimeStore().unavailableModelBySession[sessionId] === undefined) {
        promptedUnavailableModels.delete(sessionId);
      }
      sessionRuntimeStore().unavailableModelBySession = { ...sessionRuntimeStore().unavailableModelBySession, [sessionId]: notice.title };
      maybePromptUnavailableModel(sessionId, notice.title);
      return;
    }
    if (notice.code === 'compaction.cancelled') {
      if (failedCompactionSettled.delete(sessionId)) {
        failedCompactionErrorDue.add(sessionId);
        return;
      }
      settleCompaction(sessionId, 'cancelled');
    }
    warningsStore().markSessionWarningShown(sessionId, `${notice.code ?? ''} ${notice.title}`);
    if (notice.level === 'error') {
      const compactionFailure = failedCompactionErrorDue.delete(sessionId);
      if (!compactionFailure && isModelTurnErrorNotice(notice)) return;
      if (sessionId === sessionsStore().activeSessionId) return;
      const toast = buildAgentErrorNotice(notice, t);
      warningsStore().pushWarning(compactionFailure ? { ...toast, title: t('warnings.agentError.compactionFailed') } : toast);
      return;
    }
    warningsStore().pushWarning({ severity: notice.level, title: t('warnings.noteLabel'), message: notice.title });
  }

  const auxiliaryConversationHooks: ConversationPoolListener = {
    onChange: (entry) => {
      const { pruneEchoedMessages } = useSideChat();
      pruneEchoedMessages(entry.sessionId, entry.agentId);
    },
    onTurnEnded: (entry, turn) => {
      if (isBusinessMembershipRevokedCode(turn.error?.provider_error_code) && isLocalManagedSession(entry.sessionId)) {
        void authStore().handleBusinessMembershipRevoked();
      }
    },
    onNotice: (entry, notice) => {
      if (
        notice.level === 'error' &&
        isBusinessMembershipRevokedCode(extractNoticeProviderErrorCode(notice.detail)) &&
        isLocalManagedSession(entry.sessionId)
      ) {
        void authStore().handleBusinessMembershipRevoked();
      }
    },
  };

  const mainConversationHooks: ConversationPoolListener = {
    onPage: onMainPage,
    onTurnStarted: onMainTurnStarted,
    onTurnEnded: onMainTurnEnded,
    onTurnsRemoved: onMainTurnsRemoved,
    onItem: (entry, item) => {
      if (item.type === 'user_message') {
        if (item.origin.kind === 'user' || item.origin.kind === 'skill' || item.origin.kind === 'plugin_command') {
          sessionViewsStore().clearUnread(entry.sessionId);
        }
        if (item.placement === 'opener') noteAgentRunRecorded(entry.sessionId, item.prompt_ids[0]);
        pruneEchoedPrompts(entry.sessionId);
      }
      if (item.type === 'system' && item.kind === 'compaction') settleMainCompaction(entry, false);
    },
    onChange: (entry) => observeMainRating(entry.sessionId),
    onNotice: (entry, notice) => onMainNotice(entry.sessionId, notice),
  };

  return {
    mainConversationHooks,
    auxiliaryConversationHooks,
    observeMainCompaction,
    forgetMainTurnState,
  };
}

let sharedLifecycle: ReturnType<typeof createMainTurnLifecycle> | undefined;

export function useMainTurnLifecycle() {
  sharedLifecycle ??= createMainTurnLifecycle();
  return sharedLifecycle;
}

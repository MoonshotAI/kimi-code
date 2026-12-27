import { computed, watchEffect } from 'vue';
import {
  composerSessionScope,
  draftSnapshotStorageKey,
  draftStorageKey,
  safeGetJson,
  safeGetString,
} from '../../core/lib';
import { liveComposerEditorFor } from '../../editor/runtime';
import { getClientApi } from '../client/api';
import { createPromptPrediction } from '../client/promptPrediction';
import { approvalsStore } from '../stores/approvals';
import { configStore } from '../stores/config';
import { sessionShellStore } from '../stores/sessionShell';
import { sessionsStore } from '../stores/sessions';
import { useConversations } from './useConversations';
import { useSessionModes } from './useSessionModes';

function hasEmptyPromptPredictionInput(sessionId: string): boolean {
  const editor = liveComposerEditorFor(composerSessionScope(sessionId));
  if (editor !== undefined) {
    return editor.getText().trim().length === 0 && editor.getAttachmentInventory().activeIds.size === 0;
  }
  if ((safeGetString(draftStorageKey(sessionId)) ?? '').trim().length > 0) return false;
  const snapshot = safeGetJson<{ attachmentOrder?: unknown }>(draftSnapshotStorageKey(sessionId));
  return !Array.isArray(snapshot?.attachmentOrder) || snapshot.attachmentOrder.length === 0;
}

function createSharedPromptPrediction() {
  const { hasPendingLocalWork } = useConversations();
  const { planMode, planArmed, goalMode } = useSessionModes();

  function canUsePromptPrediction(sessionId: string): boolean {
    return (
      configStore().experimentalFlags?.['prompt_prediction'] === true &&
      sessionId === sessionsStore().activeSessionId &&
      sessionShellStore().mainView === 'chat' &&
      !sessionShellStore().sessionLoading &&
      typeof document !== 'undefined' &&
      document.visibilityState === 'visible' &&
      !planMode.value &&
      !planArmed.value &&
      !goalMode.value &&
      !hasPendingLocalWork(sessionId) &&
      (approvalsStore().approvalsBySession[sessionId] ?? []).length === 0 &&
      (approvalsStore().questionsBySession[sessionId] ?? []).length === 0
    );
  }

  const promptPredictionController = createPromptPrediction({
    api: getClientApi,
    activeSessionId: () => sessionsStore().activeSessionId,
    isActiveSession: (sessionId) => sessionId === sessionsStore().activeSessionId,
    canPredict: canUsePromptPrediction,
    hasEmptyInput: hasEmptyPromptPredictionInput,
  });

  function observePromptPrediction(): () => void {
    return watchEffect(() => {
      promptPredictionController.refresh();
    });
  }

  const promptPrediction = computed(() => {
    const current = promptPredictionController.suggestion.value;
    return current !== null && canUsePromptPrediction(current.sessionId) ? current : null;
  });

  const promptPredictionHasTurn = computed(() => {
    const target = promptPredictionController.predictionTarget.value;
    if (target === undefined || target.sessionId !== sessionsStore().activeSessionId) return false;
    if (promptPredictionController.active.value !== undefined || promptPredictionController.suggestion.value !== null) return true;
    return promptPredictionController.canAttemptPrediction();
  });

  const promptPredictionPending = computed(() => {
    const current = promptPredictionController.active.value;
    return current !== undefined && canUsePromptPrediction(current.sessionId) && hasEmptyPromptPredictionInput(current.sessionId)
      ? { sessionId: current.sessionId, parked: current.parked }
      : null;
  });

  return {
    promptPrediction,
    promptPredictionHasTurn,
    promptPredictionPending,
    acceptPromptPrediction: (key: 'tab' | 'right') => promptPredictionController.accept(key),
    handlePromptPredictionInput: () => promptPredictionController.handleInput(),
    handlePromptPredictionSubmit: (text: string) => promptPredictionController.handleSubmit(text),
    handlePredictionTurnStarted: promptPredictionController.handleTurnStarted,
    reducePredictionTurnEnded: promptPredictionController.reduceTurnEnded,
    handlePredictionTurnsRemoved: promptPredictionController.handleTurnsRemoved,
    observePromptPrediction,
  };
}

let sharedPrediction: ReturnType<typeof createSharedPromptPrediction> | undefined;

export function usePromptPrediction() {
  sharedPrediction ??= createSharedPromptPrediction();
  return sharedPrediction;
}

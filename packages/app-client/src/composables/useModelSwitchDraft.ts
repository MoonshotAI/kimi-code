import { computed, ref, type ComputedRef } from 'vue';
import type { AppModel, ThinkingLevel } from '@moonshot-ai/app-core/api';
import { getSupportedThinkingLevel, levelDeclaredBy } from '@moonshot-ai/app-core/lib';
import { sessionsStore } from '../stores/sessions';
import { normalizeSessionId, useThinkingLevel } from './useThinkingLevel';

export interface ModelSwitchPlan {
  readonly sessionId: string | null;
  readonly modelId: string;
  readonly thinking: ThinkingLevel;
}

export interface ModelSwitchDraft {
  readonly isOpen: ComputedRef<boolean>;
  readonly targetSessionId: ComputedRef<string | null>;
  readonly previewsActiveSession: ComputedRef<boolean>;
  readonly anchorModelId: ComputedRef<string | undefined>;
  readonly model: ComputedRef<AppModel | undefined>;
  readonly thinking: ComputedRef<ThinkingLevel | undefined>;
  open(sessionId: string | null | undefined): void;
  setModel(modelId: string, effort?: string): void;
  setEffort(effort: string): void;
  reconcile(): void;
  close(): ModelSwitchPlan | null;
  discard(): void;
}

interface OpenState {
  readonly sessionId: string | null;
  readonly openedFrom: string | null;
  readonly modelId: string | undefined;
}

export function useModelSwitchDraft(): ModelSwitchDraft {
  const { getModel, getSessionModelId, getDefaultThinkingLevel, getThinkingLevel } = useThinkingLevel();
  const state = ref<OpenState | null>(null);
  const draftModelId = ref<string>();
  const draftEffort = ref<string>();

  function activeSessionKey(): string | null {
    return normalizeSessionId(sessionsStore().activeSessionId);
  }

  const anchorModel = computed(() => getModel(state.value?.modelId));
  const model = computed(() => (state.value === null ? undefined : getModel(draftModelId.value)));
  const modelChanged = computed(() => model.value !== undefined && model.value.id !== anchorModel.value?.id);

  function stagedThinking(): ThinkingLevel | undefined {
    const opened = state.value;
    const target = model.value;
    if (opened === null || target === undefined) return undefined;
    const fallback = modelChanged.value
      ? getDefaultThinkingLevel(target.id)
      : getThinkingLevel(opened.sessionId, target.id);
    return getSupportedThinkingLevel(target, draftEffort.value, fallback);
  }

  const thinking = computed(stagedThinking);

  function reset(): void {
    state.value = null;
    draftModelId.value = undefined;
    draftEffort.value = undefined;
  }

  function open(sessionId: string | null | undefined): void {
    const key = normalizeSessionId(sessionId);
    const modelId = getSessionModelId(key) ?? sessionsStore().sessions.find((session) => session.id === key)?.model;
    state.value = { sessionId: key, openedFrom: activeSessionKey(), modelId: modelId || undefined };
    draftModelId.value = getModel(modelId)?.id ?? (modelId || undefined);
    draftEffort.value = undefined;
  }

  function setModel(modelId: string, effort?: string): void {
    if (state.value === null) return;
    const selected = getModel(modelId);
    if (selected === undefined) return;
    if (selected.id !== draftModelId.value) draftEffort.value = undefined;
    draftModelId.value = selected.id;
    if (effort !== undefined) draftEffort.value = levelDeclaredBy(selected, effort) ? effort : undefined;
  }

  function setEffort(effort: string): void {
    if (state.value === null || model.value === undefined) return;
    if (!levelDeclaredBy(model.value, effort)) return;
    draftEffort.value = effort;
  }

  function reconcile(): void {
    if (state.value === null) return;
    if (draftModelId.value !== undefined && model.value === undefined) {
      draftModelId.value = anchorModel.value?.id;
      draftEffort.value = undefined;
      return;
    }
    if (draftEffort.value !== undefined && !levelDeclaredBy(model.value, draftEffort.value)) {
      draftEffort.value = undefined;
    }
  }

  function close(): ModelSwitchPlan | null {
    const opened = state.value;
    const target = model.value;
    const level = stagedThinking();
    const changed = modelChanged.value;
    reset();
    if (opened === null || target === undefined || level === undefined) return null;
    if (activeSessionKey() !== opened.openedFrom) return null;
    if (!changed && level === getThinkingLevel(opened.sessionId, target.id)) return null;
    return { sessionId: opened.sessionId, modelId: target.id, thinking: level };
  }

  return {
    isOpen: computed(() => state.value !== null),
    targetSessionId: computed(() => state.value?.sessionId ?? null),
    previewsActiveSession: computed(() => {
      const opened = state.value;
      if (opened === null) return false;
      const active = activeSessionKey();
      return opened.openedFrom === active && opened.sessionId === active;
    }),
    anchorModelId: computed(() => anchorModel.value?.id ?? state.value?.modelId),
    model,
    thinking,
    open,
    setModel,
    setEffort,
    reconcile,
    close,
    discard: reset,
  };
}

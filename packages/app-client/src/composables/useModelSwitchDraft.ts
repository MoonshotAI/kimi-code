import { computed, ref, type ComputedRef } from 'vue';
import type { AppModel, ThinkingLevel } from '@moonshot-ai/app-core/api';
import { levelDeclaredBy, resolveThinkingLevel } from '@moonshot-ai/app-core/lib';

export interface ModelSwitchTarget {
  readonly sessionId: string | null | undefined;
  readonly modelId: string | null | undefined;
  readonly thinking: ThinkingLevel | undefined;
}

export interface ModelSwitchPlan {
  readonly sessionId: string | null;
  readonly modelId: string;
  readonly modelChanged: boolean;
  readonly thinking: ThinkingLevel;
}

export interface ModelSwitchDraftSource {
  readonly models: () => readonly AppModel[];
  readonly configThinking: () => unknown;
  readonly activeSessionId: () => string | null | undefined;
}

export interface ModelSwitchDraft {
  readonly isOpen: ComputedRef<boolean>;
  readonly targetSessionId: ComputedRef<string | null>;
  readonly previewsActiveSession: ComputedRef<boolean>;
  readonly anchorModelId: ComputedRef<string | undefined>;
  readonly model: ComputedRef<AppModel | undefined>;
  readonly thinking: ComputedRef<ThinkingLevel | undefined>;
  open(target: ModelSwitchTarget): void;
  selectModel(modelId: string, effort?: string): void;
  selectEffort(effort: string): void;
  reconcile(): void;
  close(): ModelSwitchPlan | null;
  discard(): void;
}

interface OpenState {
  readonly sessionId: string | null;
  readonly openedFrom: string | null;
  readonly modelId: string | undefined;
  readonly thinking: ThinkingLevel | undefined;
}

function sessionKey(sessionId: string | null | undefined): string | null {
  return sessionId ? sessionId : null;
}

export function useModelSwitchDraft(source: ModelSwitchDraftSource): ModelSwitchDraft {
  const state = ref<OpenState | null>(null);
  const draftModelId = ref<string>();
  const draftEffort = ref<string>();

  function findModel(modelId: string | null | undefined): AppModel | undefined {
    if (!modelId) return undefined;
    const models = source.models();
    return models.find((model) => model.id === modelId) ?? models.find((model) => model.model === modelId);
  }

  const anchorModel = computed(() => findModel(state.value?.modelId));
  const model = computed(() => (state.value === null ? undefined : findModel(draftModelId.value)));
  const modelChanged = computed(() => model.value !== undefined && model.value.id !== anchorModel.value?.id);

  function stagedThinking(): ThinkingLevel | undefined {
    const target = model.value;
    if (state.value === null || target === undefined) return undefined;
    const preferred = draftEffort.value ?? (modelChanged.value ? undefined : state.value.thinking);
    return resolveThinkingLevel(target, source.configThinking(), preferred);
  }

  const thinking = computed(stagedThinking);

  function reset(): void {
    state.value = null;
    draftModelId.value = undefined;
    draftEffort.value = undefined;
  }

  function open(target: ModelSwitchTarget): void {
    const modelId = target.modelId ?? undefined;
    state.value = {
      sessionId: sessionKey(target.sessionId),
      openedFrom: sessionKey(source.activeSessionId()),
      modelId,
      thinking: target.thinking,
    };
    draftModelId.value = findModel(modelId)?.id ?? modelId;
    draftEffort.value = undefined;
  }

  function selectModel(modelId: string, effort?: string): void {
    if (state.value === null) return;
    const selected = findModel(modelId);
    if (selected === undefined) return;
    if (selected.id !== draftModelId.value) draftEffort.value = undefined;
    draftModelId.value = selected.id;
    if (effort !== undefined) draftEffort.value = levelDeclaredBy(selected, effort) ? effort : undefined;
  }

  function selectEffort(effort: string): void {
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
    const effortPicked = draftEffort.value !== undefined;
    const anchor = anchorModel.value;
    reset();
    if (opened === null || target === undefined || level === undefined) return null;
    if (sessionKey(source.activeSessionId()) !== opened.openedFrom) return null;
    if (!changed) {
      if (!effortPicked || anchor === undefined) return null;
      if (level === resolveThinkingLevel(anchor, source.configThinking(), opened.thinking)) return null;
    }
    return { sessionId: opened.sessionId, modelId: target.id, modelChanged: changed, thinking: level };
  }

  return {
    isOpen: computed(() => state.value !== null),
    targetSessionId: computed(() => state.value?.sessionId ?? null),
    previewsActiveSession: computed(() => {
      const opened = state.value;
      if (opened === null) return false;
      const active = sessionKey(source.activeSessionId());
      return opened.openedFrom === active && opened.sessionId === active;
    }),
    anchorModelId: computed(() => anchorModel.value?.id ?? state.value?.modelId),
    model,
    thinking,
    open,
    selectModel,
    selectEffort,
    reconcile,
    close,
    discard: reset,
  };
}

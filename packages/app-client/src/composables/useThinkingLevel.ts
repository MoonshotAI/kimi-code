import { computed } from 'vue';
import type { AppModel, ThinkingLevel } from '@moonshot-ai/app-core/api';
import { getConfigThinkingLevel, getSupportedThinkingLevel } from '@moonshot-ai/app-core/lib';
import { agentStatesStore } from '../stores/agentStates';
import { configStore } from '../stores/config';
import { modelsStore } from '../stores/models';
import { sessionRuntimeStore } from '../stores/sessionRuntime';
import { sessionsStore } from '../stores/sessions';

const MAIN_AGENT_ID = 'main';

export function normalizeSessionId(sessionId: string | null | undefined): string | null {
  return sessionId ? sessionId : null;
}

export function useThinkingLevel() {
  function getModel(modelId: string | null | undefined): AppModel | undefined {
    if (!modelId) return undefined;
    const models = modelsStore().activeModels;
    return models.find((model) => model.id === modelId) ?? models.find((model) => model.model === modelId);
  }

  function canonicalModelId(modelId: string | null | undefined): string | undefined {
    return getModel(modelId)?.id ?? (modelId || undefined);
  }

  function getSessionModelId(sessionId: string | null | undefined): string | undefined {
    const models = modelsStore();
    const key = normalizeSessionId(sessionId);
    if (key === null) return canonicalModelId(models.draftModel ?? models.activeDefaultModel);
    const session = sessionsStore().sessions.find((row) => row.id === key);
    if (session === undefined || sessionRuntimeStore().unavailableModelBySession[key] !== undefined) return undefined;
    return canonicalModelId(session.model || models.activeDefaultModel);
  }

  function getDefaultThinkingLevel(modelId: string | null | undefined): ThinkingLevel | undefined {
    const model = getModel(modelId);
    if (model === undefined) return undefined;
    const isDefaultModel = model.id === canonicalModelId(modelsStore().activeDefaultModel);
    const configured = isDefaultModel ? getConfigThinkingLevel(configStore().config?.thinking, model) : undefined;
    return getSupportedThinkingLevel(model, configured);
  }

  function getStoredThinkingLevel(sessionId: string | null | undefined): ThinkingLevel | undefined {
    const key = normalizeSessionId(sessionId);
    if (key === null) return modelsStore().draftThinking;
    const state = agentStatesStore().stateOf(key, MAIN_AGENT_ID);
    return sessionRuntimeStore().pendingThinkingFor(key, state) ?? state?.thinking;
  }

  function getThinkingLevel(
    sessionId: string | null | undefined,
    modelId: string | null | undefined = getSessionModelId(sessionId),
  ): ThinkingLevel | undefined {
    const model = getModel(modelId);
    if (model === undefined) return undefined;
    return getSupportedThinkingLevel(model, getStoredThinkingLevel(sessionId), getDefaultThinkingLevel(model.id));
  }

  const activeThinkingLevel = computed(() => getThinkingLevel(sessionsStore().activeSessionId));

  return {
    getModel,
    getSessionModelId,
    getDefaultThinkingLevel,
    getStoredThinkingLevel,
    getThinkingLevel,
    activeThinkingLevel,
  };
}

import { MANAGED_KIMI_CODE_PROVIDER_ID, type ThinkingLevel } from '../../core/api';
import {
  effectiveThinkingLevel,
  matchEffortSwitchRule,
  matchModelSwitchRule,
  resolveModelSwitchHint,
  resolveModelSwitchWarning,
  thinkingLevelToConfig,
  thinkingLevelToPersist,
  upstreamModelIdFromConfigModels,
  type ModelSwitchAction,
  type ModelSwitchRule,
} from '../../core/lib';
import { detect as detectKimiLocale } from '../../i18n';
import { t } from '../client/deps';
import { configStore } from '../stores/config';
import { effortSwitchStore } from '../stores/effortSwitch';
import { modeStore } from '../stores/mode';
import { modelSwitchConfirmStore } from '../stores/modelSwitchConfirm';
import { modelsStore } from '../stores/models';
import { promptStore } from '../stores/prompt';
import { sessionAccessStore } from '../stores/sessionAccess';
import { sessionsStore } from '../stores/sessions';
import { warningsStore } from '../stores/warnings';
import { useMainConversation } from './useMainConversation';
import { useModelProvider } from './useModelProvider';
import { useOptimisticPrompts } from './useOptimisticPrompts';
import { usePromptPipeline } from './usePromptPipeline';
import { useSessionActions } from './useSessionActions';
import { useSessionHost } from './useSessionHost';
import { useWarningActions } from './useWarningActions';

const MODEL_SWITCH_COMPACT_TIMEOUT_MS = 10 * 60 * 1000;

function createModelSwitching() {
  const { chatHostId } = useSessionHost();
  const { mainTurnRunning } = useMainConversation();
  const { unechoedOptimisticMessages } = useOptimisticPrompts();
  const { pushOperationFailure } = useWarningActions();
  const { setModel, setSessionModel: setProviderSessionModel, setThinking: setProviderThinking } = useModelProvider();
  const { compact } = useSessionActions();
  const { resumeQueueIfIdle } = usePromptPipeline();

  let modelSelectSequence = 0;
  const modelSelectGenerationBySession = new Map<string | null | undefined, number>();

  function beginModelSelect(sessionId: string | null | undefined): number {
    modelSelectSequence += 1;
    modelSelectGenerationBySession.set(sessionId, modelSelectSequence);
    return modelSelectSequence;
  }

  function saveModelSelection(modelId: string): Promise<boolean> {
    if (chatHostId() !== undefined) return Promise.resolve(false);
    const model = modelsStore().activeModels.find((m) => m.id === modelId);
    const level = modeStore().thinking;
    const thinking =
      model === undefined || level === undefined
        ? undefined
        : thinkingLevelToConfig(thinkingLevelToPersist(model, level));
    const current = configStore().config;
    if (
      current?.defaultModel === modelId &&
      (thinking === undefined ||
        (current.thinking?.enabled === thinking.enabled && current.thinking?.effort === thinking.effort))
    ) {
      return Promise.resolve(false);
    }
    return configStore().updateConfig(thinking === undefined ? { defaultModel: modelId } : { defaultModel: modelId, thinking });
  }

  function matchedModelSwitchRuleForActiveSession(
    modelId: string,
  ): { rule: ModelSwitchRule; fromDisplay: string; toDisplay: string; sessionType: 'old' | 'new' } | undefined {
    const sid = sessionsStore().activeSessionId;
    const session = sid === null || sid === undefined ? undefined : sessionsStore().sessions.find((s) => s.id === sid);
    if (sid !== null && sid !== undefined && session === undefined) return undefined;
    const store = modelsStore();
    const fromModel = session === undefined ? store.resolveSendModel(undefined, { includeDraft: true }) : session.model;
    if (fromModel === null || fromModel === modelId) return undefined;
    const fromEntry = store.activeModels.find((m) => m.id === fromModel);
    const toEntry = store.activeModels.find((m) => m.id === modelId);
    if (fromEntry === undefined || toEntry === undefined) return undefined;
    const configModels = configStore().config?.models;
    const fromUpstream = upstreamModelIdFromConfigModels(configModels, fromModel);
    const toUpstream = upstreamModelIdFromConfigModels(configModels, modelId);
    if (fromUpstream === undefined || toUpstream === undefined) return undefined;
    const hasConversationHistory =
      session !== undefined &&
      (session.lastPrompt !== undefined || session.messageCount > 0 || session.usage.turnCount > 0);
    const sessionType = hasConversationHistory ? 'old' : 'new';
    const rule = matchModelSwitchRule(modelSwitchConfirmStore().peek(), fromUpstream, toUpstream, sessionType);
    if (rule === undefined) return undefined;
    return {
      rule,
      fromDisplay: fromEntry.displayName ?? fromEntry.model,
      toDisplay: toEntry.displayName ?? toEntry.model,
      sessionType,
    };
  }

  async function runModelSwitchAction(
    action: ModelSwitchAction,
    modelId: string,
    triggerSid: string | null | undefined,
    generation: number,
  ): Promise<boolean> {
    const isSuperseded = () =>
      modelSelectGenerationBySession.get(triggerSid) !== generation || sessionsStore().activeSessionId !== triggerSid;
    switch (action) {
      case 'cancel':
        return false;
      case 'continue':
        if (isSuperseded()) return false;
        return setModel(modelId);
      case 'compact': {
        if (triggerSid === null || triggerSid === undefined) {
          if (isSuperseded()) return false;
          return setModel(modelId);
        }
        const sid = triggerSid;
        if (isSuperseded()) return false;
        if (
          !modelSwitchConfirmStore().hasCompactionWait(sid) &&
          (mainTurnRunning(sid) ||
            promptStore().inFlightBySession[sid] === true ||
            unechoedOptimisticMessages(sid).length > 0 ||
            (promptStore().queueBySession[sid]?.length ?? 0) > 0 ||
            promptStore().pendingCompactionBySession[sid] !== undefined ||
            (promptStore().queuedBySession[sid]?.length ?? 0) > 0)
        ) {
          warningsStore().pushWarning({ severity: 'warning', title: t('commands.compactQueue.busy') });
          return false;
        }
        const fromModel = sessionsStore().sessions.find((s) => s.id === sid)?.model;
        const releaseQueueHold = modelSwitchConfirmStore().holdPromptQueue(sid);
        try {
          const request = compact(
            undefined,
            modelSwitchConfirmStore().hasCompactionWait(sid)
              ? undefined
              : {
                  onRequestRejected: () =>
                    modelSwitchConfirmStore().noteCompactionSettled(sid, 'request-failed'),
                },
          );
          if (request === undefined) {
            pushOperationFailure('compact', new Error('compact request was not sent'), {
              sessionId: sid,
            });
            return false;
          }
          const outcome = await modelSwitchConfirmStore().waitCompactionSettled(sid, MODEL_SWITCH_COMPACT_TIMEOUT_MS);
          if (outcome === 'request-failed') return false;
          if (modelSelectGenerationBySession.get(sid) !== generation) return false;
          if (outcome === 'completed') {
            const session = sessionsStore().sessions.find((s) => s.id === sid);
            if (session === undefined || session.model !== fromModel) return false;
            if (sessionsStore().activeSessionId === sid) return await setModel(modelId);
            await setProviderSessionModel(sid, modelId);
            return false;
          }
          pushOperationFailure(
            'modelSwitch',
            new Error(`compaction ${outcome}`),
            { sessionId: sid, message: t('model.switchCompactAborted') },
          );
          return false;
        } finally {
          releaseQueueHold();
          resumeQueueIfIdle(sid);
        }
      }
    }
  }

  async function selectModel(modelId: string): Promise<boolean> {
    const triggerSid = sessionsStore().activeSessionId;
    if (triggerSid && sessionAccessStore().isReadOnly(triggerSid)) return false;
    const generation = beginModelSelect(triggerSid);
    const readiness: Promise<unknown>[] = [];
    if (modelSwitchConfirmStore().needsLoad()) readiness.push(modelSwitchConfirmStore().refresh());
    if (configStore().config === null) readiness.push(configStore().loadConfig());
    if (readiness.length > 0) {
      await Promise.all(readiness);
      if (modelSelectGenerationBySession.get(triggerSid) !== generation || sessionsStore().activeSessionId !== triggerSid) return false;
    }
    const matched = matchedModelSwitchRuleForActiveSession(modelId);
    if (matched === undefined) return setModel(modelId);
    const action = await modelSwitchConfirmStore().requestConfirm({
      fromModel: matched.fromDisplay,
      toModel: matched.toDisplay,
      sessionType: matched.sessionType,
      hint: resolveModelSwitchHint(matched.rule, detectKimiLocale()),
      warning: resolveModelSwitchWarning(matched.rule, detectKimiLocale()),
    });
    return runModelSwitchAction(action, modelId, triggerSid, generation);
  }

  function effortModelIdForSession(sessionId: string | null | undefined): string | undefined {
    const store = modelsStore();
    const activeSession = sessionId
      ? sessionsStore().sessions.find((session) => session.id === sessionId)
      : undefined;
    const rawModel =
      activeSession === undefined
        ? store.draftModel ?? store.activeDefaultModel
        : activeSession.model || store.activeDefaultModel;
    if (rawModel === null || rawModel === undefined || rawModel.length === 0) return undefined;
    return (
      store.activeModels.find((model) => model.id === rawModel)?.id ??
      store.activeModels.find((model) => model.model === rawModel)?.id ??
      rawModel
    );
  }

  let effortSelectGeneration = 0;

  async function setThinking(level: ThinkingLevel): Promise<boolean> {
    effortSelectGeneration += 1;
    const generation = effortSelectGeneration;
    const triggerSid = sessionsStore().activeSessionId;
    if (triggerSid && sessionAccessStore().isReadOnly(triggerSid)) return false;
    const triggerModelId = effortModelIdForSession(triggerSid);
    const fromThinking = modeStore().thinking;
    const store = modelsStore();
    const modelEntry = store.activeModels.find((model) => model.id === triggerModelId);
    if (modelEntry?.provider !== MANAGED_KIMI_CODE_PROVIDER_ID) {
      setProviderThinking(level);
      return true;
    }
    const fromEffort = effectiveThinkingLevel(modelEntry, fromThinking);
    if (fromEffort === level) {
      setProviderThinking(level);
      return true;
    }
    const isStale = () =>
      generation !== effortSelectGeneration ||
      sessionsStore().activeSessionId !== triggerSid ||
      effortModelIdForSession(triggerSid) !== triggerModelId ||
      modeStore().thinking !== fromThinking;
    if (effortSwitchStore().needsLoad()) await effortSwitchStore().refresh();
    if (isStale()) return false;
    const activeSession = sessionsStore().sessions.find((session) => session.id === triggerSid);
    const currentModel = store.activeModels.find((model) => model.id === triggerModelId);
    if (currentModel?.provider !== MANAGED_KIMI_CODE_PROVIDER_ID) {
      setProviderThinking(level);
      return true;
    }
    const hasConversationHistory =
      activeSession !== undefined &&
      (activeSession.lastPrompt !== undefined || activeSession.messageCount > 0 || activeSession.usage.turnCount > 0);
    const sessionType = hasConversationHistory ? 'old' : 'new';
    const modelsConfig =
      store.activeHostId === undefined ? configStore().config?.models : store.activeHostModelsConfig;
    const upstreamModelId = upstreamModelIdFromConfigModels(modelsConfig, modelEntry.id) ?? modelEntry.model;
    const rule = matchEffortSwitchRule(effortSwitchStore().peek(), fromEffort, level, sessionType, upstreamModelId);
    if (rule === undefined) {
      setProviderThinking(level);
      return true;
    }
    const action = await effortSwitchStore().requestConfirm({
      fromEffort,
      toEffort: level,
      sessionType,
      hint: resolveModelSwitchHint(rule, detectKimiLocale()),
      warning: resolveModelSwitchWarning(rule, detectKimiLocale()),
    });
    if (action !== 'continue' || isStale()) return false;
    setProviderThinking(level);
    return true;
  }

  function setSessionModel(sessionId: string, modelId: string, thinking?: ThinkingLevel): Promise<boolean> {
    beginModelSelect(sessionId);
    return setProviderSessionModel(sessionId, modelId, thinking);
  }

  return { selectModel, saveModelSelection, setSessionModel, setThinking };
}

let sharedSwitching: ReturnType<typeof createModelSwitching> | undefined;

export function useModelSwitching() {
  sharedSwitching ??= createModelSwitching();
  return sharedSwitching;
}

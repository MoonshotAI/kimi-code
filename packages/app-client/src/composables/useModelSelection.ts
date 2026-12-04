import { MANAGED_KIMI_CODE_PROVIDER_ID, type AppModel, type AppSession, type ThinkingLevel } from '@moonshot-ai/app-core/api';
import {
  effortLabel,
  levelDeclaredBy,
  matchEffortSwitchRule,
  matchModelSwitchRule,
  resolveModelSwitchHint,
  resolveModelSwitchWarning,
  upstreamModelIdFromConfigModels,
} from '@moonshot-ai/app-core/lib';
import { detect as detectKimiLocale } from '@moonshot-ai/app-i18n';
import { t } from '../client/deps';
import type { PersistSessionProfilePatch } from '../client/useModelProviderState';
import { agentStatesStore } from '../stores/agentStates';
import { configStore } from '../stores/config';
import { effortSwitchStore } from '../stores/effortSwitch';
import { modelsStore } from '../stores/models';
import { modelSwitchConfirmStore } from '../stores/modelSwitchConfirm';
import { sessionRuntimeStore } from '../stores/sessionRuntime';
import { sessionsStore } from '../stores/sessions';
import { workspacesStore } from '../stores/workspaces';
import { normalizeSessionId, useThinkingLevel } from './useThinkingLevel';
import { useWarningActions } from './useWarningActions';

const MAIN_AGENT_ID = 'main';
const MODEL_SWITCH_COMPACT_TIMEOUT_MS = 10 * 60 * 1000;

export interface ModelSelection {
  readonly modelId?: string;
  readonly thinking: ThinkingLevel;
}

export interface ModelSelectionHooks {
  persistSessionProfile: (patch: PersistSessionProfilePatch, sessionId: string) => Promise<boolean>;
  compactActiveSession: (onRequestRejected: (() => void) | undefined) => boolean;
  resumeAfterCompaction: (sessionId: string) => void;
}

type ModelSwitchDecision = 'continue' | 'cancel' | 'compact';

let selectionHooks: ModelSelectionHooks | null = null;
let selectionSequence = 0;
const selectionGenerationBySession = new Map<string | null, number>();

export function setModelSelectionHooks(next: ModelSelectionHooks | null): void {
  selectionHooks = next;
}

export function useModelSelection() {
  const { getModel, getSessionModelId, getThinkingLevel } = useThinkingLevel();
  const { pushOperationFailure } = useWarningActions();

  function activeSessionKey(): string | null {
    return normalizeSessionId(sessionsStore().activeSessionId);
  }

  function findSession(sessionId: string | null): AppSession | undefined {
    return sessionId === null ? undefined : sessionsStore().sessions.find((session) => session.id === sessionId);
  }

  function beginSelection(sessionId: string | null): number {
    selectionSequence += 1;
    selectionGenerationBySession.set(sessionId, selectionSequence);
    return selectionSequence;
  }

  function isSuperseded(sessionId: string | null, generation: number): boolean {
    return selectionGenerationBySession.get(sessionId) !== generation || activeSessionKey() !== sessionId;
  }

  function sessionTypeOf(sessionId: string | null): 'old' | 'new' {
    const session = findSession(sessionId);
    const hasHistory =
      session !== undefined &&
      (session.lastPrompt !== undefined || session.messageCount > 0 || session.usage.turnCount > 0);
    return hasHistory ? 'old' : 'new';
  }

  function reject(sessionId: string | null, error: string, message: string): false {
    pushOperationFailure('modelSwitch', new Error(error), {
      ...(sessionId === null ? {} : { sessionId }),
      message,
    });
    return false;
  }

  async function confirmModelSwitch(
    sessionId: string | null,
    model: AppModel,
    generation: number,
  ): Promise<ModelSwitchDecision> {
    const readiness: Promise<unknown>[] = [];
    if (modelSwitchConfirmStore().needsLoad()) readiness.push(modelSwitchConfirmStore().refresh());
    if (configStore().config === null) readiness.push(configStore().loadConfig());
    if (readiness.length > 0) {
      await Promise.all(readiness);
      if (isSuperseded(sessionId, generation)) return 'cancel';
    }
    const fromModel = getModel(getSessionModelId(sessionId));
    if (fromModel === undefined) return 'continue';
    const configModels = configStore().config?.models;
    const fromUpstream = upstreamModelIdFromConfigModels(configModels, fromModel.id);
    const toUpstream = upstreamModelIdFromConfigModels(configModels, model.id);
    if (fromUpstream === undefined || toUpstream === undefined) return 'continue';
    const sessionType = sessionTypeOf(sessionId);
    const rule = matchModelSwitchRule(modelSwitchConfirmStore().peek(), fromUpstream, toUpstream, sessionType);
    if (rule === undefined) return 'continue';
    const action = await modelSwitchConfirmStore().requestConfirm({
      fromModel: fromModel.displayName ?? fromModel.model,
      toModel: model.displayName ?? model.model,
      sessionType,
      hint: resolveModelSwitchHint(rule, detectKimiLocale()),
      warning: resolveModelSwitchWarning(rule, detectKimiLocale()),
    });
    if (action === 'cancel' || isSuperseded(sessionId, generation)) return 'cancel';
    return action === 'compact' && sessionId !== null ? 'compact' : 'continue';
  }

  async function confirmThinkingSwitch(
    sessionId: string | null,
    model: AppModel,
    thinking: ThinkingLevel,
    generation: number,
  ): Promise<boolean> {
    if (model.provider !== MANAGED_KIMI_CODE_PROVIDER_ID) return true;
    const from = getThinkingLevel(sessionId);
    if (from === undefined) return true;
    const isStale = (): boolean =>
      isSuperseded(sessionId, generation) ||
      getSessionModelId(sessionId) !== model.id ||
      getThinkingLevel(sessionId) !== from;
    if (effortSwitchStore().needsLoad()) await effortSwitchStore().refresh();
    if (isStale()) return false;
    const sessionType = sessionTypeOf(sessionId);
    const rule = matchEffortSwitchRule(effortSwitchStore().peek(), from, thinking, sessionType);
    if (rule === undefined) return true;
    const action = await effortSwitchStore().requestConfirm({
      fromEffort: from,
      toEffort: thinking,
      sessionType,
      hint: resolveModelSwitchHint(rule, detectKimiLocale()),
      warning: resolveModelSwitchWarning(rule, detectKimiLocale()),
    });
    return action === 'continue' && !isStale();
  }

  async function write(
    sessionId: string | null,
    model: AppModel | undefined,
    thinking: ThinkingLevel,
  ): Promise<boolean> {
    const previousModelId = getSessionModelId(sessionId);
    const foreground = activeSessionKey() === sessionId;
    let ok = true;
    if (sessionId === null) {
      if (model !== undefined) modelsStore().setDraftModel(model.id);
      modelsStore().setDraftThinking(thinking);
    } else {
      if (selectionHooks === null) {
        pushOperationFailure('modelSwitch', new Error('model selection hooks are not installed'), { sessionId });
        return false;
      }
      const runtime = sessionRuntimeStore();
      if (model !== undefined) {
        const sessions = sessionsStore();
        sessions.setSessions(sessions.sessions.map((session) => (session.id === sessionId ? { ...session, model: model.id } : session)));
        runtime.markModelPending(sessionId);
      }
      const token = runtime.markThinkingPending(sessionId, thinking, agentStatesStore().stateOf(sessionId, MAIN_AGENT_ID));
      ok = await selectionHooks.persistSessionProfile(
        model === undefined ? { thinking } : { model: model.id, thinking },
        sessionId,
      );
      runtime.settleThinkingPending(sessionId, token, ok, agentStatesStore().stateOf(sessionId, MAIN_AGENT_ID));
      if (ok && model !== undefined) runtime.clearUnavailableModel(sessionId);
    }
    if (ok && model !== undefined) {
      const models = modelsStore();
      models.noteRecentModel(model.id, previousModelId);
      const local = workspacesStore().hostIdForSession(findSession(sessionId)) === undefined;
      if (foreground && local && model.id !== models.defaultModel) {
        void configStore().updateConfig({ defaultModel: model.id });
      }
    }
    return ok;
  }

  async function compactThenWrite(
    sessionId: string,
    model: AppModel,
    thinking: ThinkingLevel,
    generation: number,
  ): Promise<boolean> {
    const confirmStore = modelSwitchConfirmStore();
    const fromModel = findSession(sessionId)?.model;
    const onRequestRejected = confirmStore.hasCompactionWait(sessionId)
      ? undefined
      : () => confirmStore.noteCompactionSettled(sessionId, 'request-failed');
    if (selectionHooks === null || !selectionHooks.compactActiveSession(onRequestRejected)) {
      pushOperationFailure('compact', new Error('compact request was not sent'), { sessionId });
      return false;
    }
    const outcome = await confirmStore.waitCompactionSettled(sessionId, MODEL_SWITCH_COMPACT_TIMEOUT_MS);
    try {
      if (outcome === 'request-failed') return false;
      if (selectionGenerationBySession.get(sessionId) !== generation) return false;
      if (outcome === 'completed') {
        if (findSession(sessionId)?.model !== fromModel) return false;
        return await write(sessionId, model, thinking);
      }
      pushOperationFailure('modelSwitch', new Error(`compaction ${outcome}`), {
        sessionId,
        message: t('model.switchCompactAborted'),
      });
      return false;
    } finally {
      selectionHooks.resumeAfterCompaction(sessionId);
    }
  }

  async function setSelection(sessionId: string | null | undefined, selection: ModelSelection): Promise<boolean> {
    const key = normalizeSessionId(sessionId);
    if (key !== null && findSession(key) === undefined) return false;
    const currentModelId = getSessionModelId(key);
    const targetModelId = selection.modelId ?? currentModelId;
    const model = getModel(targetModelId);
    if (model === undefined) {
      return reject(
        key,
        `model "${targetModelId ?? ''}" is not in the model list`,
        t('model.switchModelUnavailable', { model: targetModelId ?? '' }),
      );
    }
    if (!levelDeclaredBy(model, selection.thinking)) {
      return reject(
        key,
        `model "${model.id}" does not declare thinking level "${selection.thinking}"`,
        t('model.switchThinkingUnsupported', {
          model: model.displayName || model.model,
          effort: effortLabel(selection.thinking),
        }),
      );
    }
    const modelChanged = model.id !== currentModelId;
    const generation = beginSelection(key);
    if (!modelChanged && selection.thinking === getThinkingLevel(key)) return true;
    const foreground = activeSessionKey() === key;
    if (!foreground) return write(key, modelChanged ? model : undefined, selection.thinking);
    if (!modelChanged) {
      if (!(await confirmThinkingSwitch(key, model, selection.thinking, generation))) return false;
      return write(key, undefined, selection.thinking);
    }
    const decision = await confirmModelSwitch(key, model, generation);
    if (decision === 'cancel') return false;
    if (decision === 'compact' && key !== null) return compactThenWrite(key, model, selection.thinking, generation);
    return write(key, model, selection.thinking);
  }

  return { setSelection };
}

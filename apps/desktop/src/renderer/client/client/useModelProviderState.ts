import type { ComposerDocumentSnapshot } from '../../editor/model';
import { buildPromptContent, buildPromptMetadata, skillArgsForSubmit } from '../lib/browserReferenceSubmission';
import { hasUnresolvedSessionReferences, resolveSessionReferences } from '../lib/sessionReferences';

import { computed, watch, type ComputedRef } from 'vue';
import { DaemonApiError, isSessionWriteConflictError } from '../../core/api';
import type { AddProviderInput, AppCatalogProvider, AppMessage, AppModel, AppProvider, AppProviderDetail, AppSession, DeleteProviderResult, FetchProviderModelsInput, FetchProviderModelsResult, ImportCatalogProviderInput, ImportCustomRegistryInput, KimiWebApi, ManagedQuotaResult, OAuthLoginStartResult, OAuthRegion, ProviderRefreshResult, QuotaResetCardActionOptions, QuotaResetCardEligibilityResult, QuotaResetCardsQuery, QuotaResetCardsResult, QuotaResetCardUseResult, ThinkingLevel, UpdateProviderInput } from '../../core/api';
import { fetchProviderModels as fetchProviderModelsWithApi, logError, logWarn, providerDisplayName } from '../../core/lib';
import { attachmentsToContent } from './attachmentsToContent';
import { newPromptId } from './promptId';
import {
  defaultThinkingLevelFor,
  levelDeclaredBy,
  markThinkingPending,
  thinkingLevelForModelSwitch,
  thinkingLevelFromConfig,
} from '../../core/lib';
import type { ActivityState } from '../../core/client/types';
import type { PromptAttachment } from './types';
import type { ChatGateVerdict } from '../lib/chatGate';
import { modelsStore } from '../stores/models';
import { hostsStore } from '../stores/hosts';
import type { AuthCheckResult } from '../stores/auth';
import { promptStore } from '../stores/prompt';
import { sessionAccessStore } from '../stores/sessionAccess';
import { sessionRuntimeStore } from '../stores/sessionRuntime';
import { createSendFailureNotifier } from './sendFailure';
import { clearPendingSessionResume, markSessionOccupied, registerPendingSessionResume } from './sessionOccupancy';
import { submitWithNetworkRetry } from './submitRetry';
import { getDeviceApi } from './api';
import { t } from './deps';
import { configStore } from '../stores/config';
import { modeStore } from '../stores/mode';
import { sessionsStore } from '../stores/sessions';

const PROFILE_PERSIST_FAILED = new Error('profile persist failed');

export interface PersistSessionProfilePatch {
  model?: string;
  permissionMode?: string;
  planMode?: boolean;
  swarmMode?: boolean;
  towerMode?: boolean;
  towerBase?: string;
  pluginDevMode?: boolean;
  goalObjective?: string;
  goalControl?: 'pause' | 'resume' | 'cancel';
  thinking?: string;
}

export interface UseModelProviderStateDeps {
  api: () => KimiWebApi;
  pushOperationFailure: (
    operation: string,
    err: unknown,
    opts?: { title?: string; message?: string; sessionId?: string },
  ) => void;
  persistSessionProfile: (
    patch: PersistSessionProfilePatch,
    sessionId?: string,
    preserveDraftThinking?: boolean,
  ) => Promise<boolean>;
  whenSessionProfileSettled: (sid: string) => Promise<boolean>;
  savePlanModeToStorage: () => void;
  saveTowerModeToStorage: () => void;
  activity: ComputedRef<ActivityState>;
  updateSession: (id: string, update: (session: AppSession) => AppSession) => void;
  loadConfig: () => Promise<'committed' | 'superseded' | 'failed'>;
  checkAuth: () => Promise<AuthCheckResult>;
  mapSendAuthFailure?: (err: unknown, sid?: string) => Promise<ChatGateVerdict | null>;
  clearRestoredDraftAfterResume?: (sessionId: string, snapshot: ComposerDocumentSnapshot) => void;
}

export function useModelProviderState(deps: UseModelProviderStateDeps) {
  const {
    api,
    pushOperationFailure,
    persistSessionProfile,
    whenSessionProfileSettled,
    savePlanModeToStorage,
    saveTowerModeToStorage,
    activity,
    updateSession,
    loadConfig,
    checkAuth,
    mapSendAuthFailure,
  } = deps;

  const pushSendFailure = createSendFailureNotifier({ pushOperationFailure, mapSendAuthFailure });

  const store = modelsStore();

  function modelById(modelId: string | null | undefined): AppModel | undefined {
    if (modelId === undefined || modelId === null || modelId.length === 0) return undefined;
    return (
      store.activeModels.find((m) => m.id === modelId) ??
      store.activeModels.find((m) => m.model === modelId)
    );
  }

  function canonicalModelId(modelId: string | null | undefined): string | undefined {
    return modelById(modelId)?.id ?? modelId ?? undefined;
  }

  function currentModelId(): string | undefined {
    const activeSession = sessionsStore().activeSessionId
      ? sessionsStore().sessions.find((s) => s.id === sessionsStore().activeSessionId)
      : undefined;
    const rawModel =
      activeSession === undefined
        ? store.draftModel ?? store.activeDefaultModel
        : sessionRuntimeStore().unavailableModelBySession?.[activeSession.id] !== undefined
          ? null
          : activeSession.model || store.activeDefaultModel;
    return canonicalModelId(rawModel);
  }

  function thinkingLevelForModelId(modelId: string | undefined): ThinkingLevel | undefined {
    if (modelId === undefined) return undefined;
    const model = modelById(modelId);
    return model === undefined ? undefined : defaultThinkingLevelFor(model);
  }

  function thinkingLevelForSession(
    sessionId: string | null | undefined,
    model: AppModel,
  ): ThinkingLevel {
    const sessionLevel =
      sessionId === null || sessionId === undefined
        ? undefined
        : modeStore().thinkingBySession[sessionId];
    if (sessionLevel !== undefined) {
      return levelDeclaredBy(model, sessionLevel) ? sessionLevel : defaultThinkingLevelFor(model);
    }
    return thinkingLevelFromConfig(configStore().config?.thinking, model) ?? defaultThinkingLevelFor(model);
  }

  function thinkingLevelForSessionId(
    sessionId: string | null | undefined,
    modelId: string | undefined,
  ): ThinkingLevel | undefined {
    if (modelId === undefined) return undefined;
    const model = modelById(modelId);
    return model === undefined ? undefined : thinkingLevelForSession(sessionId, model);
  }

  function resolveThinkingForPrompt(
    sessionId: string | null | undefined,
    modelId: string | undefined,
  ): ThinkingLevel | undefined {
    if (
      sessionId !== null &&
      sessionId !== undefined &&
      modeStore().thinkingBySession[sessionId] === undefined
    ) {
      return undefined;
    }
    return thinkingLevelForSessionId(sessionId, modelId) ?? modeStore().thinking;
  }

  function applyThinkingLevel(level: ThinkingLevel | undefined): ThinkingLevel | undefined {
    modeStore().thinking = level;
    const sid = sessionsStore().activeSessionId;
    if (level !== undefined && sid !== null && sid !== undefined) {
      modeStore().thinkingBySession = { ...modeStore().thinkingBySession, [sid]: level };
      markThinkingPending(modeStore(), sid);
    } else if (sid === null || sid === undefined) {
      modeStore().draftThinkingExplicit = level !== undefined;
    }
    return level;
  }

  function resolveActiveThinking(): void {
    const sid = sessionsStore().activeSessionId;
    const model = modelById(currentModelId());
    if (sid === null || sid === undefined) {
      if (modeStore().draftThinkingExplicit) {
        if (model === undefined) return;
        const draftThinking = modeStore().thinking;
        if (draftThinking !== undefined && levelDeclaredBy(model, draftThinking)) return;
        modeStore().draftThinkingExplicit = false;
      }
    } else if (modeStore().draftThinkingExplicit) {
      modeStore().draftThinkingExplicit = false;
    }
    if (model === undefined) return;
    modeStore().thinking = thinkingLevelForSession(sid, model);
  }

  watch(
    [
      () => sessionsStore().activeSessionId,
      () => currentModelId(),
      () => {
        const sid = sessionsStore().activeSessionId;
        return sid === null || sid === undefined ? undefined : modeStore().thinkingBySession[sid];
      },
      () => configStore().config?.thinking,
    ],
    resolveActiveThinking,
  );

  watch(
    () => store.activeModels,
    () => {
      const sid = sessionsStore().activeSessionId;
      if (sid !== null && sid !== undefined && modeStore().thinkingBySession[sid] !== undefined) {
        resolveActiveThinking();
      }
    },
  );

  async function loadModels(onError?: (error: unknown) => void): Promise<boolean> {
    try {
      store.setModels(await api().listModels());
      resolveActiveThinking();
      return true;
    } catch (err) {
      onError?.(err);
      pushOperationFailure('loadModels', err);
      return false;
    }
  }

  async function loadProviders(): Promise<void> {
    try {
      store.setProviders(await api().listProviders());
    } catch (err) {
      pushOperationFailure('loadProviders', err);
    }
  }

  function writeSessionModel(
    sid: string,
    modelId: string,
    nextThinking: ThinkingLevel | undefined,
    preserveDraftThinking = false,
  ): Promise<boolean> {
    if (sessionAccessStore().isReadOnly(sid)) return Promise.resolve(false);
    updateSession(sid, (s) => ({ ...s, model: modelId }));
    sessionRuntimeStore().markModelPending(sid);
    if (nextThinking !== undefined) {
      modeStore().thinkingBySession = { ...modeStore().thinkingBySession, [sid]: nextThinking };
      markThinkingPending(modeStore(), sid);
    }
    const persisted = preserveDraftThinking
      ? persistSessionProfile({ model: modelId, thinking: nextThinking }, sid, true)
      : persistSessionProfile({ model: modelId, thinking: nextThinking }, sid);
    void persisted.then((ok) => {
      if (!ok) return;
      const nextUnavailable = { ...sessionRuntimeStore().unavailableModelBySession };
      delete nextUnavailable[sid];
      sessionRuntimeStore().unavailableModelBySession = nextUnavailable;
    });
    return persisted;
  }

  async function setModel(modelId: string): Promise<boolean> {
    const sid = sessionsStore().activeSessionId;
    const targetModel = modelById(modelId);
    const targetModelId = canonicalModelId(modelId) ?? modelId;
    const previousModelId = currentModelId();
    const prevThinking = modeStore().thinking;
    const isSwitch = previousModelId !== targetModelId;
    const nextThinking = thinkingLevelForModelSwitch(targetModel, prevThinking, isSwitch);
    if (!sid) {
      store.setDraftModel(modelId);
      modeStore().thinking = nextThinking;
      if (isSwitch) modeStore().draftThinkingExplicit = targetModel !== undefined;
      store.noteRecentModel(targetModelId, previousModelId);
      return true;
    }
    if (nextThinking !== prevThinking) modeStore().thinking = nextThinking;
    const switched = await writeSessionModel(sid, modelId, nextThinking === prevThinking ? undefined : nextThinking);
    if (switched) store.noteRecentModel(targetModelId, previousModelId);
    return switched;
  }

  async function setSessionModel(sessionId: string, modelId: string, thinking?: ThinkingLevel): Promise<boolean> {
    const sessionEntry = sessionsStore().sessions.find((s) => s.id === sessionId);
    if (sessionEntry === undefined) return false;
    const targetModel = modelById(modelId);
    const targetModelId = canonicalModelId(modelId) ?? modelId;
    const previousModelId = canonicalModelId(sessionEntry.model || store.activeDefaultModel);
    const prevThinking = modeStore().thinkingBySession[sessionId];
    const isSwitch = previousModelId !== targetModelId;
    const nextThinking = thinking ?? thinkingLevelForModelSwitch(targetModel, prevThinking, isSwitch);
    const switched = await writeSessionModel(
      sessionId,
      modelId,
      nextThinking === prevThinking ? undefined : nextThinking,
    );
    if (switched) store.noteRecentModel(targetModelId, previousModelId);
    return switched;
  }

  function normalizeDraftSessionModel(sessionId: string, modelId: string): Promise<boolean> {
    return writeSessionModel(sessionId, modelId, modeStore().thinkingBySession[sessionId], true);
  }

  async function activateSkill(
    skillName: string,
    args?: string,
    attachments?: PromptAttachment[],
    sessionId?: string,
    opts?: { snapshot?: ComposerDocumentSnapshot; skillPath?: string },
  ): Promise<boolean> {
    const sid = sessionId ?? sessionsStore().activeSessionId;
    if (!sid) return false;
    clearPendingSessionResume(sid);
    if (sessionAccessStore().isReadOnly(sid)) return false;
    return runSkillActivation(
      sid,
      skillName,
      args,
      attachments,
      opts,
      newPromptId(),
      `msg_skill_opt_${Date.now().toString(36)}`,
    );
  }

  async function runSkillActivation(
    sid: string,
    skillName: string,
    args: string | undefined,
    attachments: PromptAttachment[] | undefined,
    opts: { snapshot?: ComposerDocumentSnapshot; skillPath?: string } | undefined,
    promptId: string,
    tempId: string,
  ): Promise<boolean> {
    const guarded = activity.value === 'idle' && !promptStore().inFlightBySession[sid];
    const registerResume = (): void => {
      registerPendingSessionResume(sid, () => {
        if (opts?.snapshot !== undefined) deps.clearRestoredDraftAfterResume?.(sid, opts.snapshot);
        void runSkillActivation(sid, skillName, args, attachments, opts, promptId, tempId);
      });
    };
    if (guarded) promptStore().setInFlight(sid, true);
    if (args !== undefined && hasUnresolvedSessionReferences(args)) await resolveSessionReferences(args);
    const snapshot = opts?.snapshot === undefined ? undefined : structuredClone(opts.snapshot);
    const activationArgs = skillArgsForSubmit(args, snapshot);

    if (guarded) {
      const optimisticMsg: AppMessage = {
        id: tempId,
        sessionId: sid,
        role: 'user',
        content: [
          { type: 'text', text: `/${skillName}${args ? ` ${args}` : ''}` },
          ...attachmentsToContent(attachments),
        ],
        createdAt: new Date().toISOString(),
        metadata: {
          ...(snapshot === undefined ? {} : { 'kimiWeb.composerSnapshot': snapshot }),
          'kimiWeb.optimisticUserMessage': true,
          'kimiWeb.promptId': promptId,
          origin: {
            kind: 'skill_activation',
            trigger: 'user-slash',
            skillName,
            skillPath: opts?.skillPath,
            skillArgs: activationArgs,
          },
        },
      };
      promptStore().addOptimisticMessage(sid, optimisticMsg);
    }

    try {
      if (modeStore().planArmedBySession[sid] ?? false) {
        const persisted = await persistSessionProfile({ planMode: true, towerMode: false }, sid);
        if (!persisted) throw PROFILE_PERSIST_FAILED;
        modeStore().planArmedBySession = { ...modeStore().planArmedBySession, [sid]: false };
        savePlanModeToStorage();
        modeStore().planModeBySession = { ...modeStore().planModeBySession, [sid]: true };
        modeStore().towerModeBySession = { ...modeStore().towerModeBySession, [sid]: false };
        saveTowerModeToStorage();
      }
      if (!(await whenSessionProfileSettled(sid))) throw PROFILE_PERSIST_FAILED;
      if (snapshot === undefined) {
        const parts = attachmentsToContent(attachments);
        await submitWithNetworkRetry(() => api().activateSkill(sid, skillName, activationArgs, parts, { skillPath: opts?.skillPath, promptId }));
      } else {
        const prompt = { text: '', attachments: attachments ?? [], snapshot };
        const parts = buildPromptContent(prompt);
        const metadata = buildPromptMetadata(prompt);
        await submitWithNetworkRetry(() => api().activateSkill(sid, skillName, activationArgs, parts, { metadata, skillPath: opts?.skillPath, promptId }));
      }
      return true;
    } catch (err) {
      if (guarded) promptStore().removeOptimisticMessage(sid, tempId);
      if (err === PROFILE_PERSIST_FAILED) {
        if (sessionAccessStore().isReadOnly(sid)) registerResume();
        return false;
      }
      if (isSessionWriteConflictError(err)) {
        markSessionOccupied(sid, err);
        registerResume();
        return false;
      }
      pushSendFailure('activateSkill', err, sid);
      return false;
    } finally {
      if (guarded) promptStore().setInFlight(sid, false);
    }
  }

  async function getProvider(id: string): Promise<AppProviderDetail> {
    return api().getProvider(id);
  }

  async function addProvider(input: AddProviderInput): Promise<string | null> {
    try {
      await api().addProvider(input);
      forgetRefreshFailures();
      await Promise.all([loadProviders(), loadModels(), loadConfig()]);
      await checkAuth();
      return null;
    } catch (err) {
      logError('[kimi-code] operation failed: addProvider', err);
      return err instanceof Error ? err.message : String(err);
    }
  }

  async function updateProvider(id: string, input: UpdateProviderInput): Promise<string | null> {
    try {
      await api().updateProvider(id, input);
      forgetRefreshFailures();
      await Promise.all([loadProviders(), loadModels(), loadConfig()]);
      await checkAuth();
      return null;
    } catch (err) {
      logError('[kimi-code] operation failed: updateProvider', err);
      return err instanceof Error ? err.message : String(err);
    }
  }

  async function deleteProvider(id: string): Promise<DeleteProviderResult | null> {
    try {
      const result = await api().deleteProvider(id);
      forgetRefreshFailures();
      await Promise.all([loadProviders(), loadModels(), loadConfig()]);
      await checkAuth();
      return result;
    } catch (err) {
      pushOperationFailure('deleteProvider', err);
      return null;
    }
  }

  const refreshFailureSignatures = new Map<string, string>();

  function forgetRefreshFailures(): void {
    refreshFailureSignatures.clear();
  }

  function notifyProviderRefreshFailures(
    operation: 'refreshProvider' | 'refreshAllProviders',
    result: ProviderRefreshResult,
    coveredProviderIds: readonly string[],
    hostId?: string,
  ): void {
    const keyFor = (providerId: string): string => `${hostId ?? ''}:${providerId}`;
    const failedByProvider = new Map(
      result.failed.map((failure) => [failure.provider, failure.reason]),
    );
    for (const id of coveredProviderIds) {
      if (!failedByProvider.has(id)) refreshFailureSignatures.delete(keyFor(id));
    }
    for (const [provider, reason] of failedByProvider) {
      const key = keyFor(provider);
      if (refreshFailureSignatures.get(key) === reason) continue;
      refreshFailureSignatures.set(key, reason);
      pushOperationFailure(operation, reason, {
        title: t('warnings.providerRefreshFailedTitle'),
        message: t('warnings.providerRefreshFailedMessage', {
          provider: providerDisplayName(provider, t, store.providers),
          reason,
        }),
      });
    }
  }

  async function refreshProvider(id: string): Promise<void> {
    try {
      const result = await api().refreshProvider(id);
      notifyProviderRefreshFailures('refreshProvider', result, [id]);
      await Promise.all([loadProviders(), loadModels(), loadConfig()]);
      await checkAuth();
    } catch (err) {
      pushOperationFailure('refreshProvider', err);
    }
  }

  async function refreshAllProviders(): Promise<void> {
    const hostId = store.activeHostId;
    if (hostId !== undefined) {
      if (hostsStore().hostFor(hostId)?.status !== 'ready') return;
      try {
        const result = await getDeviceApi(hostId).refreshAllProviders();
        notifyProviderRefreshFailures('refreshAllProviders', result, [
          ...result.changed.map((change) => change.providerId),
          ...result.unchanged,
          ...result.failed.map((failure) => failure.provider),
        ], hostId);
        await Promise.all([store.loadHostCatalog(hostId), hostsStore().loadAccount(hostId)]);
      } catch (err) {
        pushOperationFailure('refreshAllProviders', err);
      }
      return;
    }
    try {
      const result = await api().refreshAllProviders();
      notifyProviderRefreshFailures('refreshAllProviders', result, [
        ...result.changed.map((change) => change.providerId),
        ...result.unchanged,
        ...result.failed.map((failure) => failure.provider),
      ]);
      await Promise.all([loadProviders(), loadModels(), loadConfig()]);
      await checkAuth();
    } catch (err) {
      pushOperationFailure('refreshAllProviders', err);
    }
  }

  async function refreshOAuthProviderModels(): Promise<{
    ok: boolean;
    failed: ProviderRefreshResult['failed'];
    changed: ProviderRefreshResult['changed'];
  }> {
    try {
      const result = await api().refreshOAuthProviderModels();
      if (result.failed.length > 0) {
        return { ok: false, failed: result.failed, changed: result.changed };
      }
      const catalogOk = await loadModels();
      const configOk = (await loadConfig()) !== 'failed';
      const authResult = await checkAuth();
      return {
        ok: catalogOk && configOk && authResult === 'proceed',
        failed: result.failed,
        changed: result.changed,
      };
    } catch {
      return { ok: false, failed: [], changed: [] };
    }
  }

  async function loadCatalogProviders(): Promise<
    | { kind: 'ok'; items: AppCatalogProvider[] }
    | { kind: 'unsupported' }
    | { kind: 'error' }
  > {
    try {
      const items = await api().listCatalogProviders();
      return { kind: 'ok', items };
    } catch (err) {
      if (err instanceof DaemonApiError && err.code === undefined) {
        return { kind: 'unsupported' };
      }
      logError('[kimi-code] operation failed: loadCatalogProviders', err);
      return { kind: 'error' };
    }
  }

  async function importCatalogProvider(
    input: ImportCatalogProviderInput,
  ): Promise<string | null> {
    try {
      await api().importCatalogProvider(input);
      forgetRefreshFailures();
      await Promise.all([loadProviders(), loadModels(), loadConfig()]);
      await checkAuth();
      return null;
    } catch (err) {
      logError('[kimi-code] operation failed: importCatalogProvider', err);
      return err instanceof Error ? err.message : String(err);
    }
  }

  async function fetchProviderModels(
    input: FetchProviderModelsInput,
  ): Promise<FetchProviderModelsResult> {
    return fetchProviderModelsWithApi({ ...input, api: api() });
  }

  async function importCustomRegistry(
    input: ImportCustomRegistryInput,
  ): Promise<{ providers: AppProvider[]; modelsImported: number } | string> {
    try {
      const result = await api().importCustomRegistry(input);
      forgetRefreshFailures();
      await Promise.all([loadProviders(), loadModels(), loadConfig()]);
      await checkAuth();
      return result;
    } catch (err) {
      logError('[kimi-code] operation failed: importCustomRegistry', err);
      return err instanceof Error ? err.message : String(err);
    }
  }

  async function startOAuthLogin(region?: OAuthRegion): Promise<OAuthLoginStartResult | { error: string }> {
    try {
      return await api().startOAuthLogin(region);
    } catch (err) {
      return { error: err instanceof Error ? err.message : String(err) };
    }
  }

  async function getOAuthRegion(): Promise<OAuthRegion | null> {
    return api().getOAuthRegion();
  }

  async function pollOAuthLogin(): Promise<{
    flowId: string;
    status: 'pending' | 'authenticated' | 'denied' | 'expired' | 'cancelled';
    resolvedAt?: string;
    errorMessage?: string;
  } | null> {
    try {
      return await api().pollOAuthLogin();
    } catch (err) {
      logWarn('[kimi-code] pollOAuthLogin failed', err);
      return null;
    }
  }

  async function cancelOAuthLogin(): Promise<void> {
    try {
      await api().cancelOAuthLogin();
    } catch {}
  }

  async function getUsage(): Promise<ManagedQuotaResult> {
    try {
      return await api().getUsage();
    } catch (err) {
      return { kind: 'error', message: err instanceof Error ? err.message : String(err) };
    }
  }

  async function listQuotaResetCards(query?: QuotaResetCardsQuery): Promise<QuotaResetCardsResult> {
    try {
      return await api().listQuotaResetCards(query);
    } catch (err) {
      return { kind: 'error', message: err instanceof Error ? err.message : String(err) };
    }
  }

  async function getQuotaResetCardEligibility(
    cardId: string,
    options?: QuotaResetCardActionOptions,
  ): Promise<QuotaResetCardEligibilityResult> {
    try {
      return await api().getQuotaResetCardEligibility(cardId, options);
    } catch (err) {
      return { kind: 'error', message: err instanceof Error ? err.message : String(err) };
    }
  }

  async function useQuotaResetCard(
    cardId: string,
    options?: QuotaResetCardActionOptions,
  ): Promise<QuotaResetCardUseResult> {
    try {
      return await api().useQuotaResetCard(cardId, options);
    } catch (err) {
      return { kind: 'error', message: err instanceof Error ? err.message : String(err) };
    }
  }

  function setThinking(level: ThinkingLevel): void {
    const sid = sessionsStore().activeSessionId;
    if (sid && sessionAccessStore().isReadOnly(sid)) return;
    const next = applyThinkingLevel(level);
    void persistSessionProfile({ thinking: next });
  }

  return {
    models: computed(() => store.activeModels),
    recentModelIds: computed(() => store.recentModelIds),
    providers: computed(() => store.providers),
    draftModel: computed(() => store.draftModel),
    skillsBySession: computed(() => store.skillsBySession),
    skillsByWorkspace: computed(() => store.skillsByWorkspace),
    skillsFetchedBySession: computed(() => store.skillsFetchedBySession),
    skillsFetchedByWorkspace: computed(() => store.skillsFetchedByWorkspace),
    loadSkillsForSession: store.loadSkillsForSession,
    loadSkillsForWorkspace: store.loadSkillsForWorkspace,
    invalidateSkillsForSession: store.invalidateSkillsForSession,
    invalidateSkillsForWorkspace: store.invalidateSkillsForWorkspace,
    loadModels,
    loadProviders,
    setModel,
    setSessionModel,
    normalizeDraftSessionModel,
    thinkingLevelForModelId,
    thinkingLevelForSessionId,
    resolveThinkingForPrompt,
    activateSkill,
    addProvider,
    updateProvider,
    deleteProvider,
    getProvider,
    loadCatalogProviders,
    importCatalogProvider,
    importCustomRegistry,
    fetchProviderModels,
    refreshProvider,
    refreshAllProviders,
    refreshOAuthProviderModels,
    startOAuthLogin,
    pollOAuthLogin,
    cancelOAuthLogin,
    getOAuthRegion,
    getUsage,
    listQuotaResetCards,
    getQuotaResetCardEligibility,
    useQuotaResetCard,
    setThinking,
  };
}

export type UseModelProviderState = ReturnType<typeof useModelProviderState>;

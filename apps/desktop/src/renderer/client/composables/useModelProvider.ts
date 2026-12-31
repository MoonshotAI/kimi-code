import { computed, ref } from 'vue';
import { isDaemonApiError, MANAGED_KIMI_CODE_PROVIDER_ID } from '../../core/api';
import { getClientApi } from '../client/api';
import { useModelProviderState } from '../client/useModelProviderState';
import {
  AUTH_MODEL_NOT_RESOLVED_CODE,
  computeGateVerdict,
  mapDaemonAuthError,
  type ChatGateInput,
  type ChatGateVerdict,
} from '../lib/chatGate';
import { authStore } from '../stores/auth';
import { configStore } from '../stores/config';
import { modeStore } from '../stores/mode';
import { modelsStore } from '../stores/models';
import { sessionRuntimeStore } from '../stores/sessionRuntime';
import { sessionsStore } from '../stores/sessions';
import { useMainAgentState } from './useMainAgentState';
import { useSessionActivity } from './useSessionActivity';
import { useSessionHost } from './useSessionHost';
import { useSendDrafts } from './useSendDrafts';
import { useSessionProfile } from './useSessionProfile';
import { useWarningActions } from './useWarningActions';

function createModelProvider() {
  const { updateSession } = sessionsStore();
  const { pushOperationFailure } = useWarningActions();
  const { persistSessionProfile, whenSessionProfileSettled } = useSessionProfile();
  const { activity } = useSessionActivity();
  return useModelProviderState({
    api: getClientApi,
    pushOperationFailure,
    persistSessionProfile,
    whenSessionProfileSettled,
    savePlanModeToStorage: () => modeStore().savePlanModeToStorage(),
    saveTowerModeToStorage: () => modeStore().saveTowerModeToStorage(),
    activity,
    updateSession,
    loadConfig: () => configStore().loadConfig(),
    checkAuth: () => authStore().checkAuth(),
    mapSendAuthFailure: (err, sid) => useChatGate().mapSendAuthFailure(err, sid),
    clearRestoredDraftAfterResume: (sessionId, snapshot) => {
      if (sessionsStore().activeSessionId === sessionId) useSendDrafts().clearAfterDispatch(snapshot);
    },
  });
}

let sharedModelProvider: ReturnType<typeof createModelProvider> | undefined;

export function useModelProvider() {
  sharedModelProvider ??= createModelProvider();
  return sharedModelProvider;
}

export type EnsureChatReadyResult = ChatGateVerdict | 'server-auth-required';

function resolveGateChatModel(
  sessionModel: string | null | undefined,
  opts?: { includeDraft?: boolean },
): { chatModel: string | null; chatModelManaged: boolean } {
  const store = modelsStore();
  const chatModel = store.resolveSendModel(sessionModel, opts);
  const entry =
    chatModel === null
      ? undefined
      : store.activeModels.find((m) => m.id === chatModel || m.model === chatModel);
  return { chatModel, chatModelManaged: entry?.provider === MANAGED_KIMI_CODE_PROVIDER_ID };
}

function gateVerdictInput(): ChatGateInput {
  const activeSession = sessionsStore().activeSessionId
    ? sessionsStore().sessions.find((s) => s.id === sessionsStore().activeSessionId)
    : undefined;
  return {
    ...resolveGateChatModel(
      activeSession !== undefined && sessionRuntimeStore().unavailableModelBySession?.[activeSession.id] !== undefined ? null : activeSession?.model,
      { includeDraft: activeSession === undefined },
    ),
    modelsReady: modelsStore().modelsReady,
    hasModels: modelsStore().hasModels,
    signedIn: authStore().signedIn,
    loginRejected: authStore().loginRejected,
    isFree: authStore().isFree,
  };
}

function activeSessionModelUnknown(): boolean {
  const sid = sessionsStore().activeSessionId;
  if (sid === null || sid === undefined) return false;
  const row = sessionsStore().sessions.find((s) => s.id === sid);
  if (row === undefined || row.model !== '') return false;
  return sessionRuntimeStore().sessionStatusSettledBySession[sid] !== true;
}

function createChatGate() {
  const { chatHostId } = useSessionHost();
  const { whenSessionStatusSettled } = useMainAgentState();

  const chatGateVerdict = computed<ChatGateVerdict>(() => {
    if (chatHostId() !== undefined) return 'ok';
    const verdict = computeGateVerdict(gateVerdictInput());
    if (verdict === 'pick-model' && activeSessionModelUnknown()) return 'ok';
    return verdict;
  });

  const sendFailureVerdict = ref<{ verdict: ChatGateVerdict; sessionId?: string } | null>(null);
  let sendFailureMapGeneration = 0;
  let ensureChatReadyFlight: { sid: string | undefined; promise: Promise<EnsureChatReadyResult> } | null = null;

  async function reloadGateSources(): Promise<EnsureChatReadyResult | undefined> {
    const [authResult, catalogOk, configOutcome] = await Promise.all([
      authStore().checkAuth(),
      useModelProvider().loadModels(),
      configStore().loadConfig(),
    ]);
    if (authResult === 'retry' || !catalogOk || configOutcome === 'failed') return 'ok';
    if (authResult === 'server-auth-required') return 'server-auth-required';
    return undefined;
  }

  function ensureChatReady(): Promise<EnsureChatReadyResult> {
    const sid = sessionsStore().activeSessionId;
    if (ensureChatReadyFlight !== null && ensureChatReadyFlight.sid === sid) {
      return ensureChatReadyFlight.promise;
    }
    const promise = runEnsureChatReady();
    ensureChatReadyFlight = { sid, promise };
    return promise.finally(() => {
      if (ensureChatReadyFlight?.promise === promise) ensureChatReadyFlight = null;
    });
  }

  async function runEnsureChatReady(): Promise<EnsureChatReadyResult> {
    if (chatHostId() !== undefined) return 'ok';
    const pendingSid = sessionsStore().activeSessionId;
    const waitedForWorkspaceSwitch =
      authStore().switchingWorkspaceKey !== null && (await authStore().waitForWorkspaceSwitch());
    if (pendingSid !== null && pendingSid !== undefined) {
      const row = sessionsStore().sessions.find((s) => s.id === pendingSid);
      if (row !== undefined && row.model === '') await whenSessionStatusSettled(pendingSid);
    }
    const early = gateVerdictInput();
    if (!waitedForWorkspaceSwitch && early.chatModel !== null) {
      if (early.chatModelManaged && early.signedIn && authStore().managedMembership !== 'member') {
        await authStore().probeMembership();
      }
      const earlyVerdict = computeGateVerdict(gateVerdictInput());
      if (earlyVerdict === 'ok' || earlyVerdict === 'upgrade') return earlyVerdict;
    }
    const unresolved = await reloadGateSources();
    if (unresolved !== undefined) return unresolved;
    let verdict = computeGateVerdict(gateVerdictInput());
    if (verdict !== 'upgrade' && verdict !== 'configure-model') return verdict;
    await authStore().probeMembership();
    verdict = computeGateVerdict(gateVerdictInput());
    if (verdict !== 'configure-model') return verdict;
    const refreshed = await useModelProvider().refreshOAuthProviderModels();
    if (!refreshed.ok) return 'configure-model';
    return computeGateVerdict(gateVerdictInput());
  }

  async function ensureSideChatReady(sid: string): Promise<EnsureChatReadyResult> {
    if (chatHostId(sid) !== undefined) return 'ok';
    if (authStore().switchingWorkspaceKey !== null) {
      await authStore().waitForWorkspaceSwitch();
    }
    let verdict: EnsureChatReadyResult;
    if (sid === sessionsStore().activeSessionId) {
      verdict = await ensureChatReady();
    } else {
      const unresolved = await reloadGateSources();
      if (unresolved !== undefined) return unresolved;
      const input = gateVerdictInput();
      Object.assign(
        input,
        resolveGateChatModel(sessionsStore().sessions.find((s) => s.id === sid)?.model),
      );
      verdict = computeGateVerdict(input);
    }
    if (verdict !== 'ok' && verdict !== 'server-auth-required') {
      sendFailureMapGeneration += 1;
      sendFailureVerdict.value = { verdict, sessionId: sid };
    }
    return verdict;
  }

  function dismissSendFailureVerdict(): void {
    sendFailureVerdict.value = null;
  }

  async function mapSendAuthFailure(err: unknown, sid?: string): Promise<ChatGateVerdict | null> {
    if (chatHostId(sid) !== undefined) return null;
    const initial = mapDaemonAuthError(err, { hasModels: modelsStore().hasModels });
    if (initial === null) return null;
    const generation = ++sendFailureMapGeneration;
    let verdict = initial;
    if (isDaemonApiError(err) && err.code === AUTH_MODEL_NOT_RESOLVED_CODE) {
      const catalogOk = await useModelProvider().loadModels();
      const configOk = (await configStore().loadConfig()) !== 'failed';
      const authResult = await authStore().checkAuth();
      if (catalogOk && !modelsStore().hasModels) {
        verdict = 'configure-model';
      } else if (catalogOk && configOk && authResult === 'proceed') {
        const input = gateVerdictInput();
        if (sid !== undefined && sid !== sessionsStore().activeSessionId) {
          Object.assign(
            input,
            resolveGateChatModel(sessionsStore().sessions.find((s) => s.id === sid)?.model),
          );
        }
        verdict = computeGateVerdict(input);
      }
    }
    if (generation === sendFailureMapGeneration) {
      sendFailureVerdict.value = sid === undefined ? { verdict } : { verdict, sessionId: sid };
    }
    return verdict;
  }

  return {
    chatGateVerdict,
    ensureChatReady,
    ensureSideChatReady,
    sendFailureVerdict,
    dismissSendFailureVerdict,
    mapSendAuthFailure,
  };
}

let sharedChatGate: ReturnType<typeof createChatGate> | undefined;

export function useChatGate() {
  sharedChatGate ??= createChatGate();
  return sharedChatGate;
}

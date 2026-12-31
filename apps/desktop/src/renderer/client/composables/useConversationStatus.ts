import { computed } from 'vue';
import type { ConversationStatus } from '../../core/client/types';
import { filesStore } from '../stores/files';
import { modelsStore } from '../stores/models';
import { sessionRuntimeStore } from '../stores/sessionRuntime';
import { sessionsStore } from '../stores/sessions';
import { useModelProvider } from './useModelProvider';
import { useSessionPermission } from './useSessionPermission';

function createConversationStatus() {
  const { models } = useModelProvider();
  const { activePermission } = useSessionPermission();

  const gitInfo = computed<{ branch: string; ahead: number; behind: number } | null>(() => {
    const sid = sessionsStore().activeSessionId;
    if (!sid) return null;
    const gs = filesStore().gitStatusBySession[sid];
    if (!gs) return null;
    return { branch: gs.branch, ahead: gs.ahead, behind: gs.behind };
  });

  const changes = computed<{ path: string; status: string }[]>(() => {
    const sid = sessionsStore().activeSessionId;
    if (!sid) return [];
    const gs = filesStore().gitStatusBySession[sid];
    if (!gs) return [];
    return Object.entries(gs.entries)
      .map(([path, status]) => ({ path, status }))
      .toSorted((a, b) => a.path.localeCompare(b.path));
  });

  const status = computed<ConversationStatus>(() => {
    const activeSession = sessionsStore().sessions.find((s) => s.id === sessionsStore().activeSessionId);
    const branch =
      gitInfo.value?.branch ??
      (activeSession ? activeSession.cwd.split('/').pop() ?? activeSession.cwd : 'main');
    const unavailable = activeSession !== undefined && sessionRuntimeStore().unavailableModelBySession?.[activeSession.id] !== undefined;
    const rawModel = unavailable ? '—' : modelsStore().resolveSendModel(activeSession?.model, { includeDraft: activeSession === undefined }) ?? '—';

    const matched =
      models.value.find((m) => m.id === rawModel) ??
      models.value.find((m) => m.model === rawModel);
    const providerId =
      matched?.provider ||
      (rawModel !== '—' && rawModel.includes('/') ? rawModel.slice(0, rawModel.indexOf('/')) : '');
    const matchedProvider = providerId
      ? modelsStore().activeProviders.find((p) => p.id === providerId)
      : undefined;
    const displayModel =
      matched?.displayName ||
      matched?.model ||
      (rawModel.includes('/') ? rawModel.split('/').pop()! : rawModel);

    return {
      model: displayModel,
      modelId: matched?.id ?? rawModel,
      ctxUsed: activeSession?.usage.contextTokens ?? 0,
      ctxMax: activeSession?.usage.contextLimit ?? 0,
      nativeContext: matchedProvider?.type === 'agent' ? true : undefined,
      permission: activePermission.value,
      branch,
      cwd: activeSession?.cwd ?? '',
      isGitRepo: gitInfo.value !== null,
    };
  });

  return { gitInfo, changes, status };
}

let sharedStatus: ReturnType<typeof createConversationStatus> | undefined;

export function useConversationStatus() {
  sharedStatus ??= createConversationStatus();
  return sharedStatus;
}

import { computed, watch } from 'vue';
import type { ReadRequestOptions } from '@moonshot-ai/app-core/api';
import { t } from '../client/deps';
import { sessionReadScope, workspaceReadScope } from '../client/observationScope';
import { sessionsStore } from '../stores/sessions';
import { workspacesStore } from '../stores/workspaces';
import { useModelProvider } from './useModelProvider';
import { useWorkspaceTrustActions } from './useWorkspaceTrustActions';
import { useWorkspaceViews } from './useWorkspaceViews';

function createWorkspaceTrustState() {
  const { activeWorkspaceId } = useWorkspaceViews();
  const {
    ensureWorkspaceTrust: requestWorkspaceTrust,
    trustWorkspace: grantWorkspaceTrust,
  } = useWorkspaceTrustActions(t);

  const activeWorkspaceTrust = computed<boolean | undefined>(() => {
    const store = workspacesStore();
    const id = activeWorkspaceId.value;
    if (!id || !Object.prototype.hasOwnProperty.call(store.trustByWorkspaceId, id)) return undefined;
    return store.trustByWorkspaceId[id];
  });

  const activeWorkspaceTrustError = computed(() => {
    const store = workspacesStore();
    const id = activeWorkspaceId.value;
    return id === null ? undefined : store.trustErrorByWorkspaceId[id];
  });

  const activeWorkspaceTrustLoading = computed<boolean>(() => {
    const store = workspacesStore();
    const id = activeWorkspaceId.value;
    return id !== null && store.trustLoadingByWorkspaceId[id] === true;
  });

  async function ensureWorkspaceTrust(id: string, options?: ReadRequestOptions) {
    const result = await requestWorkspaceTrust(id, options);
    if (
      result.status === 'success' &&
      result.trusted &&
      activeWorkspaceId.value === id &&
      options?.signal?.aborted !== true
    ) {
      const { skillsByWorkspace, loadSkillsForWorkspace } = useModelProvider();
      if (!Object.prototype.hasOwnProperty.call(skillsByWorkspace.value, id)) void loadSkillsForWorkspace(id, options);
    }
    return result;
  }

  async function trustWorkspace(id: string) {
    const result = await grantWorkspaceTrust(id);
    if (result.status === 'success' && result.trusted) {
      const { skillsBySession, loadSkillsForWorkspace, loadSkillsForSession } = useModelProvider();
      void loadSkillsForWorkspace(id);
      const sid = sessionsStore().activeSessionId;
      const session = sessionsStore().sessions.find((candidate) => candidate.id === sid);
      if (
        sid !== undefined &&
        session !== undefined &&
        workspacesStore().sessionBelongsToWorkspace(session, id) &&
        !Object.prototype.hasOwnProperty.call(skillsBySession.value, sid)
      ) {
        void loadSkillsForSession(sid, sessionReadScope.options(sid));
      }
    }
    return result;
  }

  function observeWorkspace(id: string | null): void {
    workspaceReadScope.activate(id ?? undefined);
    if (!id) return;
    void ensureWorkspaceTrust(id, workspaceReadScope.options(id));
  }

  function observeActiveWorkspace(): () => void {
    return watch(activeWorkspaceId, observeWorkspace, { immediate: true });
  }

  return {
    activeWorkspaceTrust,
    activeWorkspaceTrustError,
    activeWorkspaceTrustLoading,
    ensureWorkspaceTrust,
    trustWorkspace,
    observeWorkspace,
    observeActiveWorkspace,
  };
}

let sharedTrustState: ReturnType<typeof createWorkspaceTrustState> | undefined;

export function useWorkspaceTrustState() {
  sharedTrustState ??= createWorkspaceTrustState();
  return sharedTrustState;
}

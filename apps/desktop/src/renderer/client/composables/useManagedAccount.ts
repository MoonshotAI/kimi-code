import {
  isBusinessMembershipRevokedCode,
  MANAGED_KIMI_CODE_PROVIDER_ID,
  type ManagedWorkspaceTarget,
} from '../../core/api';
import { t } from '../client/deps';
import { authStore } from '../stores/auth';
import { modelsStore } from '../stores/models';
import { promptStore } from '../stores/prompt';
import { sessionsStore } from '../stores/sessions';
import { useConversations } from './useConversations';
import { useMainConversation } from './useMainConversation';
import { useModelProvider } from './useModelProvider';
import { useSessionHost } from './useSessionHost';

export function useManagedAccount() {
  const { isLocalManagedSession } = useSessionHost();
  const { hasPendingLocalWork } = useConversations();
  const { mainTurnRunning } = useMainConversation();
  const { getUsage: readUsage } = useModelProvider();

  function hasActiveLocalManagedWork(): boolean {
    if (!authStore().signedIn) return false;
    if (promptStore().isStartingFirstPrompt) {
      const defaultModel = modelsStore().defaultModel;
      const entry = defaultModel
        ? modelsStore().models.find((m) => m.id === defaultModel || m.model === defaultModel)
        : undefined;
      if (entry?.provider === MANAGED_KIMI_CODE_PROVIDER_ID) return true;
    }
    for (const session of sessionsStore().sessions) {
      if (!isLocalManagedSession(session.id)) continue;
      if (session.busy || mainTurnRunning(session.id) || hasPendingLocalWork(session.id)) {
        return true;
      }
    }
    return false;
  }

  async function switchManagedWorkspace(target: ManagedWorkspaceTarget, displayName?: string) {
    if (hasActiveLocalManagedWork()) {
      return { ok: false as const, message: t('account.switchBusyMessage') };
    }
    return authStore().switchManagedWorkspace(target, displayName);
  }

  async function getUsage() {
    const result = await readUsage();
    if (
      result.kind === 'error' &&
      isBusinessMembershipRevokedCode(result.errorCode) &&
      authStore().signedIn
    ) {
      void authStore().handleBusinessMembershipRevoked();
    }
    return result;
  }

  return { switchManagedWorkspace, getUsage };
}

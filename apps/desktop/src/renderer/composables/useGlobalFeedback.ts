import { storeToRefs } from 'pinia';
import { computed, provide, ref, watch, type Ref } from 'vue';
import { getDeviceApi } from '../client/client';
import { useActiveSession, useAppDialogs, useMainTranscript, useWorkspaceViews } from '../client/composables';
import { authStore, hostsStore, sessionShellStore, sessionsStore } from '../client/stores';
import { track } from '../lib/track';
import { DesktopFeedbackKey, useDesktopFeedback, type GlobalFeedbackTarget } from './useDesktopFeedback';

export function useGlobalFeedback() {
  const { activeSessionId } = useActiveSession();
  const { visibleWorkspace } = useWorkspaceViews();
  const { turns } = useMainTranscript();
  const { openLogin } = useAppDialogs();
  const { mainView } = storeToRefs(sessionShellStore());
  const { signedIn, managedUserInfo } = storeToRefs(authStore());

  const globalFeedbackTarget = ref<GlobalFeedbackTarget | null>(null);

  function feedbackSessionHost(sessionId: string): string | undefined {
    const session = sessionsStore().sessions.find(entry => entry.id === sessionId);
    if (session !== undefined) return session.hostId;
    return sessionId === activeSessionId.value ? visibleWorkspace.value?.hostId : undefined;
  }

  function supportsSessionFeedback(sessionId: string | null | undefined): boolean {
    if (!sessionId) return false;
    return hostsStore().supportsFeedback(feedbackSessionHost(sessionId));
  }

  const supportsReplyFeedback = computed(() => supportsSessionFeedback(activeSessionId.value));
  const supportsSessionUpload = computed(() => supportsSessionFeedback(globalFeedbackTarget.value?.sessionId));

  const desktopFeedback = useDesktopFeedback({
    signedIn: () => signedIn.value,
    accountId: () => managedUserInfo.value?.userId,
    openLogin,
    sessionHost: feedbackSessionHost,
    hostAccounts: () => hostsStore().accounts,
    hostUserId: async (hostId) => {
      const account = await getDeviceApi(hostId).getUserInfo();
      return account.kind === 'ok' ? account.userInfo.userId : undefined;
    },
    openHostLogin: (hostId) => hostsStore().openLogin(hostId),
  });
  provide(DesktopFeedbackKey, desktopFeedback);
  watch(desktopFeedback.accountEpoch, () => { globalFeedbackTarget.value = null; }, { flush: 'sync' });

  function openGlobalFeedback(source: GlobalFeedbackTarget['source']): void {
    if (globalFeedbackTarget.value !== null) return;
    if (!desktopFeedback.requireLogin()) {
      track('global_feedback_dialog', { action: 'blocked', source, host_kind: 'none' });
      return;
    }
    desktopFeedback.closePopover(undefined, 'opened_dialog');
    const hasConversation = mainView.value === 'chat' && turns.value.some((turn) => turn.role === 'user');
    globalFeedbackTarget.value = {
      source,
      sessionId: hasConversation ? activeSessionId.value ?? undefined : undefined,
    };
  }

  function closeGlobalFeedback(): void {
    globalFeedbackTarget.value = null;
  }

  function closeReplyPopoverOnNavigation(anyOverlayOpen: Readonly<Ref<boolean>>): void {
    watch([activeSessionId, mainView, signedIn, anyOverlayOpen], () => {
      if (!signedIn.value) return;
      desktopFeedback.closePopover(undefined, anyOverlayOpen.value ? 'opened_dialog' : mainView.value !== 'chat' ? 'left_chat' : 'switched_session');
    });
  }

  return {
    desktopFeedback,
    globalFeedbackTarget,
    supportsReplyFeedback,
    supportsSessionUpload,
    openGlobalFeedback,
    closeGlobalFeedback,
    closeReplyPopoverOnNavigation,
  };
}

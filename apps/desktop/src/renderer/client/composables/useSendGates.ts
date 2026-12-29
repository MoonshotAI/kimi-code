import { storeToRefs } from 'pinia';
import { watch } from 'vue';
import { openUpgrade } from '../../core/lib';
import { t } from '../client/deps';
import type { ChatGateVerdict } from '../lib/chatGate';
import { authStore } from '../stores/auth';
import { sendFlowHost, type SendFlowHost } from './sendFlowHost';
import { useActiveSession } from './useActiveSession';
import { useConfirmDialog } from './useConfirmDialog';
import { useChatGate } from './useModelProvider';
import { useSendDrafts, type SendDraft, type SendDrafts } from './useSendDrafts';
import { useWorkspaceTrust } from './useWorkspaceTrust';
import { useWorkspaceViews } from './useWorkspaceViews';

export interface SendGatesDeps {
  host: () => Pick<SendFlowHost, 'openLogin' | 'openModelPicker' | 'openProviderSettings' | 'openWorkspaceDialog'>;
  drafts: SendDrafts;
  chatGate: Pick<ReturnType<typeof useChatGate>, 'ensureChatReady' | 'sendFailureVerdict' | 'dismissSendFailureVerdict'>;
  gateSubmitForTrust: () => boolean;
}

export function createSendGates({ host, drafts, chatGate, gateSubmitForTrust }: SendGatesDeps) {
  const { activeSessionId } = useActiveSession();
  const { activeWorkspaceId } = useWorkspaceViews();
  const { signedIn, loginRejected, loginRejectedNotice } = storeToRefs(authStore());
  const { confirm, isConfirmOpen } = useConfirmDialog();
  const { ensureChatReady, sendFailureVerdict, dismissSendFailureVerdict } = chatGate;

  async function actOnGateVerdict(verdict: ChatGateVerdict, restore?: () => void, targetSid?: string): Promise<void> {
    if (verdict === 'ok') return;
    const copy =
      verdict === 'login'
        ? loginRejected.value
          ? { title: t('login.rejectedTitle'), message: t('login.rejectedMessage'), confirmLabel: t('login.relogin') }
          : { title: t('login.requiredTitle'), message: t('login.requiredMessage'), confirmLabel: t('login.goToLogin') }
        : verdict === 'upgrade'
          ? { title: t('login.upgradeRequiredTitle'), message: t('login.upgradeRequiredMessage'), confirmLabel: t('login.upgradeNow') }
          : verdict === 'pick-model'
            ? { title: t('login.pickModelTitle'), message: t('login.pickModelMessage'), confirmLabel: t('login.pickModelAction') }
            : {
                title: t('login.configureModelsTitle'),
                message: signedIn.value ? t('login.configureModelsMessage') : t('login.configureModelsGenericMessage'),
                confirmLabel: t('login.configureModelsAction'),
              };
    const confirmed = await confirm({ ...copy, variant: 'primary' });
    restore?.();
    if (!confirmed) return;
    if (verdict === 'login') host().openLogin();
    else if (verdict === 'upgrade') openUpgrade();
    else if (verdict === 'pick-model') host().openModelPicker(targetSid);
    else host().openProviderSettings();
  }

  function watchSendFailures(): void {
    watch([sendFailureVerdict, isConfirmOpen], ([payload, confirmOpen]) => {
      if (payload === null || payload.verdict === 'ok') return;
      if (confirmOpen) return;
      dismissSendFailureVerdict();
      void actOnGateVerdict(payload.verdict, undefined, payload.sessionId);
    });
  }

  function watchLoginRejected(): void {
    watch(
      [loginRejectedNotice, isConfirmOpen],
      async ([pending, confirmOpen]) => {
        if (!pending || confirmOpen) return;
        authStore().dismissLoginRejectedNotice();
        const confirmed = await confirm({
          title: t('login.rejectedTitle'),
          message: t('login.rejectedMessage'),
          confirmLabel: t('login.relogin'),
          variant: 'primary',
        });
        if (confirmed) host().openLogin();
      },
      { immediate: true },
    );
  }

  async function passChatGate(): Promise<boolean> {
    const verdict = await ensureChatReady();
    if (verdict === 'ok') return true;
    if (verdict !== 'server-auth-required') await actOnGateVerdict(verdict);
    return false;
  }

  async function passAuthGate(draft: SendDraft, preserveDraft = false): Promise<boolean> {
    const originSid = activeSessionId.value;
    const verdict = await ensureChatReady();
    if (verdict === 'ok') return true;
    if (verdict === 'server-auth-required') {
      if (!preserveDraft) drafts.restoreAtOrigin(originSid, draft);
      return false;
    }
    await actOnGateVerdict(verdict, preserveDraft ? undefined : () => drafts.restoreAtOrigin(originSid, draft));
    return false;
  }

  function confirmAddWorkspace(): Promise<boolean> {
    return confirm({
      title: t('workspace.requiredTitle'),
      message: t('workspace.requiredMessage'),
      confirmLabel: t('conversation.addWorkspace'),
      variant: 'primary',
    });
  }

  async function passWorkspaceGate(draft: SendDraft, preserveDraft: boolean): Promise<boolean> {
    if (activeSessionId.value || activeWorkspaceId.value) return true;
    const pick = await confirmAddWorkspace();
    if (!preserveDraft) drafts.loadIntoComposer(draft);
    if (pick) host().openWorkspaceDialog();
    return false;
  }

  async function passCommandGates(draft: SendDraft, preserveDraft = false): Promise<boolean> {
    const originSid = activeSessionId.value;
    const originWsId = activeWorkspaceId.value;
    if (!(await passAuthGate(draft, preserveDraft))) return false;
    if (!(await passWorkspaceGate(draft, preserveDraft))) return false;
    if (activeSessionId.value !== originSid || activeWorkspaceId.value !== originWsId) {
      if (!preserveDraft) drafts.restoreAtOrigin(originSid, draft);
      return false;
    }
    if (!gateSubmitForTrust()) {
      if (!preserveDraft) drafts.restoreAtOrigin(originSid, draft);
      return false;
    }
    return true;
  }

  return { watchSendFailures, watchLoginRejected, passChatGate, passAuthGate, passCommandGates, confirmAddWorkspace };
}

export type SendGates = ReturnType<typeof createSendGates>;

let sharedGates: SendGates | undefined;

export function useSendGates(): SendGates {
  sharedGates ??= createSendGates({
    host: sendFlowHost,
    drafts: useSendDrafts(),
    chatGate: useChatGate(),
    gateSubmitForTrust: () => useWorkspaceTrust().gateSubmitForTrust(),
  });
  return sharedGates;
}

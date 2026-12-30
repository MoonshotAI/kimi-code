import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { effectScope, nextTick, ref } from 'vue';

import { useConfirmDialog } from '../../../src/renderer/client/composables/useConfirmDialog';
import type { SendDrafts } from '../../../src/renderer/client/composables/useSendDrafts';
import { createSendGates } from '../../../src/renderer/client/composables/useSendGates';
import type { ChatGateVerdict } from '../../../src/renderer/client/client';
import { authStore } from '../../../src/renderer/client/stores/auth';
import { sessionsStore } from '../../../src/renderer/client/stores/sessions';
import { workspacesStore } from '../../../src/renderer/client/stores/workspaces';

const draft = { text: '/goal ship it', attachments: [], restoreText: 'ship it' };

function setup() {
  const calls: string[] = [];
  const drafts: SendDrafts = {
    currentGeneration: () => 0,
    nextGeneration: () => 1,
    loadIntoComposer: vi.fn(() => { calls.push('load'); }),
    clearAfterDispatch: vi.fn(),
    restoreAtOrigin: vi.fn(() => { calls.push('restore'); }),
    restoreUnsent: vi.fn(),
  };
  const host = {
    openLogin: vi.fn(() => { calls.push('login'); }),
    openModelPicker: vi.fn(),
    openProviderSettings: vi.fn(),
    openWorkspaceDialog: vi.fn(() => { calls.push('workspace'); }),
  };
  const sendFailureVerdict = ref<{ verdict: ChatGateVerdict; sessionId?: string } | null>(null);
  const chatGate = {
    ensureChatReady: vi.fn(async (): Promise<ChatGateVerdict | 'server-auth-required'> => 'ok'),
    sendFailureVerdict,
    dismissSendFailureVerdict: vi.fn(() => { sendFailureVerdict.value = null; }),
  };
  const gateSubmitForTrust = vi.fn(() => true);
  const gates = createSendGates({ host: () => host, drafts, chatGate, gateSubmitForTrust });
  return { calls, drafts, host, chatGate, gateSubmitForTrust, gates };
}

async function answer(confirmed: boolean): Promise<void> {
  await vi.waitFor(() => expect(useConfirmDialog().current.value).not.toBeNull());
  useConfirmDialog().settle(confirmed);
}

beforeEach(() => {
  sessionsStore().setActiveSessionId('s1');
});

afterEach(() => {
  if (useConfirmDialog().current.value) useConfirmDialog().settle(false);
  authStore().resetAuth();
  sessionsStore().setActiveSessionId(undefined);
  workspacesStore().activeWorkspaceId = null;
});

describe('createSendGates', () => {
  it('passes a command through when chat, workspace and trust are ready', async () => {
    const { gates, drafts } = setup();

    await expect(gates.passCommandGates(draft)).resolves.toBe(true);

    expect(drafts.restoreAtOrigin).not.toHaveBeenCalled();
    expect(drafts.loadIntoComposer).not.toHaveBeenCalled();
  });

  it('puts the draft back before opening login', async () => {
    const { gates, chatGate, calls, drafts } = setup();
    chatGate.ensureChatReady.mockResolvedValue('login');

    const passed = gates.passAuthGate(draft);
    await answer(true);

    await expect(passed).resolves.toBe(false);
    expect(calls).toEqual(['restore', 'login']);
    expect(drafts.restoreAtOrigin).toHaveBeenCalledWith('s1', draft);
  });

  it('puts the draft back without a dialog when the server asks for auth', async () => {
    const { gates, chatGate, calls } = setup();
    chatGate.ensureChatReady.mockResolvedValue('server-auth-required');

    await expect(gates.passAuthGate(draft)).resolves.toBe(false);

    expect(calls).toEqual(['restore']);
    expect(useConfirmDialog().current.value).toBeNull();
  });

  it('leaves the composer alone when the command preserves the draft', async () => {
    const { gates, chatGate, calls } = setup();
    chatGate.ensureChatReady.mockResolvedValue('server-auth-required');

    await expect(gates.passCommandGates(draft, true)).resolves.toBe(false);

    expect(calls).toEqual([]);
  });

  it('asks for a workspace when a command has neither a session nor a workspace', async () => {
    sessionsStore().setActiveSessionId(undefined);
    const { gates, calls } = setup();

    const passed = gates.passCommandGates(draft);
    await answer(true);

    await expect(passed).resolves.toBe(false);
    expect(calls).toEqual(['load', 'workspace']);
  });

  it('returns the draft to its own session when the user switches during the check', async () => {
    const { gates, chatGate, drafts, gateSubmitForTrust } = setup();
    chatGate.ensureChatReady.mockImplementation(async () => {
      sessionsStore().setActiveSessionId('s2');
      return 'ok';
    });

    await expect(gates.passCommandGates(draft)).resolves.toBe(false);

    expect(drafts.restoreAtOrigin).toHaveBeenCalledExactlyOnceWith('s1', draft);
    expect(gateSubmitForTrust).not.toHaveBeenCalled();
  });

  it('returns the draft when the workspace is not trusted', async () => {
    const { gates, drafts, gateSubmitForTrust } = setup();
    gateSubmitForTrust.mockReturnValue(false);

    await expect(gates.passCommandGates(draft)).resolves.toBe(false);

    expect(drafts.restoreAtOrigin).toHaveBeenCalledExactlyOnceWith('s1', draft);
  });

  it('reports a failed send once and opens the model picker for that session', async () => {
    const { gates, chatGate, host } = setup();
    const scope = effectScope();
    scope.run(() => gates.watchSendFailures());

    chatGate.sendFailureVerdict.value = { verdict: 'pick-model', sessionId: 's9' };
    await nextTick();
    expect(chatGate.dismissSendFailureVerdict).toHaveBeenCalledOnce();
    await answer(true);

    await vi.waitFor(() => expect(host.openModelPicker).toHaveBeenCalledExactlyOnceWith('s9'));
    scope.stop();
  });

  it('asks to sign in again when the gate stops a send after the login was rejected', async () => {
    const { gates, chatGate, host } = setup();
    authStore().managedProviderStatus = 'revoked';
    chatGate.ensureChatReady.mockResolvedValue('login');

    const passed = gates.passChatGate();
    await vi.waitFor(() =>
      expect(useConfirmDialog().current.value).toMatchObject({
        title: 'login.rejectedTitle',
        message: 'login.rejectedMessage',
        confirmLabel: 'login.relogin',
      }),
    );
    useConfirmDialog().settle(true);

    await expect(passed).resolves.toBe(false);
    expect(host.openLogin).toHaveBeenCalledOnce();
  });

  it('prompts once to sign in again when the login is found rejected', async () => {
    const { gates, host } = setup();
    const scope = effectScope();
    scope.run(() => gates.watchLoginRejected());

    authStore().loginRejectedNotice = true;
    await vi.waitFor(() =>
      expect(useConfirmDialog().current.value).toMatchObject({
        title: 'login.rejectedTitle',
        confirmLabel: 'login.relogin',
      }),
    );
    expect(authStore().loginRejectedNotice).toBe(false);
    useConfirmDialog().settle(true);

    await vi.waitFor(() => expect(host.openLogin).toHaveBeenCalledOnce());
    await nextTick();
    expect(useConfirmDialog().current.value).toBeNull();
    scope.stop();
  });

  it('does not open login when the sign-in-again prompt is dismissed', async () => {
    const { gates, host } = setup();
    const scope = effectScope();
    scope.run(() => gates.watchLoginRejected());

    authStore().loginRejectedNotice = true;
    await answer(false);
    await nextTick();

    expect(host.openLogin).not.toHaveBeenCalled();
    scope.stop();
  });

  it('holds a failed send until the dialog already on screen closes', async () => {
    const { gates, chatGate, host } = setup();
    const scope = effectScope();
    scope.run(() => gates.watchSendFailures());
    const other = useConfirmDialog().confirm({ title: 'other', message: 'other' });

    chatGate.sendFailureVerdict.value = { verdict: 'configure-model' };
    await nextTick();
    expect(chatGate.dismissSendFailureVerdict).not.toHaveBeenCalled();

    useConfirmDialog().settle(false);
    await other;
    await vi.waitFor(() => expect(chatGate.dismissSendFailureVerdict).toHaveBeenCalledOnce());
    await answer(true);
    await vi.waitFor(() => expect(host.openProviderSettings).toHaveBeenCalledOnce());
    scope.stop();
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { effectScope, nextTick, ref, type EffectScope } from 'vue';
import type { WorkspaceTrustError } from '../../../src/renderer/client/stores/workspaces';
import { useWorkspaceTrust } from '../../../src/renderer/client/composables/useWorkspaceTrust';
import { showOnlyWorkspace } from '../../../src/renderer/client/testing/workspaceViews';

const trustState = {
  activeWorkspaceTrust: ref<boolean | undefined>(undefined),
  activeWorkspaceTrustError: ref<WorkspaceTrustError | undefined>(undefined),
  activeWorkspaceTrustLoading: ref(false),
  ensureWorkspaceTrust: vi.fn(),
  trustWorkspace: vi.fn(),
};

vi.mock('../../../src/renderer/client/composables/useWorkspaceTrustState', () => ({ useWorkspaceTrustState: () => trustState }));
vi.mock('../../../src/renderer/client/client/deps', () => ({ t: (key: string) => key }));

function failure(operation: 'read' | 'write', message: string): WorkspaceTrustError {
  return {
    operation,
    message,
    originalError: new Error(message),
    code: 50001,
    requestId: `req-${operation}`,
  };
}

describe('useWorkspaceTrust', () => {
  let scope: EffectScope;
  let trust: ReturnType<typeof useWorkspaceTrust>;

  beforeEach(() => {
    vi.resetAllMocks();
    showOnlyWorkspace('ws/1');
    trustState.activeWorkspaceTrust.value = undefined;
    trustState.activeWorkspaceTrustError.value = undefined;
    trustState.activeWorkspaceTrustLoading.value = false;
    scope = effectScope();
    trust = scope.run(() => useWorkspaceTrust())!;
  });

  afterEach(async () => {
    showOnlyWorkspace(null);
    await nextTick();
    scope.stop();
  });

  it('reports pending trust only until the active workspace has a result', () => {
    expect(trust.trustReadPending.value).toBe(true);
    trustState.activeWorkspaceTrustLoading.value = true;
    expect(trust.trustReadPending.value).toBe(true);

    trustState.activeWorkspaceTrust.value = true;
    expect(trust.trustReadPending.value).toBe(false);

    showOnlyWorkspace('ws/2');
    trustState.activeWorkspaceTrust.value = undefined;
    expect(trust.trustReadPending.value).toBe(true);

    trustState.activeWorkspaceTrust.value = false;
    expect(trust.trustReadPending.value).toBe(false);

    trustState.activeWorkspaceTrust.value = undefined;
    trustState.activeWorkspaceTrustError.value = failure('read', 'trust read failed');
    expect(trust.trustReadPending.value).toBe(false);
    showOnlyWorkspace(null);
    trustState.activeWorkspaceTrustError.value = undefined;
    expect(trust.trustReadPending.value).toBe(false);
  });

  it('does not open the dialog during the initial read and only allows explicit trust', async () => {
    let resolveRead!: (value: { status: 'success'; trusted: boolean }) => void;
    trustState.ensureWorkspaceTrust.mockReturnValue(new Promise((resolve) => {
      resolveRead = resolve;
    }));

    expect(trust.showTrustCard.value).toBe(true);
    expect(trust.trustDenied.value).toBe(false);
    expect(trust.gateSubmitForTrust()).toBe(false);
    expect(trust.trustGateOpen.value).toBe(false);

    trustState.activeWorkspaceTrust.value = true;
    resolveRead({ status: 'success', trusted: true });
    await vi.waitFor(() => expect(trust.busy.value).toBe(false));

    expect(trust.gateSubmitForTrust()).toBe(true);
    expect(trust.trustGateOpen.value).toBe(false);
  });

  it('opens on a read error and recovers after a later submit', async () => {
    const readFailure = failure('read', 'trust storage unavailable');
    trustState.ensureWorkspaceTrust.mockImplementationOnce(async () => {
      trustState.activeWorkspaceTrustError.value = readFailure;
      return { status: 'error', error: readFailure };
    });

    expect(trust.gateSubmitForTrust()).toBe(false);
    await vi.waitFor(() => expect(trust.trustGateOpen.value).toBe(true));

    expect(trust.trustDenied.value).toBe(true);
    expect(trustState.activeWorkspaceTrustError.value).toEqual(readFailure);

    trustState.ensureWorkspaceTrust.mockImplementationOnce(async () => {
      trustState.activeWorkspaceTrust.value = true;
      trustState.activeWorkspaceTrustError.value = undefined;
      return { status: 'success', trusted: true };
    });
    expect(trust.gateSubmitForTrust()).toBe(false);
    await vi.waitFor(() => expect(trust.busy.value).toBe(false));

    expect(trust.trustGateOpen.value).toBe(false);
    expect(trust.trustDenied.value).toBe(false);
    expect(trustState.activeWorkspaceTrustError.value).toBeUndefined();
  });

  it('opens immediately for an explicitly untrusted workspace', () => {
    trustState.activeWorkspaceTrust.value = false;

    expect(trust.gateSubmitForTrust()).toBe(false);

    expect(trust.trustGateOpen.value).toBe(true);
    expect(trustState.ensureWorkspaceTrust).not.toHaveBeenCalled();
  });

  it('keeps the dialog open on write failure and closes it after a successful write', async () => {
    trustState.activeWorkspaceTrust.value = false;
    expect(trust.gateSubmitForTrust()).toBe(false);
    const writeFailure = failure('write', 'trust marker is read-only');
    trustState.trustWorkspace.mockImplementationOnce(async () => {
      trustState.activeWorkspaceTrustError.value = writeFailure;
      return { status: 'error', error: writeFailure };
    });

    await expect(trust.trustWorkspace()).resolves.toBe(false);
    expect(trust.trustGateOpen.value).toBe(true);
    expect(trustState.activeWorkspaceTrustError.value).toEqual(writeFailure);

    trustState.trustWorkspace.mockImplementationOnce(async () => {
      trustState.activeWorkspaceTrust.value = true;
      trustState.activeWorkspaceTrustError.value = undefined;
      return { status: 'success', trusted: true };
    });
    await expect(trust.trustWorkspace()).resolves.toBe(true);

    expect(trust.trustGateOpen.value).toBe(false);
    expect(trust.showTrustCard.value).toBe(false);
    expect(trust).not.toHaveProperty('statusNote');
  });

  it('blocks trust actions while a background read is in flight', async () => {
    trustState.activeWorkspaceTrustError.value = failure('read', 'trust storage unavailable');
    trustState.activeWorkspaceTrustLoading.value = true;

    expect(trust.busy.value).toBe(true);
    expect(trust.gateSubmitForTrust()).toBe(false);
    expect(trustState.ensureWorkspaceTrust).not.toHaveBeenCalled();
    await expect(trust.trustWorkspace()).resolves.toBe(false);
    expect(trustState.trustWorkspace).not.toHaveBeenCalled();

    trustState.activeWorkspaceTrustLoading.value = false;
    await nextTick();
    expect(trust.busy.value).toBe(false);
  });

  it('does not block a new workspace while an earlier read is in flight', async () => {
    let finishFirst!: (value: { status: 'success'; trusted: boolean }) => void;
    trustState.ensureWorkspaceTrust.mockImplementationOnce(() => new Promise((resolve) => {
      finishFirst = resolve;
    }));
    expect(trust.gateSubmitForTrust()).toBe(false);
    const firstResult = trustState.ensureWorkspaceTrust.mock.results[0]!.value;
    expect(trust.busy.value).toBe(true);

    showOnlyWorkspace('ws/2');
    trustState.activeWorkspaceTrustError.value = failure('read', 'second workspace failed');
    await nextTick();
    expect(trust.busy.value).toBe(false);

    trustState.trustWorkspace.mockImplementationOnce(async () => {
      trustState.activeWorkspaceTrust.value = true;
      trustState.activeWorkspaceTrustError.value = undefined;
      return { status: 'success', trusted: true };
    });
    await expect(trust.trustWorkspace()).resolves.toBe(true);

    finishFirst({ status: 'success', trusted: true });
    await firstResult;
    await nextTick();
  });

  it('resets the open dialog and error when switching workspaces', async () => {
    trustState.activeWorkspaceTrustError.value = failure('read', 'first workspace failed');
    expect(trust.gateSubmitForTrust()).toBe(false);
    expect(trust.trustGateOpen.value).toBe(true);

    showOnlyWorkspace('ws/2');
    trustState.activeWorkspaceTrustError.value = undefined;
    await nextTick();

    expect(trust.trustGateOpen.value).toBe(false);
    expect(trustState.activeWorkspaceTrustError.value).toBeUndefined();
    expect(trust.trustDenied.value).toBe(false);
  });
});

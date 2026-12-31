import { computed, getCurrentScope, onScopeDispose, ref, watch } from 'vue';
import { useWorkspaceTrustState } from './useWorkspaceTrustState';
import { useWorkspaceViews } from './useWorkspaceViews';

const rejectedIds = ref<string[]>([]);
const trustGateOpen = ref(false);
const busyByWorkspaceId = ref<Record<string, boolean>>({});
let sharedWatchInstalled = false;

export function useWorkspaceTrust() {
  const {
    activeWorkspaceTrust,
    activeWorkspaceTrustError,
    activeWorkspaceTrustLoading,
    ensureWorkspaceTrust,
    trustWorkspace: persistWorkspaceTrust,
  } = useWorkspaceTrustState();
  const { activeWorkspaceId } = useWorkspaceViews();

  if (!sharedWatchInstalled) {
    sharedWatchInstalled = true;
    const stop = watch(
      () => activeWorkspaceId.value,
      () => {
        trustGateOpen.value = false;
      },
    );
    if (getCurrentScope()) {
      onScopeDispose(() => {
        stop();
        sharedWatchInstalled = false;
      });
    }
  }

  const trustError = computed(() => activeWorkspaceTrustError.value);
  const busy = computed(() => {
    const id = activeWorkspaceId.value;
    return id !== null && (activeWorkspaceTrustLoading.value || busyByWorkspaceId.value[id] === true);
  });
  const showTrustCard = computed(() =>
    activeWorkspaceId.value !== null &&
    (activeWorkspaceTrust.value !== true || trustError.value !== undefined),
  );
  const trustDenied = computed(() =>
    activeWorkspaceTrust.value === false || trustError.value !== undefined,
  );
  const trustReadPending = computed(() => showTrustCard.value && !trustDenied.value);
  const trustRejected = computed(() => {
    const id = activeWorkspaceId.value;
    return id !== null && rejectedIds.value.includes(id);
  });

  function setBusy(id: string, value: boolean): void {
    busyByWorkspaceId.value = { ...busyByWorkspaceId.value, [id]: value };
  }

  async function trustWorkspace(): Promise<boolean> {
    const id = activeWorkspaceId.value;
    if (!id || (activeWorkspaceTrustLoading.value || busyByWorkspaceId.value[id] === true)) return false;
    setBusy(id, true);
    try {
      const result = await persistWorkspaceTrust(id);
      if (activeWorkspaceId.value !== id) return false;
      if (result.status !== 'success' || !result.trusted) {
        trustGateOpen.value = true;
        return false;
      }
      trustGateOpen.value = false;
      return true;
    } finally {
      setBusy(id, false);
    }
  }

  function rejectTrust(): void {
    const id = activeWorkspaceId.value;
    if (!id || rejectedIds.value.includes(id)) return;
    rejectedIds.value = [...rejectedIds.value, id];
  }

  async function retryTrustRead(): Promise<void> {
    const id = activeWorkspaceId.value;
    if (!id || (activeWorkspaceTrustLoading.value || busyByWorkspaceId.value[id] === true)) return;
    setBusy(id, true);
    try {
      const result = await ensureWorkspaceTrust(id, { background: false });
      if (activeWorkspaceId.value !== id) return;
      if (result.status === 'error' || (result.status === 'success' && !result.trusted)) {
        trustGateOpen.value = true;
      } else if (result.status === 'success') {
        trustGateOpen.value = false;
      }
    } finally {
      setBusy(id, false);
    }
  }

  function gateSubmitForTrust(): boolean {
    if (!showTrustCard.value) return true;
    if (trustDenied.value) {
      trustGateOpen.value = true;
      if (trustError.value !== undefined) void retryTrustRead();
    } else {
      void retryTrustRead();
    }
    return false;
  }

  return {
    showTrustCard,
    trustDenied,
    trustReadPending,
    trustRejected,
    trustGateOpen,
    busy,
    trustWorkspace,
    rejectTrust,
    gateSubmitForTrust,
  };
}

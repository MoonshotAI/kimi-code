import { ref, shallowRef, type Ref } from 'vue';
import type {
  PrPreviewActiveInfo,
  PrPreviewBridge,
  PrPreviewExitResult,
  PrPreviewProgress,
  PrPreviewRollbackNotice,
  PrPreviewStartFailureCode,
  PrPreviewStartResult,
  PrPreviewState,
} from '../../shared/pr-preview';

export type {
  PrPreviewActiveInfo,
  PrPreviewBridge,
  PrPreviewExitResult,
  PrPreviewProgress,
  PrPreviewRollbackNotice,
  PrPreviewStartFailureCode,
  PrPreviewStartResult,
  PrPreviewState,
};

export interface PrPreviewController {
  available: Ref<boolean>;
  hostVersion: Ref<string>;
  active: Ref<PrPreviewActiveInfo | null>;
  lastRollback: Ref<PrPreviewRollbackNotice | null>;
  busy: Ref<boolean>;
  progress: Ref<PrPreviewProgress | null>;
  modalOpen: Ref<boolean>;
  requestedPrInput: Ref<string | null>;
  openModal: (prefill?: string) => void;
  clearRequestedPrInput: () => void;
  refreshState: () => Promise<void>;
  start: (input: string) => Promise<PrPreviewStartResult>;
  cancel: () => Promise<void>;
  exit: () => Promise<PrPreviewExitResult>;
  dismissRollback: () => Promise<void>;
  dispose: () => void;
}

function hasBridge(candidate: Partial<PrPreviewBridge> | undefined): candidate is PrPreviewBridge {
  return (
    typeof candidate?.getPrPreviewState === 'function' &&
    typeof candidate?.startPrPreview === 'function' &&
    typeof candidate?.exitPrPreview === 'function'
  );
}

export function createPrPreviewController(bridge: PrPreviewBridge | undefined): PrPreviewController {
  const available = ref(false);
  const hostVersion = ref('');
  const active = shallowRef<PrPreviewActiveInfo | null>(null);
  const lastRollback = shallowRef<PrPreviewRollbackNotice | null>(null);
  const busy = ref(false);
  const progress = shallowRef<PrPreviewProgress | null>(null);
  const modalOpen = ref(false);
  const requestedPrInput = ref<string | null>(null);

  let unsubscribeProgress: (() => void) | null = null;

  if (bridge !== undefined && typeof bridge.onPrPreviewProgress === 'function') {
    unsubscribeProgress = bridge.onPrPreviewProgress((nextProgress) => {
      progress.value = nextProgress;
    });
  }

  const refreshState = async (): Promise<void> => {
    if (bridge === undefined) return;
    try {
      const state = await bridge.getPrPreviewState();
      available.value = state.available;
      hostVersion.value = state.hostVersion;
      active.value = state.active;
      lastRollback.value = state.lastRollback;
    } catch {}
  };

  const openModal = (prefill?: string): void => {
    if (prefill !== undefined) {
      requestedPrInput.value = prefill;
    }
    modalOpen.value = true;
  };

  const clearRequestedPrInput = (): void => {
    requestedPrInput.value = null;
  };

  const start = async (input: string): Promise<PrPreviewStartResult> => {
    if (bridge === undefined) return { status: 'unavailable' };
    busy.value = true;
    progress.value = null;
    try {
      const result = await bridge.startPrPreview(input);
      await refreshState();
      return result;
    } catch (error) {
      return {
        status: 'error',
        code: 'network-error',
        message: error instanceof Error ? error.message : String(error),
      };
    } finally {
      busy.value = false;
      progress.value = null;
    }
  };

  const cancel = async (): Promise<void> => {
    if (bridge === undefined) return;
    await bridge.cancelPrPreviewDownload().catch(() => {});
  };

  const exit = async (): Promise<PrPreviewExitResult> => {
    if (bridge === undefined) return { status: 'unavailable' };
    try {
      return await bridge.exitPrPreview();
    } catch (error) {
      return { status: 'error', error: error instanceof Error ? error.message : String(error) };
    }
  };

  const dismissRollback = async (): Promise<void> => {
    lastRollback.value = null;
    if (bridge === undefined) return;
    await bridge.dismissPrPreviewRollback().catch(() => {});
  };

  if (bridge !== undefined) {
    void refreshState();
  }

  return {
    available,
    hostVersion,
    active,
    lastRollback,
    busy,
    progress,
    modalOpen,
    requestedPrInput,
    openModal,
    clearRequestedPrInput,
    refreshState,
    start,
    cancel,
    exit,
    dismissRollback,
    dispose: () => {
      unsubscribeProgress?.();
      unsubscribeProgress = null;
    },
  };
}

let singleton: PrPreviewController | null = null;

export function usePrPreview(): PrPreviewController {
  if (singleton === null) {
    const bridge = (globalThis as { kimiDesktop?: Partial<PrPreviewBridge> }).kimiDesktop;
    singleton = createPrPreviewController(hasBridge(bridge) ? bridge : undefined);
  }
  return singleton;
}

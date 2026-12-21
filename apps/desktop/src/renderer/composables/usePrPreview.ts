import { ref, shallowRef, type Ref } from 'vue';
import {
  normalizeActivePrPreviewUpdate,
  type PrPreviewActiveInfo,
  type PrPreviewBridge,
  type PrPreviewExitResult,
  type PrPreviewProgress,
  type PrPreviewRollbackNotice,
  type PrPreviewStartFailureCode,
  type PrPreviewStartResult,
  type PrPreviewState,
  type PrPreviewUpdateInfo,
  type PrPreviewUpdatePhase,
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
  PrPreviewUpdateInfo,
  PrPreviewUpdatePhase,
};

const FOCUS_UPDATE_CHECK_COOLDOWN_MS = 10_000;

export interface PrPreviewOpenModalOptions {
  autoStart?: boolean;
}

export interface PrPreviewController {
  available: Ref<boolean>;
  hostVersion: Ref<string>;
  active: Ref<PrPreviewActiveInfo | null>;
  lastRollback: Ref<PrPreviewRollbackNotice | null>;
  update: Ref<PrPreviewUpdateInfo | null>;
  busy: Ref<boolean>;
  progress: Ref<PrPreviewProgress | null>;
  modalOpen: Ref<boolean>;
  requestedPrInput: Ref<string | null>;
  autoStartRequested: Ref<boolean>;
  openModal: (prefill?: string, options?: PrPreviewOpenModalOptions) => void;
  clearRequestedPrInput: () => void;
  clearAutoStartRequested: () => void;
  refreshState: () => Promise<void>;
  checkUpdate: () => Promise<void>;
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
  const update = shallowRef<PrPreviewUpdateInfo | null>(null);
  const busy = ref(false);
  const progress = shallowRef<PrPreviewProgress | null>(null);
  const modalOpen = ref(false);
  const requestedPrInput = ref<string | null>(null);
  const autoStartRequested = ref(false);

  let unsubscribeProgress: (() => void) | null = null;
  let unsubscribeState: (() => void) | null = null;
  let lastUpdateCheckAt = 0;

  const applyState = (state: PrPreviewState): void => {
    available.value = state.available;
    hostVersion.value = state.hostVersion;
    active.value = state.active;
    lastRollback.value = state.lastRollback;
    update.value = normalizeActivePrPreviewUpdate(state.active, state.update);
  };

  if (bridge !== undefined && typeof bridge.onPrPreviewProgress === 'function') {
    unsubscribeProgress = bridge.onPrPreviewProgress((nextProgress) => {
      progress.value = nextProgress;
    });
  }

  if (bridge !== undefined && typeof bridge.onPrPreviewState === 'function') {
    unsubscribeState = bridge.onPrPreviewState((nextState) => {
      applyState(nextState);
    });
  }

  const checkUpdate = async (): Promise<void> => {
    if (bridge === undefined || typeof bridge.checkPrPreviewUpdate !== 'function') return;
    if (active.value === null || busy.value) return;
    lastUpdateCheckAt = Date.now();
    try {
      const nextState = await bridge.checkPrPreviewUpdate();
      applyState(nextState);
    } catch {}
  };

  const refreshState = async (): Promise<void> => {
    if (bridge === undefined) return;
    try {
      const state = await bridge.getPrPreviewState();
      applyState(state);
    } catch {}
  };

  const openModal = (prefill?: string, options?: PrPreviewOpenModalOptions): void => {
    if (prefill !== undefined) {
      requestedPrInput.value = prefill;
    }
    autoStartRequested.value = options?.autoStart === true && prefill !== undefined;
    modalOpen.value = true;
  };

  const clearRequestedPrInput = (): void => {
    requestedPrInput.value = null;
  };

  const clearAutoStartRequested = (): void => {
    autoStartRequested.value = false;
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

  const onWindowFocus = (): void => {
    if (active.value === null || busy.value) return;
    if (Date.now() - lastUpdateCheckAt < FOCUS_UPDATE_CHECK_COOLDOWN_MS) return;
    void checkUpdate();
  };

  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('focus', onWindowFocus);
  }

  if (bridge !== undefined) {
    void refreshState().then(() => {
      if (active.value !== null) {
        void checkUpdate();
      }
    });
  }

  return {
    available,
    hostVersion,
    active,
    lastRollback,
    update,
    busy,
    progress,
    modalOpen,
    requestedPrInput,
    autoStartRequested,
    openModal,
    clearRequestedPrInput,
    clearAutoStartRequested,
    refreshState,
    checkUpdate,
    start,
    cancel,
    exit,
    dismissRollback,
    dispose: () => {
      unsubscribeProgress?.();
      unsubscribeProgress = null;
      unsubscribeState?.();
      unsubscribeState = null;
      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener('focus', onWindowFocus);
      }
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

import { ref, shallowRef, type Ref } from 'vue';
import {
  normalizeActivePrPreviewUpdate,
  type PrPreviewActiveInfo,
  type PrPreviewBridge,
  type PrPreviewExitResult,
  type PrPreviewOpenWindowResult,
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
  PrPreviewOpenWindowResult,
  PrPreviewProgress,
  PrPreviewRollbackNotice,
  PrPreviewStartFailureCode,
  PrPreviewStartResult,
  PrPreviewState,
  PrPreviewUpdateInfo,
  PrPreviewUpdatePhase,
};

const FOCUS_UPDATE_CHECK_COOLDOWN_MS = 10_000;

export interface PrPreviewController {
  available: Ref<boolean>;
  hostVersion: Ref<string>;
  active: Ref<PrPreviewActiveInfo | null>;
  lastRollback: Ref<PrPreviewRollbackNotice | null>;
  update: Ref<PrPreviewUpdateInfo | null>;
  extraWindow: Ref<boolean>;
  busy: Ref<boolean>;
  progress: Ref<PrPreviewProgress | null>;
  modalOpen: Ref<boolean>;
  requestedPrInput: Ref<string | null>;
  openModal: (prefill?: string) => void;
  clearRequestedPrInput: () => void;
  refreshState: () => Promise<void>;
  checkUpdate: () => Promise<void>;
  start: (input: string) => Promise<PrPreviewStartResult>;
  openWindow: (input: string) => Promise<PrPreviewOpenWindowResult>;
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
  const extraWindow = ref(false);
  const busy = ref(false);
  const progress = shallowRef<PrPreviewProgress | null>(null);
  const modalOpen = ref(false);
  const requestedPrInput = ref<string | null>(null);

  let unsubscribeProgress: (() => void) | null = null;
  let unsubscribeState: (() => void) | null = null;
  let lastUpdateCheckAt = 0;

  const applyState = (state: PrPreviewState): void => {
    available.value = state.available;
    hostVersion.value = state.hostVersion;
    active.value = state.active;
    lastRollback.value = state.lastRollback;
    update.value = normalizeActivePrPreviewUpdate(state.active, state.update);
    extraWindow.value = state.extraWindow === true;
  };

  if (bridge !== undefined && typeof bridge.onPrPreviewProgress === 'function') {
    unsubscribeProgress = bridge.onPrPreviewProgress((nextProgress) => {
      progress.value = nextProgress;
    });
  }

  if (bridge !== undefined && typeof bridge.onPrPreviewState === 'function') {
    unsubscribeState = bridge.onPrPreviewState(applyState);
  }

  const checkUpdate = async (): Promise<void> => {
    if (extraWindow.value || typeof bridge?.checkPrPreviewUpdate !== 'function' || active.value === null || busy.value) return;
    lastUpdateCheckAt = Date.now();
    try {
      applyState(await bridge.checkPrPreviewUpdate());
    } catch {}
  };

  const refreshState = async (): Promise<void> => {
    if (bridge === undefined) return;
    try {
      applyState(await bridge.getPrPreviewState());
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

  const openWindow = async (input: string): Promise<PrPreviewOpenWindowResult> => {
    if (bridge === undefined || typeof bridge.openPrPreviewWindow !== 'function') return { status: 'unavailable' };
    busy.value = true;
    progress.value = null;
    try {
      return await bridge.openPrPreviewWindow(input);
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
    if (active.value !== null && !busy.value && Date.now() - lastUpdateCheckAt >= FOCUS_UPDATE_CHECK_COOLDOWN_MS) {
      void checkUpdate();
    }
  };

  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('focus', onWindowFocus);
  }

  if (bridge !== undefined) {
    void refreshState().then(() => {
      if (active.value !== null) void checkUpdate();
    });
  }

  return {
    available,
    hostVersion,
    active,
    lastRollback,
    update,
    extraWindow,
    busy,
    progress,
    modalOpen,
    requestedPrInput,
    openModal,
    clearRequestedPrInput,
    refreshState,
    checkUpdate,
    start,
    openWindow,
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

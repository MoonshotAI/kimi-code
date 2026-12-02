import { computed, getCurrentInstance, onMounted, onUnmounted, ref, type Ref } from 'vue';
import type {
  SystemPermissionId,
  SystemPermissionItem,
  SystemPermissionsSnapshot,
} from '@moonshot-ai/app-core/system-permissions';

export type {
  SystemPermissionAction,
  SystemPermissionId,
  SystemPermissionItem,
  SystemPermissionsSnapshot,
  SystemPermissionStatus,
} from '@moonshot-ai/app-core/system-permissions';

export interface SystemPermissionsBridge {
  getSystemPermissions: () => Promise<SystemPermissionsSnapshot>;
  requestSystemPermission: (id: SystemPermissionId) => Promise<SystemPermissionsSnapshot>;
  openSystemPermissionSettings: (id: SystemPermissionId) => Promise<void>;
}

interface FocusEventTarget {
  addEventListener: (type: 'focus', listener: () => void) => void;
  removeEventListener: (type: 'focus', listener: () => void) => void;
}

export interface SystemPermissionsControllerOptions {
  bridge?: SystemPermissionsBridge;
  focusTarget?: FocusEventTarget;
}

export interface SystemPermissionsController {
  snapshot: Ref<SystemPermissionsSnapshot>;
  items: Ref<SystemPermissionItem[]>;
  busyId: Ref<SystemPermissionId | null>;
  error: Ref<'load-failed' | 'action-failed' | null>;
  refresh: () => Promise<void>;
  request: (id: SystemPermissionId) => Promise<void>;
  openSettings: (id: SystemPermissionId) => Promise<void>;
  start: () => () => void;
}

function readBridge(): SystemPermissionsBridge | undefined {
  const bridge = (globalThis as { kimiDesktop?: Partial<SystemPermissionsBridge> }).kimiDesktop;
  if (
    typeof bridge?.getSystemPermissions !== 'function' ||
    typeof bridge.requestSystemPermission !== 'function' ||
    typeof bridge.openSystemPermissionSettings !== 'function'
  ) {
    return undefined;
  }
  return bridge as SystemPermissionsBridge;
}

export function createSystemPermissionsController(
  options: SystemPermissionsControllerOptions = {},
): SystemPermissionsController {
  const snapshot = ref<SystemPermissionsSnapshot>({ supported: false, items: [] });
  const busyId = ref<SystemPermissionId | null>(null);
  const error = ref<'load-failed' | 'action-failed' | null>(null);
  let refreshRevision = 0;

  const items = computed(() => snapshot.value.items);

  async function refresh(): Promise<void> {
    const bridge = options.bridge;
    if (bridge === undefined) return;
    const requestId = ++refreshRevision;
    error.value = null;
    try {
      const next = await bridge.getSystemPermissions();
      if (requestId === refreshRevision) snapshot.value = next;
    } catch {
      if (requestId === refreshRevision) error.value = 'load-failed';
    }
  }

  async function request(id: SystemPermissionId): Promise<void> {
    const bridge = options.bridge;
    if (bridge === undefined || busyId.value !== null) return;
    busyId.value = id;
    error.value = null;
    try {
      const next = await bridge.requestSystemPermission(id);
      refreshRevision += 1;
      snapshot.value = next;
    } catch {
      if (busyId.value === id) error.value = 'action-failed';
    } finally {
      if (busyId.value === id) busyId.value = null;
    }
  }

  async function openSettings(id: SystemPermissionId): Promise<void> {
    const bridge = options.bridge;
    if (bridge === undefined || busyId.value !== null) return;
    busyId.value = id;
    error.value = null;
    try {
      await bridge.openSystemPermissionSettings(id);
    } catch {
      if (busyId.value === id) error.value = 'action-failed';
    } finally {
      if (busyId.value === id) busyId.value = null;
    }
  }

  function start(): () => void {
    void refresh();
    const onFocus = (): void => {
      void refresh();
    };
    options.focusTarget?.addEventListener('focus', onFocus);
    return () => {
      refreshRevision += 1;
      options.focusTarget?.removeEventListener('focus', onFocus);
    };
  }

  return { snapshot, items, busyId, error, refresh, request, openSettings, start };
}

export function useSystemPermissions(
  options: SystemPermissionsControllerOptions = {},
): SystemPermissionsController {
  const controller = createSystemPermissionsController({
    bridge: options.bridge ?? readBridge(),
    focusTarget: options.focusTarget ?? (typeof window === 'undefined' ? undefined : window),
  });
  if (getCurrentInstance()) {
    let stop: (() => void) | undefined;
    onMounted(() => {
      stop = controller.start();
    });
    onUnmounted(() => stop?.());
  }
  return controller;
}

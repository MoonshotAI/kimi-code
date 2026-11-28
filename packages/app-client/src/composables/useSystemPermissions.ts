import { computed, getCurrentInstance, onMounted, onUnmounted, ref, toValue, type MaybeRefOrGetter, type Ref } from 'vue';
import type {
  SystemPermissionId,
  SystemPermissionItem,
  SystemPermissionsQuery,
  SystemPermissionsSnapshot,
} from '@moonshot-ai/app-core/system-permissions';
import { getKimiWebApi } from '../client/deps';
import { notificationsStore } from '../stores/notifications';

export type {
  SystemPermissionAction,
  SystemPermissionId,
  SystemPermissionItem,
  SystemPermissionsQuery,
  SystemPermissionsSnapshot,
  SystemPermissionStatus,
} from '@moonshot-ai/app-core/system-permissions';

export interface SystemPermissionsBridge {
  getSystemPermissions: (query?: SystemPermissionsQuery) => Promise<SystemPermissionsSnapshot>;
  requestSystemPermission: (
    id: SystemPermissionId,
    query?: SystemPermissionsQuery,
  ) => Promise<SystemPermissionsSnapshot>;
  openSystemPermissionSettings: (id: SystemPermissionId) => Promise<void>;
}

interface NotificationPermissionSource {
  permission: string;
  requestPermission: () => Promise<string>;
}

interface FocusEventTarget {
  addEventListener: (type: 'focus', listener: () => void) => void;
  removeEventListener: (type: 'focus', listener: () => void) => void;
}

export interface SystemPermissionsControllerOptions {
  bridge?: SystemPermissionsBridge;
  notification?: NotificationPermissionSource;
  syncNotificationPermission?: () => string;
  computerUseInstalled?: MaybeRefOrGetter<boolean>;
  listPlugins?: () => Promise<ReadonlyArray<{ id: string }>>;
  focusTarget?: FocusEventTarget;
}

export interface SystemPermissionsController {
  snapshot: Ref<SystemPermissionsSnapshot>;
  computerUseInstalled: Ref<boolean>;
  appItems: Ref<SystemPermissionItem[]>;
  computerUseItems: Ref<SystemPermissionItem[]>;
  loading: Ref<boolean>;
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

function readNotification(): NotificationPermissionSource | undefined {
  return typeof Notification === 'undefined' ? undefined : Notification;
}

export function createSystemPermissionsController(
  options: SystemPermissionsControllerOptions = {},
): SystemPermissionsController {
  const snapshot = ref<SystemPermissionsSnapshot>({ supported: false, computerUseInstalled: false, items: [] });
  const computerUseInstalled = ref(false);
  const loading = ref(false);
  const busyId = ref<SystemPermissionId | null>(null);
  const error = ref<'load-failed' | 'action-failed' | null>(null);
  let refreshRevision = 0;

  const appItems = computed(() => snapshot.value.items.filter((item) => item.group === 'app'));
  const computerUseItems = computed(() => snapshot.value.items.filter((item) => item.group === 'computerUse'));

  async function currentQuery(): Promise<SystemPermissionsQuery> {
    const notificationPermission = options.syncNotificationPermission?.() ?? options.notification?.permission;
    let installed = toValue(options.computerUseInstalled) === true;
    if (!installed && options.listPlugins !== undefined) {
      const plugins = await options.listPlugins().catch(() => []);
      installed = plugins.some((plugin) => plugin.id === 'kimi-cu');
    }
    computerUseInstalled.value = installed;
    return {
      ...(notificationPermission !== undefined ? { notificationPermission } : {}),
      ...(installed ? { computerUseInstalled: true } : {}),
    };
  }

  function applySnapshot(next: SystemPermissionsSnapshot): void {
    snapshot.value = next;
    if (next.computerUseInstalled) computerUseInstalled.value = true;
  }

  async function refresh(): Promise<void> {
    const bridge = options.bridge;
    if (bridge === undefined) return;
    const requestId = ++refreshRevision;
    loading.value = true;
    error.value = null;
    try {
      const next = await bridge.getSystemPermissions(await currentQuery());
      if (requestId === refreshRevision) applySnapshot(next);
    } catch {
      if (requestId === refreshRevision) error.value = 'load-failed';
    } finally {
      if (requestId === refreshRevision) loading.value = false;
    }
  }

  async function request(id: SystemPermissionId): Promise<void> {
    const bridge = options.bridge;
    if (bridge === undefined || busyId.value !== null) return;
    busyId.value = id;
    error.value = null;
    try {
      if (id === 'notifications' && options.notification?.permission === 'default') {
        await options.notification.requestPermission().catch(() => 'denied');
        const next = await bridge.getSystemPermissions(await currentQuery());
        refreshRevision += 1;
        applySnapshot(next);
      } else {
        const next = await bridge.requestSystemPermission(id, await currentQuery());
        refreshRevision += 1;
        applySnapshot(next);
      }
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

  return { snapshot, computerUseInstalled, appItems, computerUseItems, loading, busyId, error, refresh, request, openSettings, start };
}

export function useSystemPermissions(
  options: SystemPermissionsControllerOptions = {},
): SystemPermissionsController {
  const controller = createSystemPermissionsController({
    bridge: options.bridge ?? readBridge(),
    notification: options.notification ?? readNotification(),
    syncNotificationPermission: options.syncNotificationPermission ?? (() => notificationsStore().syncPermission()),
    computerUseInstalled: options.computerUseInstalled,
    listPlugins: options.listPlugins ?? (() => getKimiWebApi().listPlugins()),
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

import { afterEach, describe, expect, it, vi } from 'vitest';
import { ref } from 'vue';
import {
  createSystemPermissionsController,
  type SystemPermissionId,
  type SystemPermissionsBridge,
  type SystemPermissionsSnapshot,
} from '../src/composables/useSystemPermissions';

function snapshot(overrides: Partial<SystemPermissionsSnapshot> = {}): SystemPermissionsSnapshot {
  return {
    supported: true,
    computerUseInstalled: false,
    items: [
      { id: 'localNetwork', group: 'app', status: 'not-determined', action: 'request' },
      { id: 'notifications', group: 'app', status: 'not-determined', action: 'request' },
    ],
    ...overrides,
  };
}

function fakeBridge(initial = snapshot()) {
  let current = initial;
  const bridge: SystemPermissionsBridge = {
    getSystemPermissions: vi.fn(async () => current),
    requestSystemPermission: vi.fn(async (_id: SystemPermissionId) => current),
    openSystemPermissionSettings: vi.fn(async (_id: SystemPermissionId) => undefined),
  };
  return {
    bridge,
    set(next: SystemPermissionsSnapshot): void {
      current = next;
    },
  };
}

function fakeFocusTarget() {
  const listeners = new Set<() => void>();
  return {
    addEventListener: (_type: 'focus', listener: () => void) => listeners.add(listener),
    removeEventListener: (_type: 'focus', listener: () => void) => listeners.delete(listener),
    emit: () => {
      for (const listener of listeners) listener();
    },
    count: () => listeners.size,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('createSystemPermissionsController', () => {
  it('loads on start, refreshes on window focus, and removes the listener on stop', async () => {
    const { bridge, set } = fakeBridge();
    const focusTarget = fakeFocusTarget();
    const controller = createSystemPermissionsController({ bridge, focusTarget });
    const stop = controller.start();
    await vi.waitFor(() => expect(controller.loading.value).toBe(false));
    expect(bridge.getSystemPermissions).toHaveBeenCalledTimes(1);
    expect(controller.appItems.value).toHaveLength(2);

    set(
      snapshot({
        computerUseInstalled: true,
        items: [
          { id: 'localNetwork', group: 'app', status: 'granted', action: 'none' },
          { id: 'cuAccessibility', group: 'computerUse', status: 'denied', action: 'request' },
        ],
      }),
    );
    focusTarget.emit();
    await vi.waitFor(() => expect(controller.computerUseItems.value).toHaveLength(1));
    expect(controller.appItems.value[0]?.status).toBe('granted');

    stop();
    expect(focusTarget.count()).toBe(0);
    focusTarget.emit();
    expect(bridge.getSystemPermissions).toHaveBeenCalledTimes(2);
  });

  it('passes notification permission and installed CU state in queries', async () => {
    const { bridge } = fakeBridge();
    const installed = ref(false);
    const notification = { permission: 'denied', requestPermission: vi.fn(async () => 'denied') };
    const controller = createSystemPermissionsController({
      bridge,
      notification,
      computerUseInstalled: installed,
    });
    await controller.refresh();
    expect(bridge.getSystemPermissions).toHaveBeenCalledWith({ notificationPermission: 'denied' });

    installed.value = true;
    await controller.refresh();
    expect(bridge.getSystemPermissions).toHaveBeenLastCalledWith({
      notificationPermission: 'denied',
      computerUseInstalled: true,
    });
  });

  it('detects installed Computer Use plugin via listPlugins when not overridden', async () => {
    const { bridge } = fakeBridge();
    const listPlugins = vi.fn(async () => [{ id: 'other-plugin' }, { id: 'kimi-cu' }]);
    const controller = createSystemPermissionsController({ bridge, listPlugins });
    await controller.refresh();
    expect(listPlugins).toHaveBeenCalledOnce();
    expect(controller.computerUseInstalled.value).toBe(true);
    expect(bridge.getSystemPermissions).toHaveBeenCalledWith({ computerUseInstalled: true });
  });

  it('requests undetermined notifications through Web Notification and re-reads status', async () => {
    const { bridge, set } = fakeBridge();
    const notification = {
      permission: 'default',
      requestPermission: vi.fn(async () => {
        notification.permission = 'granted';
        set(
          snapshot({
            items: [{ id: 'notifications', group: 'app', status: 'granted', action: 'none' }],
          }),
        );
        return 'granted';
      }),
    };
    const controller = createSystemPermissionsController({ bridge, notification });
    await controller.request('notifications');
    expect(notification.requestPermission).toHaveBeenCalledOnce();
    expect(bridge.requestSystemPermission).not.toHaveBeenCalled();
    expect(controller.appItems.value[0]?.status).toBe('granted');
  });

  it('delegates non-notification requests and settings jumps with busy serialization', async () => {
    const { bridge, set } = fakeBridge();
    let finishRequest!: (value: SystemPermissionsSnapshot) => void;
    vi.mocked(bridge.requestSystemPermission).mockImplementationOnce(
      () => new Promise((resolve) => { finishRequest = resolve; }),
    );
    const controller = createSystemPermissionsController({ bridge });
    const pending = controller.request('localNetwork');
    expect(controller.busyId.value).toBe('localNetwork');
    await controller.openSettings('camera');
    expect(bridge.openSystemPermissionSettings).not.toHaveBeenCalled();

    set(snapshot({ items: [{ id: 'localNetwork', group: 'app', status: 'denied', action: 'open-settings' }] }));
    finishRequest(snapshot({ items: [{ id: 'localNetwork', group: 'app', status: 'denied', action: 'open-settings' }] }));
    await pending;
    expect(controller.busyId.value).toBeNull();

    await controller.openSettings('localNetwork');
    expect(bridge.openSystemPermissionSettings).toHaveBeenCalledWith('localNetwork');
  });

  it('records load and action failures without throwing', async () => {
    const { bridge } = fakeBridge();
    vi.mocked(bridge.getSystemPermissions).mockRejectedValueOnce(new Error('ipc down'));
    const controller = createSystemPermissionsController({ bridge });
    await controller.refresh();
    expect(controller.error.value).toBe('load-failed');

    vi.mocked(bridge.openSystemPermissionSettings).mockRejectedValueOnce(new Error('blocked'));
    await controller.openSettings('camera');
    expect(controller.error.value).toBe('action-failed');
    expect(controller.busyId.value).toBeNull();
  });

  it('clears busyId when window focus triggers a refresh while a permission request is still pending', async () => {
    const { bridge } = fakeBridge();
    const focusTarget = fakeFocusTarget();
    let finishRequest!: (value: SystemPermissionsSnapshot) => void;
    vi.mocked(bridge.requestSystemPermission).mockImplementationOnce(
      () => new Promise((resolve) => { finishRequest = resolve; }),
    );
    const controller = createSystemPermissionsController({ bridge, focusTarget });
    const pending = controller.request('camera');
    expect(controller.busyId.value).toBe('camera');
    await vi.waitFor(() => expect(bridge.requestSystemPermission).toHaveBeenCalledTimes(1));

    focusTarget.emit();
    finishRequest(snapshot({ items: [{ id: 'camera', group: 'app', status: 'granted', action: 'none' }] }));
    await pending;
    expect(controller.busyId.value).toBeNull();

    let rejectRequest!: (error: Error) => void;
    vi.mocked(bridge.requestSystemPermission).mockImplementationOnce(
      () => new Promise((_resolve, reject) => { rejectRequest = reject; }),
    );
    const failing = controller.request('microphone');
    await vi.waitFor(() => expect(bridge.requestSystemPermission).toHaveBeenCalledTimes(2));
    focusTarget.emit();
    rejectRequest(new Error('timed out'));
    await failing;
    expect(controller.busyId.value).toBeNull();
    expect(controller.error.value).toBe('action-failed');
  });

  it('syncs the notifications store on every query so the General notification switch stays current', async () => {
    const { bridge } = fakeBridge();
    const syncNotificationPermission = vi.fn(() => 'granted');
    const controller = createSystemPermissionsController({ bridge, syncNotificationPermission });
    await controller.refresh();
    expect(syncNotificationPermission).toHaveBeenCalledOnce();
    expect(bridge.getSystemPermissions).toHaveBeenCalledWith({ notificationPermission: 'granted' });
  });

  it('ignores stale refresh responses after a newer request completes', async () => {
    const { bridge } = fakeBridge();
    let finishOld!: (value: SystemPermissionsSnapshot) => void;
    vi.mocked(bridge.getSystemPermissions).mockImplementationOnce(
      () => new Promise((resolve) => { finishOld = resolve; }),
    );
    vi.mocked(bridge.requestSystemPermission).mockResolvedValueOnce(
      snapshot({ items: [{ id: 'localNetwork', group: 'app', status: 'granted', action: 'none' }] }),
    );
    const controller = createSystemPermissionsController({ bridge });
    const oldRefresh = controller.refresh();
    await controller.request('localNetwork');
    expect(controller.appItems.value[0]?.status).toBe('granted');
    finishOld(snapshot());
    await oldRefresh;
    expect(controller.appItems.value[0]?.status).toBe('granted');
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createSystemPermissionsController,
  type SystemPermissionId,
  type SystemPermissionsBridge,
  type SystemPermissionsSnapshot,
} from '../src/composables/useSystemPermissions';

function snapshot(overrides: Partial<SystemPermissionsSnapshot> = {}): SystemPermissionsSnapshot {
  return {
    supported: true,
    items: [
      { id: 'localNetwork', status: 'not-determined', action: 'request' },
      { id: 'notifications', status: 'not-determined', action: 'request' },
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
    expect(controller.items.value).toHaveLength(2);

    set(
      snapshot({
        items: [
          { id: 'localNetwork', status: 'granted', action: 'none' },
          { id: 'camera', status: 'denied', action: 'open-settings' },
        ],
      }),
    );
    focusTarget.emit();
    await vi.waitFor(() => expect(controller.items.value[0]?.status).toBe('granted'));

    stop();
    expect(focusTarget.count()).toBe(0);
    focusTarget.emit();
    expect(bridge.getSystemPermissions).toHaveBeenCalledTimes(2);
  });

  it('passes notification permission in queries', async () => {
    const { bridge } = fakeBridge();
    const notification = { permission: 'denied', requestPermission: vi.fn(async () => 'denied') };
    const controller = createSystemPermissionsController({ bridge, notification });
    await controller.refresh();
    expect(bridge.getSystemPermissions).toHaveBeenCalledWith({ notificationPermission: 'denied' });
  });

  it('requests undetermined notifications through Web Notification and re-reads status', async () => {
    const { bridge, set } = fakeBridge();
    const notification = {
      permission: 'default',
      requestPermission: vi.fn(async () => {
        notification.permission = 'granted';
        set(snapshot({ items: [{ id: 'notifications', status: 'granted', action: 'none' }] }));
        return 'granted';
      }),
    };
    const controller = createSystemPermissionsController({ bridge, notification });
    await controller.request('notifications');
    expect(notification.requestPermission).toHaveBeenCalledOnce();
    expect(bridge.requestSystemPermission).not.toHaveBeenCalled();
    expect(controller.items.value[0]?.status).toBe('granted');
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

    set(snapshot({ items: [{ id: 'localNetwork', status: 'denied', action: 'open-settings' }] }));
    finishRequest(snapshot({ items: [{ id: 'localNetwork', status: 'denied', action: 'open-settings' }] }));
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

  it('clears busyId and loading when a focus refresh finishes after the permission request that superseded it', async () => {
    const { bridge } = fakeBridge();
    const focusTarget = fakeFocusTarget();
    const controller = createSystemPermissionsController({ bridge, focusTarget });
    const stop = controller.start();
    await vi.waitFor(() => expect(controller.loading.value).toBe(false));

    let finishRequest!: (value: SystemPermissionsSnapshot) => void;
    let finishFocusRefresh!: (value: SystemPermissionsSnapshot) => void;
    vi.mocked(bridge.requestSystemPermission).mockImplementationOnce(
      () => new Promise((resolve) => { finishRequest = resolve; }),
    );
    vi.mocked(bridge.getSystemPermissions).mockImplementationOnce(
      () => new Promise((resolve) => { finishFocusRefresh = resolve; }),
    );
    const pending = controller.request('camera');
    await vi.waitFor(() => expect(bridge.requestSystemPermission).toHaveBeenCalledTimes(1));

    focusTarget.emit();
    await vi.waitFor(() => expect(bridge.getSystemPermissions).toHaveBeenCalledTimes(2));
    expect(controller.loading.value).toBe(true);

    finishRequest(snapshot({ items: [{ id: 'camera', status: 'granted', action: 'none' }] }));
    await pending;
    expect(controller.busyId.value).toBeNull();
    expect(controller.loading.value).toBe(true);

    finishFocusRefresh(snapshot({ items: [{ id: 'camera', status: 'not-determined', action: 'request' }] }));
    await vi.waitFor(() => expect(controller.loading.value).toBe(false));
    expect(controller.items.value[0]?.status).toBe('granted');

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
    await vi.waitFor(() => expect(controller.loading.value).toBe(false));
    stop();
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
      snapshot({ items: [{ id: 'localNetwork', status: 'granted', action: 'none' }] }),
    );
    const controller = createSystemPermissionsController({ bridge });
    const oldRefresh = controller.refresh();
    await controller.request('localNetwork');
    expect(controller.items.value[0]?.status).toBe('granted');
    finishOld(snapshot());
    await oldRefresh;
    expect(controller.items.value[0]?.status).toBe('granted');
  });
});

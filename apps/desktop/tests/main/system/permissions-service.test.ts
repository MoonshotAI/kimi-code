import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getMediaAccessStatus: vi.fn(),
  askForMediaAccess: vi.fn(),
  getSources: vi.fn(),
  openExternal: vi.fn(),
  probeLocalNetworkPermission: vi.fn(),
  triggerLocalNetworkPermissionPrompt: vi.fn(),
}));

vi.mock('electron', () => ({
  desktopCapturer: { getSources: mocks.getSources },
  shell: { openExternal: mocks.openExternal },
  systemPreferences: {
    getMediaAccessStatus: mocks.getMediaAccessStatus,
    askForMediaAccess: mocks.askForMediaAccess,
  },
}));
vi.mock('../../../src/main/system/local-network-permission', () => ({
  probeLocalNetworkPermission: mocks.probeLocalNetworkPermission,
  triggerLocalNetworkPermissionPrompt: mocks.triggerLocalNetworkPermissionPrompt,
}));

const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
type Module = typeof import('../../../src/main/system/permissions-service');
let mod: Module;

function mockMediaStatus(statuses: Record<string, string>): void {
  mocks.getMediaAccessStatus.mockImplementation((kind: string) => statuses[kind] ?? 'not-determined');
}

beforeEach(async () => {
  vi.resetModules();
  vi.clearAllMocks();
  Object.defineProperty(process, 'platform', { value: 'darwin' });
  mockMediaStatus({ screen: 'not-determined' });
  mocks.getSources.mockResolvedValue([]);
  mocks.openExternal.mockResolvedValue(undefined);
  mocks.probeLocalNetworkPermission.mockResolvedValue('granted');
  mocks.triggerLocalNetworkPermissionPrompt.mockResolvedValue(undefined);
  mod = await import('../../../src/main/system/permissions-service');
});

afterEach(() => {
  Object.defineProperty(process, 'platform', platform);
});

describe('permission status mapping', () => {
  it('maps Electron media access statuses to badges and actions', () => {
    expect(mod.mapMediaAccessStatus('granted')).toEqual({ status: 'granted', action: 'none' });
    expect(mod.mapMediaAccessStatus('not-determined')).toEqual({ status: 'not-determined', action: 'request' });
    expect(mod.mapMediaAccessStatus('denied')).toEqual({ status: 'denied', action: 'open-settings' });
    expect(mod.mapMediaAccessStatus('restricted')).toEqual({ status: 'restricted', action: 'none' });
    expect(mod.mapMediaAccessStatus('unexpected')).toEqual({ status: 'unknown', action: 'none' });
  });

  it('keeps unprobed local network neutral without a fake not-determined badge', () => {
    expect(mod.mapLocalNetworkProbeStatus(null)).toEqual({ status: null, action: 'check' });
    expect(mod.mapLocalNetworkProbeStatus('not-determined')).toEqual({ status: 'not-determined', action: 'request' });
    expect(mod.mapLocalNetworkProbeStatus('granted')).toEqual({ status: 'granted', action: 'none' });
    expect(mod.mapLocalNetworkProbeStatus('denied')).toEqual({ status: 'denied', action: 'open-settings' });
    expect(mod.mapLocalNetworkProbeStatus('unknown')).toEqual({ status: 'unknown', action: 'open-settings' });
  });
});

describe('permission notification mapping', () => {
  it('maps notification permission states', () => {
    expect(mod.mapNotificationPermission('granted')).toEqual({ status: 'granted', action: 'none' });
    expect(mod.mapNotificationPermission('denied')).toEqual({ status: 'denied', action: 'open-settings' });
    expect(mod.mapNotificationPermission('default')).toEqual({ status: 'not-determined', action: 'request' });
    expect(mod.mapNotificationPermission(undefined)).toEqual({ status: 'not-determined', action: 'request' });
  });
});

describe('getSystemPermissions', () => {
  it('returns unsupported outside macOS without querying Electron', async () => {
    Object.defineProperty(process, 'platform', { value: 'linux' });
    await expect(mod.getSystemPermissions()).resolves.toEqual({ supported: false, items: [] });
    expect(mocks.getMediaAccessStatus).not.toHaveBeenCalled();
  });

  it('returns the four permissions without probing local network on passive reads', async () => {
    mockMediaStatus({ screen: 'denied' });
    const snapshot = await mod.getSystemPermissions({ notificationPermission: 'denied' });
    expect(snapshot).toEqual({
      supported: true,
      items: [
        { id: 'localNetwork', status: null, action: 'check' },
        { id: 'screenRecording', status: 'denied', action: 'open-settings', requiresRestart: true },
        { id: 'folderAccess', status: 'on-demand', action: 'open-settings' },
        { id: 'notifications', status: 'denied', action: 'open-settings' },
      ],
    });
    expect(mocks.getMediaAccessStatus).toHaveBeenCalledTimes(1);
    expect(mocks.getMediaAccessStatus).toHaveBeenCalledWith('screen');
    expect(mocks.probeLocalNetworkPermission).not.toHaveBeenCalled();
    expect(mocks.triggerLocalNetworkPermissionPrompt).not.toHaveBeenCalled();
  });
});

describe('requestSystemPermission', () => {
  it('triggers the zero-traffic prompt and probes local network on explicit check and focus refresh', async () => {
    mocks.probeLocalNetworkPermission.mockResolvedValueOnce('denied');
    const requested = await mod.requestSystemPermission('localNetwork');
    expect(mocks.triggerLocalNetworkPermissionPrompt).toHaveBeenCalledOnce();
    expect(mocks.probeLocalNetworkPermission).toHaveBeenCalledOnce();
    expect(requested.items[0]).toEqual({ id: 'localNetwork', status: 'denied', action: 'open-settings' });

    mocks.probeLocalNetworkPermission.mockResolvedValueOnce('granted');
    const refreshed = await mod.getSystemPermissions();
    expect(mocks.probeLocalNetworkPermission).toHaveBeenCalledTimes(2);
    expect(refreshed.items[0]).toEqual({ id: 'localNetwork', status: 'granted', action: 'none' });
  });

  it('deduplicates concurrent local network probes', async () => {
    let resolveProbe!: (status: 'granted') => void;
    mocks.probeLocalNetworkPermission.mockImplementation(
      () => new Promise<'granted'>((resolve) => { resolveProbe = resolve; }),
    );
    await mod.openSystemPermissionSettings('localNetwork');
    const a = mod.getSystemPermissions();
    const b = mod.getSystemPermissions();
    expect(mocks.probeLocalNetworkPermission).toHaveBeenCalledOnce();
    resolveProbe('granted');
    const [sa, sb] = await Promise.all([a, b]);
    expect(sa.items[0]?.status).toBe('granted');
    expect(sb.items[0]?.status).toBe('granted');
  });

  it('requests screen recording via desktopCapturer only when undetermined', async () => {
    await mod.requestSystemPermission('screenRecording');
    expect(mocks.getSources).toHaveBeenCalledWith({ types: ['screen'], thumbnailSize: { width: 16, height: 16 } });
    expect(mocks.openExternal).not.toHaveBeenCalled();

    mockMediaStatus({ screen: 'denied' });
    await mod.requestSystemPermission('screenRecording');
    expect(mocks.getSources).toHaveBeenCalledOnce();
    expect(mocks.openExternal).toHaveBeenCalledWith(
      'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture',
    );
  });

  it('propagates desktopCapturer failures instead of silently reporting an unchanged status', async () => {
    mocks.getSources.mockRejectedValueOnce(new Error('capture service unavailable'));
    await expect(mod.requestSystemPermission('screenRecording')).rejects.toThrow('capture service unavailable');
  });

  it('opens Files and Folders settings for folder access', async () => {
    await mod.requestSystemPermission('folderAccess');
    expect(mocks.openExternal).toHaveBeenCalledWith(
      'x-apple.systempreferences:com.apple.preference.security?Privacy_FilesAndFolders',
    );
  });

  it('only opens notification settings from request when already denied', async () => {
    await mod.requestSystemPermission('notifications', { notificationPermission: 'default' });
    expect(mocks.openExternal).not.toHaveBeenCalled();

    await mod.requestSystemPermission('notifications', { notificationPermission: 'denied' });
    expect(mocks.openExternal).toHaveBeenCalledWith(
      'x-apple.systempreferences:com.apple.Notifications-Settings.extension',
    );
  });
});

describe('openSystemPermissionSettings', () => {
  it('opens the macOS settings pane for each permission', async () => {
    for (const id of ['localNetwork', 'screenRecording', 'folderAccess', 'notifications'] as const) {
      await mod.openSystemPermissionSettings(id);
    }
    expect(mocks.openExternal.mock.calls.map(([url]) => url)).toEqual([
      'x-apple.systempreferences:com.apple.preference.security?Privacy_LocalNetwork',
      'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture',
      'x-apple.systempreferences:com.apple.preference.security?Privacy_FilesAndFolders',
      'x-apple.systempreferences:com.apple.Notifications-Settings.extension',
    ]);
  });
});

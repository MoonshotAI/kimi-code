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
  mockMediaStatus({ screen: 'not-determined', microphone: 'not-determined', camera: 'not-determined' });
  mocks.askForMediaAccess.mockResolvedValue(true);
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

  it('maps Web Notification permission without opening settings while undetermined', () => {
    expect(mod.mapNotificationPermission('granted')).toEqual({ status: 'granted', action: 'none' });
    expect(mod.mapNotificationPermission('denied')).toEqual({ status: 'denied', action: 'open-settings' });
    expect(mod.mapNotificationPermission('default')).toEqual({ status: 'not-determined', action: 'request' });
    expect(mod.mapNotificationPermission(undefined)).toEqual({ status: 'not-determined', action: 'request' });
  });

  it('maps local network probe states and keeps unprobed state requestable', () => {
    expect(mod.mapLocalNetworkProbeStatus(null)).toEqual({ status: 'not-determined', action: 'request' });
    expect(mod.mapLocalNetworkProbeStatus('not-determined')).toEqual({ status: 'not-determined', action: 'request' });
    expect(mod.mapLocalNetworkProbeStatus('granted')).toEqual({ status: 'granted', action: 'none' });
    expect(mod.mapLocalNetworkProbeStatus('denied')).toEqual({ status: 'denied', action: 'open-settings' });
    expect(mod.mapLocalNetworkProbeStatus('unknown')).toEqual({ status: 'unknown', action: 'open-settings' });
  });
});

describe('getSystemPermissions', () => {
  it('returns unsupported outside macOS without querying Electron', async () => {
    Object.defineProperty(process, 'platform', { value: 'linux' });
    await expect(mod.getSystemPermissions()).resolves.toEqual({ supported: false, items: [] });
    expect(mocks.getMediaAccessStatus).not.toHaveBeenCalled();
  });

  it('aggregates only the six Kimi Code permissions without probing local network on passive reads', async () => {
    mockMediaStatus({ screen: 'denied', microphone: 'granted', camera: 'restricted' });
    const snapshot = await mod.getSystemPermissions({ notificationPermission: 'denied' });
    expect(snapshot.supported).toBe(true);
    expect(snapshot.items).toEqual([
      { id: 'localNetwork', status: 'not-determined', action: 'request' },
      { id: 'screenRecording', status: 'denied', action: 'open-settings', requiresRestart: true },
      { id: 'microphone', status: 'granted', action: 'none' },
      { id: 'camera', status: 'restricted', action: 'none' },
      { id: 'notifications', status: 'denied', action: 'open-settings' },
      { id: 'folders', status: 'on-demand', action: 'open-settings' },
    ]);
    expect(mocks.probeLocalNetworkPermission).not.toHaveBeenCalled();
    expect(mocks.triggerLocalNetworkPermissionPrompt).not.toHaveBeenCalled();
  });
});

describe('requestSystemPermission', () => {
  it('triggers the zero-traffic prompt and probes local network on explicit request and focus refresh', async () => {
    mocks.probeLocalNetworkPermission.mockResolvedValueOnce('not-determined');
    const requested = await mod.requestSystemPermission('localNetwork');
    expect(mocks.triggerLocalNetworkPermissionPrompt).toHaveBeenCalledOnce();
    expect(mocks.probeLocalNetworkPermission).toHaveBeenCalledOnce();
    expect(requested.items[0]).toEqual({ id: 'localNetwork', status: 'not-determined', action: 'request' });

    mocks.probeLocalNetworkPermission.mockResolvedValueOnce('denied');
    const refreshed = await mod.getSystemPermissions();
    expect(mocks.probeLocalNetworkPermission).toHaveBeenCalledTimes(2);
    expect(refreshed.items[0]).toEqual({ id: 'localNetwork', status: 'denied', action: 'open-settings' });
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

  it.each(['microphone', 'camera'] as const)('requests %s via askForMediaAccess when undetermined', async (kind) => {
    await mod.requestSystemPermission(kind);
    expect(mocks.askForMediaAccess).toHaveBeenCalledWith(kind);

    mockMediaStatus({ [kind]: 'denied' });
    await mod.requestSystemPermission(kind);
    expect(mocks.askForMediaAccess).toHaveBeenCalledOnce();
    expect(mocks.openExternal).toHaveBeenCalledWith(
      `x-apple.systempreferences:com.apple.preference.security?Privacy_${kind === 'camera' ? 'Camera' : 'Microphone'}`,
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

  it('opens Files and Folders settings for folder access', async () => {
    await mod.requestSystemPermission('folders');
    expect(mocks.openExternal).toHaveBeenCalledWith(
      'x-apple.systempreferences:com.apple.preference.security?Privacy_FilesAndFolders',
    );
  });
});

describe('openSystemPermissionSettings', () => {
  it('opens the macOS privacy pane for each app permission', async () => {
    for (const id of ['localNetwork', 'screenRecording', 'microphone', 'camera', 'notifications', 'folders'] as const) {
      await mod.openSystemPermissionSettings(id);
    }
    expect(mocks.openExternal.mock.calls.map(([url]) => url)).toEqual([
      'x-apple.systempreferences:com.apple.preference.security?Privacy_LocalNetwork',
      'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture',
      'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone',
      'x-apple.systempreferences:com.apple.preference.security?Privacy_Camera',
      'x-apple.systempreferences:com.apple.Notifications-Settings.extension',
      'x-apple.systempreferences:com.apple.preference.security?Privacy_FilesAndFolders',
    ]);
  });
});

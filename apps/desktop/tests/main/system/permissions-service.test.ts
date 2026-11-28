import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  access: vi.fn(),
  execFile: vi.fn(),
  getMediaAccessStatus: vi.fn(),
  askForMediaAccess: vi.fn(),
  getSources: vi.fn(),
  openExternal: vi.fn(),
  probeLocalNetworkPermission: vi.fn(),
  triggerLocalNetworkPermissionPrompt: vi.fn(),
  warn: vi.fn(),
}));

vi.mock('node:fs/promises', () => ({ access: mocks.access }));
vi.mock('node:child_process', () => ({ execFile: mocks.execFile }));
vi.mock('electron', () => ({
  desktopCapturer: { getSources: mocks.getSources },
  shell: { openExternal: mocks.openExternal },
  systemPreferences: {
    getMediaAccessStatus: mocks.getMediaAccessStatus,
    askForMediaAccess: mocks.askForMediaAccess,
  },
}));
vi.mock('../../../src/main/diagnostics/log', () => ({ log: { info: vi.fn(), warn: mocks.warn } }));
vi.mock('../../../src/main/system/local-network-permission', () => ({
  probeLocalNetworkPermission: mocks.probeLocalNetworkPermission,
  triggerLocalNetworkPermissionPrompt: mocks.triggerLocalNetworkPermissionPrompt,
}));

const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
type Module = typeof import('../../../src/main/system/permissions-service');
let mod: Module;

const CU_BIN = '/Applications/KimiCU.app/Contents/MacOS/kimi-cu';

function mockMediaStatus(statuses: Record<string, string>): void {
  mocks.getMediaAccessStatus.mockImplementation((kind: string) => statuses[kind] ?? 'not-determined');
}

function mockCu(stdout: string | Error): void {
  mocks.execFile.mockImplementation((_file, _args, _options, callback) => {
    queueMicrotask(() => {
      if (stdout instanceof Error) callback(stdout, '');
      else callback(null, stdout, '');
    });
    return { kill: vi.fn() };
  });
}

beforeEach(async () => {
  vi.resetModules();
  vi.clearAllMocks();
  Object.defineProperty(process, 'platform', { value: 'darwin' });
  mockMediaStatus({ screen: 'not-determined', microphone: 'not-determined', camera: 'not-determined' });
  mocks.access.mockRejectedValue(new Error('ENOENT'));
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

  it('parses kimi-cu xpc-ping output in both formats', () => {
    expect(mod.parseKimiCuPermissionStatus('ok permissions: accessibility=true screenRecording=false')).toEqual({
      accessibility: true,
      screenRecording: false,
    });
    expect(mod.parseKimiCuPermissionStatus('permissionStatus: accessibility=false screenRecording=true')).toEqual({
      accessibility: false,
      screenRecording: true,
    });
    expect(mod.parseKimiCuPermissionStatus('unrecognized')).toBeUndefined();
  });
});

describe('getSystemPermissions', () => {
  it('returns unsupported outside macOS without querying Electron', async () => {
    Object.defineProperty(process, 'platform', { value: 'linux' });
    await expect(mod.getSystemPermissions()).resolves.toEqual({
      supported: false,
      computerUseInstalled: false,
      items: [],
    });
    expect(mocks.getMediaAccessStatus).not.toHaveBeenCalled();
  });

  it('aggregates app permissions without probing local network on passive reads', async () => {
    mockMediaStatus({ screen: 'denied', microphone: 'granted', camera: 'restricted' });
    const snapshot = await mod.getSystemPermissions({ notificationPermission: 'denied' });
    expect(snapshot.supported).toBe(true);
    expect(snapshot.computerUseInstalled).toBe(false);
    expect(snapshot.items).toEqual([
      { id: 'localNetwork', group: 'app', status: 'not-determined', action: 'request' },
      { id: 'screenRecording', group: 'app', status: 'denied', action: 'open-settings', requiresRestart: true },
      { id: 'microphone', group: 'app', status: 'granted', action: 'none' },
      { id: 'camera', group: 'app', status: 'restricted', action: 'none' },
      { id: 'notifications', group: 'app', status: 'denied', action: 'open-settings' },
      { id: 'folders', group: 'app', status: 'on-demand', action: 'open-settings' },
    ]);
    expect(mocks.probeLocalNetworkPermission).not.toHaveBeenCalled();
    expect(mocks.triggerLocalNetworkPermissionPrompt).not.toHaveBeenCalled();
  });

  it('omits Computer Use rows until the plugin or KimiCU binary is installed', async () => {
    mockCu('permissions: accessibility=true screenRecording=false');
    expect(mocks.execFile).not.toHaveBeenCalled();

    const withPlugin = await mod.getSystemPermissions({ computerUseInstalled: true });
    expect(withPlugin.computerUseInstalled).toBe(true);
    expect(withPlugin.items.filter((item) => item.group === 'computerUse')).toEqual([
      { id: 'cuAccessibility', group: 'computerUse', status: 'unknown', action: 'none' },
      { id: 'cuScreenRecording', group: 'computerUse', status: 'unknown', action: 'none' },
    ]);
    expect(mocks.execFile).not.toHaveBeenCalled();

    mocks.access.mockResolvedValue(undefined);
    const withBinary = await mod.getSystemPermissions();
    expect(withBinary.computerUseInstalled).toBe(true);
    expect(mocks.execFile).toHaveBeenCalledWith(
      CU_BIN,
      ['xpc-ping'],
      { timeout: 3_000, windowsHide: true },
      expect.any(Function),
    );
    expect(withBinary.items.filter((item) => item.group === 'computerUse')).toEqual([
      { id: 'cuAccessibility', group: 'computerUse', status: 'granted', action: 'none' },
      { id: 'cuScreenRecording', group: 'computerUse', status: 'denied', action: 'request' },
    ]);
  });

  it('keeps Computer Use rows actionable when xpc-ping fails', async () => {
    mocks.access.mockResolvedValue(undefined);
    mockCu(new Error('xpc timeout'));
    const snapshot = await mod.getSystemPermissions();
    expect(snapshot.items.filter((item) => item.group === 'computerUse')).toEqual([
      { id: 'cuAccessibility', group: 'computerUse', status: 'unknown', action: 'request' },
      { id: 'cuScreenRecording', group: 'computerUse', status: 'unknown', action: 'request' },
    ]);
    expect(mocks.warn).toHaveBeenCalledOnce();
  });
});

describe('requestSystemPermission', () => {
  it('triggers the zero-traffic prompt and probes local network on explicit request and focus refresh', async () => {
    mocks.probeLocalNetworkPermission.mockResolvedValueOnce('not-determined');
    const requested = await mod.requestSystemPermission('localNetwork');
    expect(mocks.triggerLocalNetworkPermissionPrompt).toHaveBeenCalledOnce();
    expect(mocks.probeLocalNetworkPermission).toHaveBeenCalledOnce();
    expect(requested.items[0]).toEqual({ id: 'localNetwork', group: 'app', status: 'not-determined', action: 'request' });

    mocks.probeLocalNetworkPermission.mockResolvedValueOnce('denied');
    const refreshed = await mod.getSystemPermissions();
    expect(mocks.probeLocalNetworkPermission).toHaveBeenCalledTimes(2);
    expect(refreshed.items[0]).toEqual({ id: 'localNetwork', group: 'app', status: 'denied', action: 'open-settings' });
  });

  it('deduplicates concurrent local network probes', async () => {
    let resolveProbe!: (status: 'granted') => void;
    mocks.probeLocalNetworkPermission.mockImplementation(
      () => new Promise<'granted'>((resolve) => { resolveProbe = resolve; }),
    );
    const first = mod.openSystemPermissionSettings('localNetwork');
    await first;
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

  it.each(['cuAccessibility', 'cuScreenRecording'] as const)('invokes KimiCU native permission guide for %s', async (id) => {
    mocks.access.mockResolvedValue(undefined);
    mockCu('permissions: accessibility=true screenRecording=true');
    await mod.requestSystemPermission(id);
    expect(mocks.execFile).toHaveBeenCalledWith(
      CU_BIN,
      ['request-permissions', '--ax', '--screen'],
      { timeout: 15_000, windowsHide: true },
      expect.any(Function),
    );
  });

  it('logs and propagates KimiCU request-permissions failures instead of reporting success', async () => {
    mocks.access.mockResolvedValue(undefined);
    mockCu(new Error('kimi-cu exited with 1'));
    await expect(mod.requestSystemPermission('cuAccessibility')).rejects.toThrow('kimi-cu exited with 1');
    expect(mocks.warn).toHaveBeenCalledWith(
      expect.stringContaining('kimi-cu request-permissions failed: kimi-cu exited with 1'),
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

import { afterEach, describe, expect, it, vi } from 'vitest';
import { canOpenDirectoryInNative, openDirectoryInNative, openInNativeApp, openTextFileInNative } from '../../src/renderer/lib/nativeOpenIn';

const platform = vi.hoisted(() => ({ current: 'unknown' }));

vi.mock('../../src/renderer/core/lib', () => ({
  get isMacosDesktop() { return platform.current === 'darwin'; },
  get isWindowsDesktop() { return platform.current === 'win32'; },
  get isLinuxDesktop() { return platform.current === 'linux'; },
}));

const globalRef = globalThis as { window?: unknown };
const originalWindow = globalRef.window;

afterEach(() => {
  platform.current = 'unknown';
  if (originalWindow === undefined) delete globalRef.window;
  else globalRef.window = originalWindow;
});

describe('openDirectoryInNative', () => {
  it.each([
    ['darwin', 'finder'],
    ['win32', 'explorer'],
    ['linux', 'file-manager'],
  ])('opens a directory on %s with %s', async (current, appId) => {
    platform.current = current;
    const openInApp = vi.fn(async () => ({ ok: true }));
    bridgeWithTrack(openInApp);

    expect(canOpenDirectoryInNative()).toBe(true);
    expect(await openDirectoryInNative('/work/dir')).toBe(true);
    expect(openInApp).toHaveBeenCalledExactlyOnceWith(appId, '/work/dir');
  });

  it('cannot open a directory on an unknown platform', async () => {
    const openInApp = vi.fn(async () => ({ ok: true }));
    bridgeWithTrack(openInApp);

    expect(canOpenDirectoryInNative()).toBe(false);
    expect(await openDirectoryInNative('/work/dir')).toBe(false);
    expect(openInApp).not.toHaveBeenCalled();
  });
});

function bridgeWithTrack(openInApp: () => Promise<{ ok: boolean; error?: string }>) {
  const spy = vi.fn<(event: string, properties?: Record<string, unknown>) => void>();
  globalRef.window = {
    kimiDesktop: {
      listOpenInApps: async () => [{ id: 'vscode', label: 'VS Code' }],
      openInApp,
      track: spy,
    },
  };
  return spy;
}

describe('openInNativeApp tracking', () => {
  it('emits open_in on a successful open', async () => {
    const spy = bridgeWithTrack(async () => ({ ok: true }));
    expect(await openInNativeApp('vscode', '/work/dir')).toBe(true);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith('native_feature_used', { feature: 'open_in' });
  });

  it('stays silent when the main process reports a failure', async () => {
    const spy = bridgeWithTrack(async () => ({ ok: false, error: 'not installed' }));
    expect(await openInNativeApp('vscode', '/work/dir')).toBe(false);
    expect(spy).not.toHaveBeenCalled();
  });

  it('opens a text file in the first installed editor', async () => {
    const openInApp = vi.fn(async () => ({ ok: true }));
    globalRef.window = {
      kimiDesktop: {
        listOpenInApps: async () => [
          { id: 'finder', label: 'Finder' },
          { id: 'zed', label: 'Zed' },
        ],
        openInApp,
      },
    };
    expect(await openTextFileInNative('/Users/me/.ssh/config')).toBe(true);
    expect(openInApp).toHaveBeenCalledExactlyOnceWith('zed', '/Users/me/.ssh/config');
  });

  it('does not fall back to system open when no editor is installed', async () => {
    const openInApp = vi.fn(async () => ({ ok: true }));
    globalRef.window = {
      kimiDesktop: {
        listOpenInApps: async () => [{ id: 'finder', label: 'Finder' }],
        openInApp,
      },
    };
    expect(await openTextFileInNative('/Users/me/.ssh/config')).toBe(false);
    expect(openInApp).not.toHaveBeenCalled();
  });

  it('stays silent when the IPC call rejects', async () => {
    const spy = bridgeWithTrack(async () => Promise.reject(new Error('ipc down')));
    expect(await openInNativeApp('vscode', '/work/dir')).toBe(false);
    expect(spy).not.toHaveBeenCalled();
  });
});

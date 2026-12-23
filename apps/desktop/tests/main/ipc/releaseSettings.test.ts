import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const restart = vi.hoisted(() => ({ blocked: vi.fn(async () => false) }));
const updates = vi.hoisted(() => ({ offered: '', downloaded: vi.fn(), listeners: new Map<string, Set<(payload: unknown) => void>>() }));
vi.mock('electron', async () => (await import('../helpers/electronApp')).electron);
vi.mock('../../../src/main/diagnostics/log', () => ({
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  redactUrlForLog: (url: string) => url,
  uptimeMs: () => 0,
}));
vi.mock('electron-updater', () => {
  const tell = (event: string, payload: unknown) => { for (const listener of Array.from(updates.listeners.get(event) ?? [])) listener(payload); };
  const autoUpdater = {
    autoDownload: false,
    isUpdateSupported: () => true,
    on: (event: string, listener: (payload: unknown) => void) => { updates.listeners.set(event, (updates.listeners.get(event) ?? new Set()).add(listener)); },
    off: (event: string, listener: (payload: unknown) => void) => { updates.listeners.get(event)?.delete(listener); },
    downloadUpdate: async () => { updates.downloaded(updates.offered); tell('update-downloaded', { version: updates.offered }); },
    checkForUpdates: async () => {
      tell('update-available', { version: updates.offered });
      if (autoUpdater.autoDownload) await autoUpdater.downloadUpdate();
    },
  };
  return { autoUpdater };
});
vi.mock('../../../src/main/app/quit-confirm', async original => ({ ...(await original<object>()), shouldBlockRelaunch: restart.blocked }));

import { applyRuntimeEnvironmentOverrides, runtimeEnvironmentFilePath } from '../../../src/main/app/runtime-environment';
import { registerReleaseIpc } from '../../../src/main/ipc/handlers/releaseIpc';
import { IPC } from '../../../src/main/ipc/ipc-channels';
import '../../../src/main/ipc/preload';
import type { KimiDesktopApi } from '../../../src/main/ipc/preload';
import { initAutoUpdater } from '../../../src/main/release/updater';
import { setMainWindow, type MainWindow } from '../../../src/main/window/window-registry';
import { RUNTIME_ENVIRONMENT_KEYS } from '../../../src/shared/runtime-environment';
import { desktop, electron, FakeContents, FakeWindow } from '../helpers/electronApp';

let page: KimiDesktopApi;
let userData: string;
let win: FakeWindow;

beforeAll(() => {
  registerReleaseIpc();
  page = desktop.api<KimiDesktopApi>('kimiDesktop');
});
beforeEach(() => {
  userData = mkdtempSync(join(tmpdir(), 'kimi-desktop-release-'));
  desktop.paths.set('userData', userData);
  vi.spyOn(electron.app, 'getVersion').mockReturnValue('1.40.0-canary.1');
  for (const key of RUNTIME_ENVIRONMENT_KEYS) vi.stubEnv(key, undefined);
  win = new FakeWindow();
  setMainWindow(win as unknown as MainWindow);
  desktop.usePage(win.webContents);
  applyRuntimeEnvironmentOverrides();
});
afterEach(() => {
  win.destroy();
  rmSync(userData, { recursive: true, force: true });
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});
afterAll(() => { vi.restoreAllMocks(); });

describe('the environment of a test build', () => {
  it('is saved, restarts the app, and is in use after the restart', async () => {
    expect(await page.getRuntimeEnvironmentState()).toEqual({ available: true, enabled: false, overrides: {}, appliedEnabled: false, appliedOverrides: {} });
    const rawJson = JSON.stringify({ KIMI_CODE_HOME: '%USERPROFILE%\\other\\home', KIMI_CODE_BASE_URL: ' https://api.example/v1 ', KIMI_CODE_OAUTH_HOST: '' });
    const overrides = { KIMI_CODE_HOME: '~/other/home', KIMI_CODE_BASE_URL: 'https://api.example/v1' };
    expect(await page.saveRuntimeEnvironment({ enabled: true, rawJson })).toMatchObject({ status: 'relaunching', state: { enabled: true, overrides, appliedEnabled: false } });
    await vi.waitFor(() => { expect(electron.app.exit).toHaveBeenCalledWith(0); });
    expect(electron.app.relaunch).toHaveBeenCalledTimes(1);

    applyRuntimeEnvironmentOverrides();
    const resolved = { ...overrides, KIMI_CODE_HOME: join(homedir(), 'other', 'home') };
    expect(await page.getRuntimeEnvironmentState()).toMatchObject({ enabled: true, overrides, appliedEnabled: true, appliedOverrides: resolved });
    expect(process.env['KIMI_CODE_HOME']).toBe(resolved.KIMI_CODE_HOME);

    electron.app.exit.mockClear();
    expect(await page.saveRuntimeEnvironment({ enabled: true, rawJson: JSON.stringify({ enabled: false, overrides }) })).toMatchObject({ status: 'saved', state: { enabled: true } });
    expect(restart.blocked).toHaveBeenCalledTimes(1);
    expect(electron.app.exit).not.toHaveBeenCalled();
  });

  it('stays as it was when the user decides not to restart', async () => {
    restart.blocked.mockResolvedValueOnce(true);
    expect(await page.saveRuntimeEnvironment({ enabled: true, rawJson: '{"KIMI_CODE_BASE_URL":"https://api.example"}' })).toEqual({ status: 'cancelled' });
    expect(existsSync(runtimeEnvironmentFilePath())).toBe(false);
    expect(electron.app.relaunch).not.toHaveBeenCalled();
  });

  it.each<[string, string, string, string | undefined]>([
    ['an address that is not a URL', '{"KIMI_CODE_BASE_URL":"api example"}', 'invalid-url', 'KIMI_CODE_BASE_URL'],
    ['an address with a password in it', '{"KIMI_CODE_OAUTH_HOST":"https://me:secret@example.com"}', 'invalid-url', 'KIMI_CODE_OAUTH_HOST'],
    ['a number as address', '{"KIMI_CODE_BASE_URL":8080}', 'invalid-url', 'KIMI_CODE_BASE_URL'],
    ['a folder relative to nothing', '{"KIMI_CODE_HOME":"work/home"}', 'invalid-home', 'KIMI_CODE_HOME'],
    ['a list as folder', '{"KIMI_CODE_HOME":["a"]}', 'invalid-home', 'KIMI_CODE_HOME'],
    ['a folder name no disk accepts', '{"KIMI_CODE_HOME":"/a\\u0000b"}', 'invalid-home', 'KIMI_CODE_HOME'],
    ['a variable it does not manage', '{"PATH":"/evil"}', 'unknown-key', 'PATH'],
    ['nothing to change', '{"KIMI_CODE_BASE_URL":null}', 'empty-overrides', undefined],
    ['a list', '[]', 'invalid-shape', undefined],
    ['broken JSON', '{"KIMI', 'invalid-json', undefined],
  ])('names the field and saves nothing for %s', async (_name, rawJson, code, field) => {
    const result = await page.saveRuntimeEnvironment({ enabled: true, rawJson });
    expect(result).toEqual({ status: 'invalid', code, message: expect.any(String) as string, ...(field === undefined ? {} : { field }) });
    expect(existsSync(runtimeEnvironmentFilePath())).toBe(false);
    expect(electron.app.relaunch).not.toHaveBeenCalled();
  });

  it.each<[string, string, RegExp]>([
    ['a file with an unknown setting', '{"enabled":true,"extra":1}', /Unknown key "extra"/], ['a switch that is not a switch', '{"enabled":"yes"}', /"enabled" must be a boolean/], ['switched on without a value', '{"enabled":true}', /at least one/], ['a list', '[1]', /must be a JSON object/],
  ])('shows a hand-edited file it cannot use, so that it can be repaired: %s', async (_name, content, message) => {
    writeFileSync(runtimeEnvironmentFilePath(), content);
    applyRuntimeEnvironmentOverrides();
    expect(await page.getRuntimeEnvironmentState()).toMatchObject({ available: true, enabled: false, appliedOverrides: {}, loadError: expect.stringMatching(message) as string, rawJson: content });
    expect(await page.saveRuntimeEnvironment({ enabled: false, rawJson: '' })).toMatchObject({ status: 'saved', state: { enabled: false } });
    expect(JSON.parse(readFileSync(runtimeEnvironmentFilePath(), 'utf8'))).toEqual({ enabled: false, overrides: {} });
    expect((await page.getRuntimeEnvironmentState()).loadError).toBeUndefined();
  });

  it('says why it could not be saved, and does not restart', async () => {
    mkdirSync(runtimeEnvironmentFilePath());
    const result = await page.saveRuntimeEnvironment({ enabled: true, rawJson: '{"KIMI_CODE_BASE_URL":"https://api.example"}' });
    expect(result).toEqual({ status: 'error', error: expect.not.stringContaining('invalid runtime-environment-save response') as string });
    expect(electron.app.relaunch).not.toHaveBeenCalled();
    expect(electron.app.exit).not.toHaveBeenCalled();
  });

  it.each<[string, unknown]>([
    ['nothing', null], ['a switch that is not a switch', { available: true, enabled: 'yes', appliedEnabled: false, overrides: {}, appliedOverrides: {} }],
    ['no values', { available: true, enabled: true, appliedEnabled: true, overrides: null, appliedOverrides: {} }], ['a value in use that is not text', { available: true, enabled: true, appliedEnabled: true, overrides: {}, appliedOverrides: { KIMI_CODE_HOME: 5 } }],
    ['a variable it does not manage', { available: true, enabled: true, appliedEnabled: true, overrides: { PATH: '/evil' }, appliedOverrides: {} }],
  ])('is shown as not available when the answer cannot be read: %s', async (_name, broken) => {
    vi.spyOn(electron.ipcRenderer, 'invoke').mockResolvedValueOnce(broken);
    expect(await page.getRuntimeEnvironmentState()).toEqual({ available: false, enabled: false, overrides: {}, appliedEnabled: false, appliedOverrides: {} });
  });

  it.each<[string, unknown]>([
    ['nothing', null], ['no result', {}], ['a failure without a reason', { status: 'error' }], ['saved without what was saved', { status: 'saved', state: null }], ['a problem it does not know', { status: 'invalid', code: 'moon-phase', message: 'No' }],
  ])('is not reported as saved when the answer cannot be read: %s', async (_name, broken) => {
    vi.spyOn(electron.ipcRenderer, 'invoke').mockResolvedValueOnce(broken);
    expect(await page.saveRuntimeEnvironment({ enabled: true, rawJson: '{}' })).toEqual({ status: 'error', error: 'invalid runtime-environment-save response' });
  });

  it('is out of reach in the released app and for other pages', async () => {
    const stranger = new FakeContents();
    const save = { enabled: true, rawJson: '{"KIMI_CODE_BASE_URL":"https://evil.example"}' };
    expect(await desktop.invokeAs(stranger, IPC.runtimeEnvironmentSave, save)).toEqual({ status: 'unavailable' });
    expect(await desktop.invokeAs(stranger, IPC.runtimeEnvironmentGetState)).toMatchObject({ available: false });
    for (const payload of [null, { enabled: 'yes', rawJson: '{}' }]) {
      expect(await desktop.invokeAs(win.webContents, IPC.runtimeEnvironmentSave, payload)).toMatchObject({ status: 'invalid', code: 'invalid-shape' });
    }
    vi.spyOn(electron.app, 'getVersion').mockReturnValue('1.40.0');
    expect(await page.saveRuntimeEnvironment(save)).toEqual({ status: 'unavailable' });
    expect(await page.getRuntimeEnvironmentState()).toMatchObject({ available: false, enabled: false });
    expect(existsSync(runtimeEnvironmentFilePath())).toBe(false);
  });
});

describe('settings the app keeps itself', () => {
  it('remembers automatic update downloads and turning Remote Control back on', async () => {
    expect([await page.getUpdateAutoDownload(), await page.getRemoteControlRestoreState()]).toEqual([false, { restoreEnabled: false, previousEnabled: false }]);
    await page.setUpdateAutoDownload(true);
    await page.setRemoteControlRestoreState({ restoreEnabled: true });
    expect([await page.getUpdateAutoDownload(), await page.getRemoteControlRestoreState()]).toEqual([true, { restoreEnabled: true, previousEnabled: false }]);
    await page.setRemoteControlRestoreState({ previousEnabled: true });
    await page.setRemoteControlRestoreState({ restoreEnabled: 'no' } as never);
    await desktop.invokeAs(win.webContents, IPC.remoteControlRestoreStateSet, null);
    await desktop.invokeAs(win.webContents, IPC.updateSetAutoDownload, 'no');
    expect([await page.getUpdateAutoDownload(), await page.getRemoteControlRestoreState()]).toEqual([true, { restoreEnabled: true, previousEnabled: true }]);
    await page.setUpdateAutoDownload(false);
    expect(await page.getUpdateAutoDownload()).toBe(false);

    const finished = vi.fn();
    const stop = page.onRemoteControlRestoreFinished(finished);
    win.webContents.send(IPC.remoteControlRestoreFinished);
    stop();
    win.webContents.send(IPC.remoteControlRestoreFinished);
    expect(finished).toHaveBeenCalledTimes(1);
  });

  it('downloads the next update by itself once the user turned that on, and waits for a click after it is off again', async () => {
    initAutoUpdater({ confirmRestart: async () => ({ proceed: false, continueSessionIds: [] }), prepareSessionContinue: () => {} });
    const seen: string[] = [];
    const stop = page.onUpdateStatus(status => { seen.push(`${status.version} ${status.state}`); });
    const check = async (version: string) => {
      updates.offered = version;
      expect(await page.checkForUpdates()).toEqual({ outcome: 'available', version });
    };
    await check('1.41.0-canary.1');
    expect([seen.at(-1), updates.downloaded.mock.calls]).toEqual(['1.41.0-canary.1 available', []]);
    await page.setUpdateAutoDownload(true);
    await check('1.42.0-canary.1');
    await vi.waitFor(() => { expect(seen.at(-1)).toBe('1.42.0-canary.1 downloaded'); });
    expect(updates.downloaded.mock.calls).toEqual([['1.42.0-canary.1']]);
    await page.setUpdateAutoDownload(false);
    await check('1.43.0-canary.1');
    expect([seen.at(-1), updates.downloaded.mock.calls]).toEqual(['1.43.0-canary.1 available', [['1.42.0-canary.1']]]);
    await page.downloadUpdate();
    await vi.waitFor(() => { expect(seen.at(-1)).toBe('1.43.0-canary.1 downloaded'); });
    expect(updates.downloaded).toHaveBeenCalledTimes(2);
    stop();
  });

  it('knows whether it is a test build', async () => {
    expect(await page.getCanaryInfo()).toEqual({ enabled: true, isCanaryBuild: true, isRealCanaryBuild: true });
    vi.spyOn(electron.app, 'getVersion').mockReturnValue('1.40.0');
    expect(await page.getCanaryInfo()).toEqual({ enabled: false, isCanaryBuild: false, isRealCanaryBuild: false });
  });
});

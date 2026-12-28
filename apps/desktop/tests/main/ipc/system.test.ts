import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ archive: vi.fn(async () => ({ name: 'diagnostics.zip', bytes: new Uint8Array([1, 2]) })), writeLog: vi.fn(), track: vi.fn() }));
vi.mock('electron', async () => (await import('../helpers/electronApp')).electron);
vi.mock('../../../src/main/diagnostics/diagnostics-export', () => ({ collectFeedbackDiagnosticsArchive: mocks.archive }));
vi.mock('../../../src/main/diagnostics/track', () => ({ trackDesktopEvent: mocks.track, trySendDesktopEvent: vi.fn(), setRuntimeLocale: vi.fn() }));
vi.mock('../../../src/main/diagnostics/log', () => ({
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  redactUrlForLog: (url: string) => url,
  writeLog: mocks.writeLog,
  uptimeMs: () => 0,
}));

import { registerSystemTerminalIpc } from '../../../src/main/ipc/handlers/systemTerminalIpc';
import { IPC } from '../../../src/main/ipc/ipc-channels';
import '../../../src/main/ipc/preload';
import { log } from '../../../src/main/diagnostics/log';
import type { KimiDesktopApi } from '../../../src/main/ipc/preload';
import { serverRequestTarget, setServerRegionSource } from '../../../src/main/server/region';
import { registerAppWebContents } from '../../../src/main/server/server-auth';
import { setMainWindow, type MainWindow } from '../../../src/main/window/window-registry';
import { desktop, electron, FakeContents, FakeWindow } from '../helpers/electronApp';

let page: KimiDesktopApi;
let userData: string;
let win: FakeWindow;
const stranger = new FakeContents();

beforeAll(() => {
  userData = mkdtempSync(join(tmpdir(), 'kimi-desktop-system-'));
  desktop.paths.set('userData', userData);
  registerSystemTerminalIpc();
  page = desktop.api<KimiDesktopApi>('kimiDesktop');
});
afterAll(() => { rmSync(userData, { recursive: true, force: true }); });
beforeEach(() => {
  win = new FakeWindow();
  setMainWindow(win as unknown as MainWindow);
  desktop.usePage(win.webContents);
});
afterEach(() => {
  win.destroy();
  vi.clearAllMocks();
});

describe('what the app asks the computer for', () => {
  it('reports a link that no program could open', async () => {
    electron.shell.openExternal.mockRejectedValueOnce(new Error('no default browser'));
    await expect(page.openExternal('https://kimi.example/')).rejects.toThrow('no default browser');
    expect(vi.mocked(log.error).mock.calls).toEqual([['[kimi-desktop] openExternal failed: https://kimi.example/', expect.any(Error)]]);
    await expect(desktop.invokeAs(stranger, IPC.openExternal, 'https://evil.example/')).rejects.toThrow('unknown sender');
    expect(electron.shell.openExternal.mock.calls).toEqual([['https://kimi.example/']]);
  });

  it('collects diagnostics for a feedback only when the main page itself asks', async () => {
    expect(await page.collectFeedbackDiagnostics()).toMatchObject({ name: 'diagnostics.zip' });
    const plugin = new FakeContents();
    registerAppWebContents(plugin as never);
    for (const sender of [stranger, plugin]) await expect(desktop.invokeAs(sender, IPC.collectFeedbackDiagnostics)).rejects.toThrow('only available to the main window');
    expect(mocks.archive).toHaveBeenCalledTimes(1);
  });

  it('asks a provider for its models with the key the user entered, and tells a slow provider from an unreachable one', async () => {
    const request = { url: 'https://models.example/v1/models', headers: { Authorization: 'Bearer key-1' }, timeoutMs: 5_000 };
    electron.net.fetch.mockResolvedValueOnce(new Response('{"data":[]}', { status: 200 }));
    expect(await page.fetchProviderModels(request)).toEqual({ ok: true, status: 200, body: '{"data":[]}' });
    expect(electron.net.fetch).toHaveBeenCalledWith(request.url, expect.objectContaining({ method: 'GET', headers: request.headers }));
    electron.net.fetch.mockRejectedValueOnce(new DOMException('slow', 'TimeoutError'));
    expect(await page.fetchProviderModels(request)).toEqual({ ok: false, kind: 'timeout' });
    electron.net.fetch.mockRejectedValueOnce(new TypeError('no route'));
    expect(await page.fetchProviderModels(request)).toEqual({ ok: false, kind: 'network' });
    electron.net.fetch.mockClear();
    await expect(desktop.invokeAs(stranger, IPC.providerModelsFetch, request)).rejects.toThrow('unknown sender');
    await expect(desktop.invokeAs(win.webContents, IPC.providerModelsFetch, { ...request, url: 'file:///etc/passwd' })).rejects.toThrow('invalid request');
    expect(electron.net.fetch).not.toHaveBeenCalled();
  });

  it('uses the newest sign-in of the app for its own requests, never one from another page', async () => {
    electron.net.fetch.mockImplementation(async () => Response.json({ code: 0, data: { region: 'global' } }));
    setServerRegionSource('http://127.0.0.1:9', 'first');
    await page.updateServerCredential('second');
    await page.updateServerCredential('');
    await desktop.invokeAs(stranger, IPC.serverCredential, 'stolen');
    expect(serverRequestTarget()).toEqual({ baseUrl: 'http://127.0.0.1:9', authorization: 'Bearer second' });
  });

  it('keeps passwords out of the log of the page and ignores notes from other pages', () => {
    page.log('error', 'request failed: token=abc123');
    expect(mocks.writeLog).toHaveBeenCalledTimes(1);
    expect(mocks.writeLog.mock.lastCall![1]).toContain('request failed: token=[redacted]');
    desktop.sendAs(stranger, IPC.rendererLog, { level: 'error', message: 'noise' });
    expect(mocks.writeLog).toHaveBeenCalledTimes(1);
    page.track('action_invoked', { action: 'openSettings', source: 'menu' });
    page.track('action_invoked', { action: 'https://private.example/', source: 'menu' });
    page.track('made_up_event', { secret: 'x' });
    expect(mocks.track.mock.calls).toEqual([['action_invoked', { action: 'openSettings', source: 'menu' }]]);
  });

  it('writes user-confirmed Save As files and returns saved: false when cancelled', async () => {
    const targetPath = join(userData, 'exported-report.png');
    const payload = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0xff, 0x00]);
    electron.dialog.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: targetPath });

    const saved = await page.saveFile({
      defaultName: '../unsafe/report.png',
      bytes: payload,
      mimeType: 'image/png',
    });
    expect(saved).toEqual({ saved: true, fileName: 'exported-report.png' });
    expect(electron.dialog.showSaveDialog).toHaveBeenCalledWith(
      win,
      expect.objectContaining({ defaultPath: 'report.png' }),
    );
    expect(Buffer.from(readFileSync(targetPath)).equals(Buffer.from(payload))).toBe(true);

    electron.dialog.showSaveDialog.mockResolvedValueOnce({ canceled: true });
    const cancelled = await page.saveFile({
      defaultName: 'report.png',
      bytes: payload,
    });
    expect(cancelled).toEqual({ saved: false });

    await expect(
      desktop.invokeAs(stranger, IPC.saveFile, { defaultName: 'x.txt', bytes: payload }),
    ).rejects.toThrow('unknown sender');
  });
});

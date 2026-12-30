import { beforeAll, beforeEach, afterAll, afterEach, describe, expect, it, vi } from 'vitest';

const APPS = 'C:\\Users\\me\\AppData\\Local\\Microsoft\\WindowsApps';
const ALIAS = `${APPS}\\pwsh.exe`;
const WINDOWS_POWERSHELL = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';

const pty = vi.hoisted(() => ({ spawn: vi.fn() }));
const disk = vi.hoisted(() => ({ files: new Set<string>(), aliases: new Set<string>() }));
vi.mock('electron', async () => (await import('../helpers/electronApp')).electron);
vi.mock('node-pty', () => ({ spawn: pty.spawn }));
vi.mock('../../../src/main/system/shell-env', () => ({ startShellEnvProbe: () => Promise.resolve() }));
vi.mock('node:fs', async original => {
  const fs = await original<typeof import('node:fs')>();
  return {
    ...fs,
    existsSync: (path: string) => (path.startsWith('C:\\') ? disk.files.has(path) : fs.existsSync(path)),
    lstatSync: (path: string) => {
      if (!path.startsWith('C:\\')) return fs.lstatSync(path);
      if (disk.files.has(path) || disk.aliases.has(path)) return {};
      throw Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' });
    },
  };
});

import { registerSystemTerminalIpc } from '../../../src/main/ipc/handlers/systemTerminalIpc';
import '../../../src/main/ipc/preload';
import type { KimiDesktopApi } from '../../../src/main/ipc/preload';
import { killAllTerminals } from '../../../src/main/terminal/manager';
import { setMainWindow, type MainWindow } from '../../../src/main/window/window-registry';
import { desktop, FakeWindow } from '../helpers/electronApp';

let page: KimiDesktopApi;
let win: FakeWindow;

beforeAll(() => {
  vi.spyOn(process, 'platform', 'get').mockReturnValue('win32');
  pty.spawn.mockImplementation(() => {
    let end = () => {};
    return {
      pid: 100,
      write: () => {},
      resize: () => {},
      kill: () => { end(); },
      onData: () => {},
      onExit: (listener: (event: { exitCode: number }) => void) => { end = () => { listener({ exitCode: 0 }); }; },
    };
  });
  registerSystemTerminalIpc();
  page = desktop.api<KimiDesktopApi>('kimiDesktop');
});
afterAll(() => { vi.restoreAllMocks(); });
beforeEach(() => {
  pty.spawn.mockClear();
  vi.stubEnv('ProgramFiles', 'C:\\Program Files');
  vi.stubEnv('SystemRoot', 'C:\\Windows');
  vi.stubEnv('PATH', `C:\\Windows\\System32;${APPS}`);
  disk.files = new Set([WINDOWS_POWERSHELL]);
  disk.aliases = new Set();
  win = new FakeWindow();
  setMainWindow(win as unknown as MainWindow);
  desktop.usePage(win.webContents);
});
afterEach(() => {
  killAllTerminals();
  win.destroy();
  vi.unstubAllEnvs();
});

describe('a new terminal on Windows', () => {
  it('starts the PowerShell 7 that winget installed, which Node cannot look up as a file', async () => {
    disk.aliases.add(ALIAS);
    await page.createNativeTerminal();
    expect(pty.spawn.mock.calls.map(([file]) => file)).toEqual([ALIAS]);
  });

  it('starts Windows PowerShell when Windows refuses to run the PowerShell 7 it lists', async () => {
    disk.aliases.add(ALIAS);
    pty.spawn.mockImplementationOnce(() => { throw new Error('Cannot create process, error code: 1920'); });
    expect(await page.createNativeTerminal()).toMatchObject({ shell: 'powershell' });
    expect(pty.spawn.mock.calls.map(([file]) => file)).toEqual([ALIAS, WINDOWS_POWERSHELL]);
  });

  it('reports the failure when no shell starts', async () => {
    pty.spawn.mockImplementationOnce(() => { throw new Error('first'); }).mockImplementationOnce(() => { throw new Error('no shell starts'); });
    await expect(page.createNativeTerminal()).rejects.toThrow('no shell starts');
  });

  it('starts Windows PowerShell when there is no PowerShell 7', async () => {
    await page.createNativeTerminal();
    expect(pty.spawn.mock.calls.map(([file]) => file)).toEqual([WINDOWS_POWERSHELL]);
  });
});

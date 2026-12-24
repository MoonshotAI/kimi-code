import { mkdtempSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const pty = vi.hoisted(() => ({ spawn: vi.fn() }));
const processes = vi.hoisted(() => ({ read: vi.fn() }));
const loginShell = vi.hoisted(() => ({ settled: Promise.resolve() }));
vi.mock('electron', async () => (await import('../helpers/electronApp')).electron);
vi.mock('node-pty', () => ({ spawn: pty.spawn }));
vi.mock('../../../src/main/terminal/processes', async original => ({ ...(await original<object>()), readTerminalProcesses: processes.read }));
vi.mock('../../../src/main/system/shell-env', () => ({ startShellEnvProbe: () => loginShell.settled }));
vi.mock('../../../src/main/diagnostics/log', () => ({
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  redactUrlForLog: (url: string) => url,
  writeLog: vi.fn(),
  uptimeMs: () => 0,
}));

import { registerSystemTerminalIpc } from '../../../src/main/ipc/handlers/systemTerminalIpc';
import { IPC } from '../../../src/main/ipc/ipc-channels';
import '../../../src/main/ipc/preload';
import type { KimiDesktopApi } from '../../../src/main/ipc/preload';
import { bumpTerminalGeneration, createTerminalManager, killAllTerminals, waitForTerminalExits } from '../../../src/main/terminal/manager';
import { setMainWindow, type MainWindow } from '../../../src/main/window/window-registry';
import { desktop, electron, FakeContents, FakeWindow } from '../helpers/electronApp';

interface Shell {
  file: string;
  args: string[];
  options: { cwd: string; cols: number; rows: number; env: Record<string, string> };
  pid: number;
  typed: string[];
  sizes: Array<[number, number]>;
  killed: boolean;
  print: (text: string) => void;
  end: (code: number) => void;
}

let page: KimiDesktopApi;
let folder: string;
let win: FakeWindow;
let shells: Shell[] = [];

beforeAll(() => {
  vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin');
  folder = mkdtempSync(join(tmpdir(), 'kimi-desktop-terminal-'));
  pty.spawn.mockImplementation((file: string, args: string[], options: Shell['options']) => {
    const shell: Shell = { file, args, options, pid: 100 * (shells.length + 1), typed: [], sizes: [], killed: false, print: () => {}, end: () => {} };
    shells.push(shell);
    return {
      pid: shell.pid,
      write: (text: string) => { shell.typed.push(text); },
      resize: (cols: number, rows: number) => { shell.sizes.push([cols, rows]); },
      kill: () => { shell.killed = true; },
      onData: (listener: Shell['print']) => { shell.print = listener; },
      onExit: (listener: (event: { exitCode: number }) => void) => { shell.end = exitCode => { listener({ exitCode }); }; },
    };
  });
  registerSystemTerminalIpc();
  page = desktop.api<KimiDesktopApi>('kimiDesktop');
});
afterAll(() => {
  vi.restoreAllMocks();
  rmSync(folder, { recursive: true, force: true });
});
beforeEach(() => {
  vi.stubEnv('SHELL', '/bin/fish');
  vi.stubEnv('LANG', undefined);
  vi.stubEnv('LC_ALL', undefined);
  shells = [];
  win = new FakeWindow();
  setMainWindow(win as unknown as MainWindow);
  desktop.usePage(win.webContents);
});
afterEach(() => {
  killAllTerminals();
  for (const shell of shells) shell.end(0);
  win.destroy();
  vi.unstubAllEnvs();
});

describe('a terminal in the app', () => {
  it('starts the login shell in the project folder, carries typing and output, and reports the end of that shell only', async () => {
    electron.app.getLocale.mockReturnValueOnce('zh-CN');
    const first = await page.createNativeTerminal({ cwd: folder, cols: 100, rows: 30 });
    const second = await page.createNativeTerminal({ cwd: join(folder, 'deleted'), cols: 9000, rows: 0 });
    expect([first, second]).toMatchObject([{ shell: 'fish', cwd: folder }, { shell: 'fish', cwd: homedir() }]);
    expect(shells.map(shell => [shell.file, shell.args, shell.options.cwd, shell.options.cols, shell.options.rows, shell.options.env['LANG']])).toEqual([
      ['/bin/fish', [], folder, 100, 30, 'zh_CN.UTF-8'], ['/bin/fish', [], homedir(), 500, 1, 'en_US.UTF-8'],
    ]);
    const printed: Array<[string, string]> = [];
    const ended: Array<[string, number | null]> = [];
    const stops = [page.onNativeTerminalOutput((id, text) => { printed.push([id, text]); }), page.onNativeTerminalExit((id, code) => { ended.push([id, code]); })];
    page.nativeTerminalInput(second.id, 'ls\r');
    page.nativeTerminalResize(second.id, 120, 40);
    shells[1]!.print('README.md');
    expect([shells[0]!.typed, shells[1]!.typed, shells[1]!.sizes, printed]).toEqual([[], ['ls\r'], [[120, 40]], [[second.id, 'README.md']]]);

    shells[1]!.end(3);
    page.nativeTerminalInput(second.id, 'again');
    expect(ended).toEqual([[second.id, 3]]);
    expect(shells[1]!.typed).toEqual(['ls\r']);
    page.closeNativeTerminal(first.id);
    shells[0]!.print('too late');
    shells[0]!.end(0);
    expect(shells.map(shell => shell.killed)).toEqual([true, false]);
    expect([printed, ended]).toEqual([[[second.id, 'README.md']], [[second.id, 3]]]);
    for (const stop of stops) stop();
  });

  it('opens in the home folder at a normal size when the app names no folder', async () => {
    expect(await page.createNativeTerminal()).toMatchObject({ shell: 'fish', cwd: homedir() });
    for (const nothing of [undefined, null]) expect(await desktop.invokeAs(win.webContents, IPC.terminalCreate, nothing)).toMatchObject({ shell: 'fish', cwd: homedir() });
    expect(shells.map(shell => [shell.options.cwd, shell.options.cols, shell.options.rows])).toEqual(Array.from({ length: 3 }, () => [homedir(), 80, 24]));
  });

  it('starts the installed terminal program the first time and again for the next terminal', async () => {
    const printed: string[] = [];
    const manager = createTerminalManager({ platform: 'linux', env: { SHELL: '/bin/zsh' }, homeDir: folder, pushOutput: (id, text) => { printed.push(`${id} ${text}`); } });
    const [first, second] = [await manager.create(), await manager.create()];
    expect(shells.map(shell => [shell.file, shell.options.cwd])).toEqual([['/bin/zsh', folder], ['/bin/zsh', folder]]);
    manager.write(second.id, 'pwd\r');
    shells[0]!.print('ready');
    expect([shells[0]!.typed, shells[1]!.typed, printed]).toEqual([[], ['pwd\r'], [`${first.id} ready`]]);
    manager.killAll();
    expect(shells.map(shell => shell.killed)).toEqual([true, true]);
  });

  it('opens a remote folder over SSH with the chosen key', async () => {
    const remote = await page.createNativeTerminal({ cwd: "/srv/it's here", ssh: { host: 'dev@box', identityFile: '/keys/id' } });
    expect(remote).toMatchObject({ shell: 'ssh', cwd: "/srv/it's here" });
    expect(shells[0]!.args.slice(-7)).toEqual(['-i', '/keys/id', '-o', 'IdentitiesOnly=yes', '--', 'dev@box', `cd '/srv/it'\\''s here'; exec "\${SHELL:-/bin/sh}" -l`]);
    expect(shells[0]!.options.cwd).toBe(homedir());
  });

  it('says which program each terminal is running, and which terminals are gone', async () => {
    const [busy, idle] = [await page.createNativeTerminal({ cwd: folder }), await page.createNativeTerminal({ cwd: folder })];
    processes.read.mockResolvedValueOnce([
      { pid: 100, ppid: 1, pgid: 100, foregroundGroup: 7, binary: 'fish' }, { pid: 7, ppid: 100, pgid: 7, foregroundGroup: 7, binary: 'vim' }, { pid: 200, ppid: 1, pgid: 200, foregroundGroup: 200, binary: 'fish' },
    ]);
    expect(await page.inspectNativeTerminals!([busy.id, idle.id, busy.id, 'closed-long-ago'])).toEqual([
      { id: busy.id, state: 'busy', binary: 'vim', cwd: folder, processes: [{ pid: 7, binary: 'vim' }] },
      { id: idle.id, state: 'idle', binary: 'fish', cwd: folder, processes: [] },
      { id: 'closed-long-ago', state: 'exited', binary: '', cwd: '', processes: [] },
    ]);
    processes.read.mockRejectedValueOnce(new Error('ps is not allowed'));
    expect(await page.inspectNativeTerminals!([idle.id])).toMatchObject([{ id: idle.id, state: 'unknown' }]);
    processes.read.mockClear();
    expect(await page.inspectNativeTerminals!(['closed-long-ago'])).toMatchObject([{ state: 'exited' }]);
    expect(processes.read).not.toHaveBeenCalled();
  });

  it.each<[string, unknown]>([
    ['nothing', null], ['a state that does not exist', [{ id: 'one', state: 'asleep', binary: 'fish', cwd: '/', processes: [] }]], ['a program without a number', [{ id: 'one', state: 'busy', binary: 'vim', cwd: '/', processes: [{ binary: 'vim' }] }]], ['a hole in the list of programs', [{ id: 'one', state: 'busy', binary: 'vim', cwd: '/', processes: [null] }]],
  ])('reports a list of programs it cannot read: %s', async (_name, broken) => {
    const invoke = vi.spyOn(electron.ipcRenderer, 'invoke').mockResolvedValueOnce(broken);
    await expect(page.inspectNativeTerminals!(['one'])).rejects.toThrow('Invalid terminal activity response');
    invoke.mockRestore();
  });

  it('does not leave a shell behind when the page reloads while one is starting', async () => {
    let ready = () => {};
    loginShell.settled = new Promise(resolve => { ready = resolve; });
    const starting = page.createNativeTerminal({ cwd: folder });
    bumpTerminalGeneration();
    ready();
    await expect(starting).rejects.toThrow('superseded');
    expect(shells).toEqual([]);
    const open = await page.createNativeTerminal({ cwd: folder });
    const drained = waitForTerminalExits(5_000);
    page.closeNativeTerminal(open.id);
    shells[0]!.end(0);
    expect(await drained).toBe(true);
    expect(waitForTerminalExits(5_000)).toBeNull();
  });
});

describe('a page that must not have a terminal', () => {
  it('cannot start one or look into the running ones', async () => {
    const open = await page.createNativeTerminal({ cwd: folder });
    const stranger = new FakeContents();
    await expect(desktop.invokeAs(stranger, IPC.terminalCreate, { cwd: folder })).rejects.toThrow('unknown sender');
    await expect(desktop.invokeAs(stranger, IPC.terminalInspect, [open.id])).rejects.toThrow('unknown sender');
    expect(shells).toHaveLength(1);
  });

  it.each<[string, string, unknown]>([
    ['typing without a terminal', IPC.terminalInput, { id: '', data: 'rm' }], ['typing that is not text', IPC.terminalInput, { id: 'open', data: 5 }], ['an empty message', IPC.terminalInput, null],
    ['a size that is not a number', IPC.terminalResize, { id: 'open', cols: '80', rows: 24 }], ['half a size', IPC.terminalResize, { id: 'open', cols: 80 }], ['a size for nothing', IPC.terminalResize, { id: '', cols: 80, rows: 24 }], ['a list as size', IPC.terminalResize, []], ['a size without a message', IPC.terminalResize, null],
    ['closing nothing', IPC.terminalClose, { id: '' }], ['closing without a message', IPC.terminalClose, null],
  ])('changes nothing with %s', async (_name, channel, payload) => {
    const open = await page.createNativeTerminal({ cwd: folder });
    const message = payload !== null && !Array.isArray(payload) && (payload as { id: string }).id === 'open' ? { ...(payload as object), id: open.id } : payload;
    desktop.sendAs(win.webContents, channel, message);
    expect(shells[0]).toMatchObject({ typed: [], sizes: [], killed: false });
  });

  it.each<[string, unknown]>([['no list', 'open'], ['an empty name', ['']], ['too many names', Array.from({ length: 513 }, (_, at) => `t${at}`)]])('gets no process list for %s', async (_name, ids) => {
    await expect(desktop.invokeAs(win.webContents, IPC.terminalInspect, ids)).rejects.toThrow('invalid terminal ids');
  });
});

import { EventEmitter } from 'node:events';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ spawn: vi.fn() }));
vi.mock('node:child_process', async original => ({ ...(await original<object>()), spawn: mocks.spawn }));

import { openInApp } from '../../../src/main/system/open-in';

class Program extends EventEmitter {
  readonly stderr = new EventEmitter();
  readonly unref = vi.fn();
}

let program: Program;
beforeEach(() => {
  program = new Program();
  mocks.spawn.mockReset().mockImplementation(() => program);
});

describe('opening a folder in a program on macOS', () => {
  it.each<[string, () => void, unknown]>([
    ['opens it', () => { program.emit('close', 0); }, { ok: true }],
    ['shows what the system said when it refuses', () => {
      program.stderr.emit('data', Buffer.from('Unable to find application'));
      program.stderr.emit('data', Buffer.from(' named Terminal\n'));
      program.emit('close', 1);
    }, { ok: false, error: 'Unable to find application named Terminal' }],
    ['says so when it fails without a reason', () => { program.emit('close', 2); }, { ok: false, error: 'open exited with code 2' }],
    ['says so when the launcher itself is missing', () => { program.emit('error', new Error('spawn open ENOENT')); }, { ok: false, error: 'spawn open ENOENT' }],
  ])('%s', async (_name, finish, expected) => {
    const opening = openInApp('terminal', '/work/site', { platform: 'darwin' });
    expect(mocks.spawn.mock.calls.map(call => call.slice(0, 2))).toEqual([['open', ['-b', 'com.apple.Terminal', '/work/site']]]);
    finish();
    expect(await opening).toEqual(expected);
  });
});

describe('opening something in a program on Windows', () => {
  const start = (id: string, target: string, installed: string) => openInApp(id, target, {
    platform: 'win32',
    env: { ProgramFiles: 'C:\\Program Files', LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local' },
    exists: path => path.endsWith(installed),
    queryReg: async () => null,
    isDir: () => true,
  });

  it.each([
    ['vscode-insiders', 'Code - Insiders.exe', 'C:\\work'],
    ['cursor', 'Cursor.exe', 'C:\\work'],
    ['zed', 'Zed.exe', 'C:\\work'],
    ['edge', 'msedge.exe', 'C:\\work\\a.html'],
    ['firefox', 'firefox.exe', 'C:\\work\\a.html'],
    ['brave', 'brave.exe', 'C:\\work\\a.html'],
  ])('starts %s on its own, so that it outlives the app', async (id, exe, target) => {
    const opening = start(id, target, exe);
    await vi.waitFor(() => { expect(mocks.spawn).toHaveBeenCalledTimes(1); });
    const [command, args, options] = mocks.spawn.mock.lastCall as [string, string[], object];
    expect([basename(command), args, options]).toEqual([exe, [target], { detached: true, stdio: 'ignore' }]);
    program.emit('spawn');
    expect(await opening).toEqual({ ok: true });
    expect(program.unref).toHaveBeenCalledTimes(1);
  });

  it('reports a program that cannot be started', async () => {
    const opening = start('cursor', 'C:\\work', 'Cursor.exe');
    await vi.waitFor(() => { expect(mocks.spawn).toHaveBeenCalledTimes(1); });
    program.emit('error', new Error('access denied'));
    expect(await opening).toEqual({ ok: false, error: 'access denied' });
    mocks.spawn.mockImplementationOnce(() => { throw new Error('blocked by policy'); });
    expect(await start('cursor', 'C:\\work', 'Cursor.exe')).toEqual({ ok: false, error: 'blocked by policy' });
    expect(await start('cursor', 'C:\\work', 'nothing.exe')).toEqual({ ok: false, error: 'Cursor is not installed' });
  });
});

it('says that a file is gone instead of asking the system to open it', async () => {
  const openPath = vi.fn(async () => '');
  const shell = { openPath, showItemInFolder: vi.fn() };
  expect(await openInApp('system', join(tmpdir(), 'kimi-no-such-folder', 'photo.png'), { platform: 'darwin', shell })).toEqual({ ok: false, error: 'path does not exist' });
  expect(openPath).not.toHaveBeenCalled();
});

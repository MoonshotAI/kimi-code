import { promisify } from 'node:util';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { deferred } from '../src/fixtures/wait';

const execFileAsync = vi.fn();

vi.mock('node:child_process', () => ({
  execFile: Object.assign(vi.fn(), { [promisify.custom]: execFileAsync }),
}));

const platformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform')!;

function isCompiler(command: string): boolean {
  return command.endsWith('csc.exe');
}

async function loadFixture() {
  return import('../src/fixtures/windows-file-owners');
}

describe('windowsFileOwners', () => {
  beforeEach(() => {
    vi.resetModules();
    execFileAsync.mockReset();
    Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' });
  });

  afterEach(() => {
    Object.defineProperty(process, 'platform', platformDescriptor);
    vi.unstubAllEnvs();
  });

  it('compiles the helper once per process and gives every query the full query budget', async () => {
    execFileAsync.mockImplementation(async (command: string) => {
      if (isCompiler(command)) return { stdout: '' };
      return { stdout: '5804@123450\n' };
    });
    const { windowsFileOwners } = await loadFixture();

    const [first, second] = await Promise.all([
      windowsFileOwners('C:\\work\\a.txt'),
      windowsFileOwners('C:\\work\\b.txt'),
    ]);
    const third = await windowsFileOwners('C:\\work\\c.txt');

    expect(first).toEqual([{ pid: 5804, started: '123450' }]);
    expect(second).toEqual(first);
    expect(third).toEqual(first);

    const compileCalls = execFileAsync.mock.calls.filter(([command]) => isCompiler(String(command)));
    const queryCalls = execFileAsync.mock.calls.filter(([command]) => !isCompiler(String(command)));
    expect(compileCalls).toHaveLength(1);
    expect(compileCalls[0]?.[2]).toMatchObject({ windowsHide: true, timeout: 20_000 });
    expect(queryCalls).toHaveLength(3);
    for (const [, args, options] of queryCalls) {
      expect(args).toHaveLength(1);
      expect(options).toMatchObject({ windowsHide: true, timeout: 4_000 });
    }
  });

  it('does not subtract a slow compile from the query budget', async () => {
    const compileGate = deferred();
    execFileAsync.mockImplementation(async (command: string) => {
      if (isCompiler(command)) {
        await compileGate.promise;
        return { stdout: '' };
      }
      return { stdout: '42@900\n' };
    });
    const { windowsFileOwners } = await loadFixture();

    const pending = windowsFileOwners('C:\\work\\locked.txt');
    await vi.waitFor(() => {
      expect(execFileAsync.mock.calls.some(([command]) => isCompiler(String(command)))).toBe(true);
    });
    compileGate.resolve(undefined);
    await expect(pending).resolves.toEqual([{ pid: 42, started: '900' }]);
    const queryCall = execFileAsync.mock.calls.find(([command]) => !isCompiler(String(command)));
    expect(queryCall?.[2]).toMatchObject({ timeout: 4_000 });
  });

  it('retries compilation after a compile timeout without caching the failure', async () => {
    let failCompile = true;
    execFileAsync.mockImplementation(async (command: string) => {
      if (isCompiler(command)) {
        if (failCompile) throw Object.assign(new Error('killed'), { killed: true });
        return { stdout: '' };
      }
      return { stdout: '7@70\n' };
    });
    const { windowsFileOwners, FileOwnerError } = await loadFixture();

    const failure = await windowsFileOwners('C:\\work\\locked.txt').catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(FileOwnerError);
    expect((failure as InstanceType<typeof FileOwnerError>).message).toBe('compile/timeout');
    expect((failure as InstanceType<typeof FileOwnerError>).timedOut).toBe(true);

    failCompile = false;
    await expect(windowsFileOwners('C:\\work\\locked.txt')).resolves.toEqual([{ pid: 7, started: '70' }]);
    expect(execFileAsync.mock.calls.filter(([command]) => isCompiler(String(command)))).toHaveLength(2);
  });

  it('still reports a hung Restart Manager query as query/timeout and reuses the compiled helper', async () => {
    let failQuery = true;
    execFileAsync.mockImplementation(async (command: string) => {
      if (isCompiler(command)) return { stdout: '' };
      if (failQuery) throw Object.assign(new Error('killed'), { killed: true });
      return { stdout: '8@80\r\n' };
    });
    const { windowsFileOwners, FileOwnerError } = await loadFixture();

    const failure = await windowsFileOwners('C:\\work\\locked.txt').catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(FileOwnerError);
    expect((failure as InstanceType<typeof FileOwnerError>).message).toBe('query/timeout');
    expect((failure as InstanceType<typeof FileOwnerError>).timedOut).toBe(true);

    failQuery = false;
    await expect(windowsFileOwners('C:\\work\\locked.txt')).resolves.toEqual([{ pid: 8, started: '80' }]);
    expect(execFileAsync.mock.calls.filter(([command]) => isCompiler(String(command)))).toHaveLength(1);
  });
});

describe('windowsDirectoryHolders', () => {
  beforeEach(() => {
    vi.resetModules();
    execFileAsync.mockReset();
    Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' });
  });

  afterEach(() => {
    Object.defineProperty(process, 'platform', platformDescriptor);
  });

  it('uses its own helper, compiled ahead of the first query, and keeps names that are not ASCII', async () => {
    execFileAsync.mockImplementation(async (command: string) => ({
      stdout: isCompiler(command) ? '' : '12@340\tgit\tC:\\work 测\\tree\r\n',
    }));
    const { prepareWindowsDirectoryHolders, windowsDirectoryHolders, windowsFileOwners } = await loadFixture();

    await prepareWindowsDirectoryHolders();
    await expect(windowsDirectoryHolders('C:/work 测/tree')).resolves.toEqual([
      { pid: 12, started: '340', image: 'git', cwd: 'C:\\work 测\\tree' },
    ]);
    await windowsFileOwners('C:\\work\\a.txt').catch(() => undefined);

    const sources = execFileAsync.mock.calls.filter(([command]) => isCompiler(String(command))).map(([, args]) => (args as string[]).at(-1)!.split(/[\\/]/).at(-1));
    expect(sources).toEqual(['windows-directory-holders.cs', 'windows-file-owners.cs']);
    const query = execFileAsync.mock.calls.find(([, args]) => (args as string[])[0]?.includes('测'));
    expect(query?.[1]).toEqual(['C:\\work 测\\tree']);
  });
});

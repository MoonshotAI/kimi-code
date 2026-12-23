import { execFileSync, spawnSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir, userInfo } from 'node:os';
import { delimiter, join } from 'node:path';

import { bashPathOf } from '@moonshot-ai/testkit/fixtures';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { resolveProgramPath } from '#/environment/programPath';

import { resolveLauncher } from '#/remote/client/launchers';

async function writeLauncherCommand(directory: string, name: string): Promise<string> {
  const program = join(directory, process.platform === 'win32' ? `${name}.cmd` : name);
  await writeFile(program, process.platform === 'win32' ? '@echo off\r\nexit /b 0\r\n' : '#!/bin/sh\nexit 0\n');
  await chmod(program, 0o755);
  return program;
}

function onWindows<T>(run: () => T): T {
  const descriptor = Object.getOwnPropertyDescriptor(process, 'platform')!;
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
  try {
    return run();
  } finally {
    Object.defineProperty(process, 'platform', descriptor);
  }
}

describe('launcher lowering', () => {
  it('lowers ssh to the fixed argv shape', () => {
    expect(resolveLauncher({ type: 'ssh', host: 'dev-box' })).toEqual({
      program: 'ssh',
      args: [
        '-T',
        '-o',
        'BatchMode=yes',
        '-o',
        'ConnectTimeout=10',
        '-o',
        'ServerAliveInterval=15',
        '-o',
        'ServerAliveCountMax=3',
        '-o',
        'StrictHostKeyChecking=accept-new',
        'dev-box',
        `"$HOME"'/.kimi-code/bin/kimi' 'exec-server' '--listen' 'stdio'`,
      ],
    });
  });

  it('enables one password prompt only for the interactive retry', () => {
    const resolved = resolveLauncher({ type: 'ssh', host: 'dev-box' }, true);
    expect(resolved.args).toEqual([
      '-T',
      '-o',
      'BatchMode=no',
      '-o',
      'NumberOfPasswordPrompts=1',
      '-o',
      'ConnectTimeout=10',
      '-o',
      'ServerAliveInterval=15',
      '-o',
      'ServerAliveCountMax=3',
      '-o',
      'StrictHostKeyChecking=accept-new',
      'dev-box',
      `"$HOME"'/.kimi-code/bin/kimi' 'exec-server' '--listen' 'stdio'`,
    ]);
  });
});

describe('docker launcher lowering', () => {
  it('runs the executor in the named container, on the configured docker context when there is one', () => {
    expect(resolveLauncher({ type: 'docker', container: 'web', remoteBin: '/opt/kimi' })).toMatchObject({
      program: 'docker',
      args: ['exec', '-i', 'web', 'sh', '-c', `exec '/opt/kimi' 'exec-server' '--listen' 'stdio'`],
    });
    expect(resolveLauncher({ type: 'docker', container: 'web', context: 'staging', remoteBin: '/opt/kimi' }).args).toEqual(
      ['--context', 'staging', 'exec', '-i', 'web', 'sh', '-c', `exec '/opt/kimi' 'exec-server' '--listen' 'stdio'`],
    );
  });
});

describe('launcher operand validation', () => {
  it('rejects an ssh host that would be parsed as an option', () => {
    expect(() => resolveLauncher({ type: 'ssh', host: '-oProxyCommand=./pwn' })).toThrow(
      /ssh host must not start with '-'/,
    );
    expect(() => resolveLauncher({ type: 'ssh', host: '' })).toThrow(/ssh host must not be empty/);
  });

  it('rejects a docker container that would be parsed as a flag', () => {
    expect(() => resolveLauncher({ type: 'docker', container: '-v' })).toThrow(
      /docker container must not start with '-'/,
    );
    expect(() => resolveLauncher({ type: 'docker', container: '' })).toThrow(
      /docker container must not be empty/,
    );
  });
});

describe('ssh remote command quoting', () => {
  it('quotes shell metacharacters in remoteBin against remote re-parsing', () => {
    const resolved = resolveLauncher({ type: 'ssh', host: 'dev-box', remoteBin: '/opt/$(whoami)/kimi' });
    expect(resolved.args.at(-1)).toBe(`'/opt/$(whoami)/kimi' 'exec-server' '--listen' 'stdio'`);
  });

  it('invokes a bare executor name without POSIX-only quoting', () => {
    expect(resolveLauncher({ type: 'ssh', host: 'dev-box', remoteBin: 'kimi' }).args.at(-1)).toBe(
      'kimi exec-server --listen stdio',
    );
    expect(resolveLauncher({ type: 'ssh', host: 'dev-box', remoteBin: 'kimi.exe' }).args.at(-1)).toBe(
      'kimi.exe exec-server --listen stdio',
    );
    expect(resolveLauncher({ type: 'ssh', host: 'dev-box', remoteBin: 'kimi-dev' }).args.at(-1)).toBe(
      'kimi-dev exec-server --listen stdio',
    );
  });

  it.each(['if', 'time', 'done'])('keeps POSIX quoting for reserved word %s', (remoteBin) => {
    expect(resolveLauncher({ type: 'ssh', host: 'dev-box', remoteBin }).args.at(-1)).toBe(
      `'${remoteBin}' 'exec-server' '--listen' 'stdio'`,
    );
  });

  it('keeps tilde prefixes expandable while quoting the remainder', () => {
    expect(resolveLauncher({ type: 'ssh', host: 'dev-box', remoteBin: '~/bin/kimi' }).args.at(-1)).toBe(
      `"$HOME"'/bin/kimi' 'exec-server' '--listen' 'stdio'`,
    );
    expect(resolveLauncher({ type: 'ssh', host: 'dev-box', remoteBin: '~/bin dir/kimi' }).args.at(-1)).toBe(
      `"$HOME"'/bin dir/kimi' 'exec-server' '--listen' 'stdio'`,
    );
    expect(resolveLauncher({ type: 'ssh', host: 'dev-box', remoteBin: '~deploy/bin/kimi' }).args.at(-1)).toBe(
      `~deploy/'bin/kimi' 'exec-server' '--listen' 'stdio'`,
    );
    expect(resolveLauncher({ type: 'ssh', host: 'dev-box', remoteBin: '~' }).args.at(-1)).toBe(
      `"$HOME" 'exec-server' '--listen' 'stdio'`,
    );
    expect(resolveLauncher({ type: 'ssh', host: 'dev-box', remoteBin: '~deploy' }).args.at(-1)).toBe(
      `~deploy 'exec-server' '--listen' 'stdio'`,
    );
    expect(resolveLauncher({ type: 'ssh', host: 'dev-box', remoteBin: '~deploy/' }).args.at(-1)).toBe(
      `~deploy/ 'exec-server' '--listen' 'stdio'`,
    );
    expect(resolveLauncher({ type: 'ssh', host: 'dev-box', remoteBin: '~deploy; reboot' }).args.at(-1)).toBe(
      `'~deploy; reboot' 'exec-server' '--listen' 'stdio'`,
    );
  });

  it('escapes single quotes inside remoteBin', () => {
    const resolved = resolveLauncher({ type: 'ssh', host: 'dev-box', remoteBin: `/opt/it's/kimi` });
    expect(resolved.args.at(-1)).toBe(`'/opt/it'\\''s/kimi' 'exec-server' '--listen' 'stdio'`);
  });
});

describe('ssh remote command tilde expansion through a local shell', () => {
  function expandBinWord(command: string, env?: NodeJS.ProcessEnv): string {
    const binWord = command.split(' ')[0]!;
    return execFileSync('sh', ['-c', `printf '%s' ${binWord}`], { encoding: 'utf8', env });
  }

  it('expands the default remoteBin via $HOME', () => {
    const command = resolveLauncher({ type: 'ssh', host: 'dev-box' }).args.at(-1)!;
    expect(expandBinWord(command)).toBe(`${bashPathOf(process.env['HOME']!)}/.kimi-code/bin/kimi`);
  });

  it('expands a ~user remoteBin via tilde expansion', () => {
    const { username, homedir } = userInfo();
    const command = resolveLauncher({ type: 'ssh', host: 'dev-box', remoteBin: `~${username}/bin/kimi` }).args.at(-1)!;
    expect(expandBinWord(command, { ...process.env, HOME: homedir })).toBe(`${bashPathOf(homedir)}/bin/kimi`);
  });
});

describe('complete SSH executor commands', () => {
  it.each(['exit 1', 'exit 23'])('preserves executor failure without a second launch: %s', async (exit) => {
    const dir = await mkdtemp(join(tmpdir(), 'kimi-executor-exit-'));
    try {
      const bin = join(dir, 'kimi');
      const calls = join(dir, 'calls');
      await writeFile(bin, `#!/bin/sh\nprintf 'called\\n' >> "$CALLS"\n${exit}\n`);
      await chmod(bin, 0o700);
      const command = resolveLauncher({ type: 'ssh', host: 'example.test', remoteBin: bashPathOf(bin) }).args.at(-1)!;
      const result = spawnSync('sh', ['-c', command], { env: { ...process.env, CALLS: bashPathOf(calls) }, encoding: 'utf8' });
      expect(result.status).toBe(Number(exit.slice(5)));
      expect(result.stderr).toBe('');
      expect(await readFile(calls, 'utf8')).toBe('called\n');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  for (const name of [
    process.platform === 'win32' ? '$(printf INJECTED)' : '$(printf INJECTED >&2)',
    process.platform === 'win32' ? '`printf INJECTED`' : '`printf INJECTED >&2`',
    'a"b',
    "it's",
    'a b',
  ]) {
    it.skipIf(process.platform === 'win32' && name.includes('"'))(`executes the literal path containing ${name}`, async () => {
      const dir = await mkdtemp(join(tmpdir(), 'kimi-executor-literal-'));
      try {
        const bin = join(dir, name);
        await writeFile(bin, '#!/bin/sh\nprintf "%s\\n" "$@"\n');
        await chmod(bin, 0o700);
        const command = resolveLauncher({ type: 'ssh', host: 'example.test', remoteBin: bashPathOf(bin) }).args.at(-1)!;
        const result = spawnSync('sh', ['-c', command], { encoding: 'utf8' });
        expect(result.status).toBe(0);
        expect(result.stderr).toBe('');
        expect(result.stdout).toBe('exec-server\n--listen\nstdio\n');
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    });
  }

  it.each([
    [undefined, "($env:USERPROFILE + '/.kimi-code/bin/kimi.exe')"],
    ['~/bin dir/kimi.exe', "($env:USERPROFILE + '/bin dir/kimi.exe')"],
    [String.raw`C:\Program Files\it's $env:PATH $(whoami) & Kimi\kimi.exe`, String.raw`'C:\Program Files\it''s $env:PATH $(whoami) & Kimi\kimi.exe'`],
  ])('encodes the entire Windows script with a literal executable: %s', (remoteBin, executable) => {
    const command = resolveLauncher({ type: 'ssh', host: 'example.test', remoteBin }, false, 'windows').args.at(-1)!;
    expect(command).toMatch(/^powershell -NoLogo -NoProfile -NonInteractive -EncodedCommand [A-Za-z0-9+/=]+$/);
    const script = Buffer.from(command.split(' ').at(-1)!, 'base64').toString('utf16le');
    expect(script).toBe(`$ErrorActionPreference = 'Stop'; & ${executable} exec-server --listen stdio; exit $LASTEXITCODE`);
  });
});

describe('command launcher environment', () => {
  it('resolves a bare command against the configured PATH', async () => {
    const sandbox = await mkdtemp(join(tmpdir(), 'remote-exec-configured-path-'));
    try {
      const program = await writeLauncherCommand(sandbox, 'sandbox');
      const resolved = resolveLauncher({
        type: 'command',
        program: 'sandbox',
        env: { PATH: sandbox },
      });
      expect(resolved.program).toBe(program);
    } finally {
      await rm(sandbox, { recursive: true, force: true });
    }
  });

  it('drops host secrets from the resolved command launcher env', () => {
    vi.stubEnv('REMOTE_EXEC_TEST_LLM_KEY', 'secret');
    const resolved = resolveLauncher({ type: 'command', program: process.execPath });
    expect(resolved.env?.['REMOTE_EXEC_TEST_LLM_KEY']).toBeUndefined();
    expect(resolved.env?.['PATH']).toBe(process.env['PATH']);
    expect(resolved.env?.['HOME']).toBe(process.env['HOME']);
  });
});

describe('command launcher executor invocation', () => {
  it('appends the default remoteBin and exec-server after the transport args', () => {
    const resolved = resolveLauncher({ type: 'command', program: process.execPath, args: ['ssh', 'i-1', '--'] });
    expect(resolved.args).toEqual(['ssh', 'i-1', '--', '~/.kimi-code/bin/kimi', 'exec-server']);
  });

  it('appends a configured remoteBin', () => {
    const resolved = resolveLauncher({
      type: 'command',
      program: process.execPath,
      args: ['exec', '-i', 'dev-pod', '--'],
      remoteBin: '/root/.kimi-code/bin/kimi',
    });
    expect(resolved.args).toEqual(['exec', '-i', 'dev-pod', '--', '/root/.kimi-code/bin/kimi', 'exec-server']);
  });

  it('appends to an empty argv', () => {
    expect(resolveLauncher({ type: 'command', program: process.execPath }).args).toEqual([
      '~/.kimi-code/bin/kimi',
      'exec-server',
    ]);
  });

  it.each([
    [['ssh', 'i-1', '--', '/opt/kimi', 'exec-server']],
    [['ssh', 'i-1', '--', '/opt/kimi', 'exec-server', '--listen', 'stdio']],
    [['compute', 'ssh', 'dev-vm', '--command', '~/.kimi-code/bin/kimi exec-server']],
    [['compute', 'ssh', 'dev-vm', '--command=~/.kimi-code/bin/kimi exec-server']],
  ])('leaves argv that already invokes exec-server untouched: %j', (args) => {
    expect(resolveLauncher({ type: 'command', program: process.execPath, args, remoteBin: '/ignored' }).args).toEqual(args);
  });

  it('does not mistake an operand that merely contains exec-server for an invocation', () => {
    const resolved = resolveLauncher({ type: 'command', program: process.execPath, args: ['ssh', 'my-exec-server-01', '--'] });
    expect(resolved.args.slice(-2)).toEqual(['~/.kimi-code/bin/kimi', 'exec-server']);
  });

  it('rejects a remoteBin that would read as an option', () => {
    expect(() => resolveLauncher({ type: 'command', program: process.execPath, remoteBin: '--version' })).toThrow(
      "remote bin must not start with '-'",
    );
  });
});

describe('command program PATH resolution', () => {
  let sandbox: string;
  let pathDir: string;
  let cwdDir: string;
  let pathextDir: string;
  let sandboxBin: string;
  let smuggledBin: string;

  beforeAll(async () => {
    sandbox = await mkdtemp(join(tmpdir(), 'remote-exec-path-'));
    pathDir = join(sandbox, 'path-dir');
    cwdDir = join(sandbox, 'cwd-dir');
    await mkdir(pathDir);
    await mkdir(cwdDir);
    sandboxBin = await writeLauncherCommand(pathDir, 'sandbox');
    await writeFile(join(pathDir, 'not-executable'), 'x');
    await chmod(join(pathDir, 'not-executable'), 0o644);
    smuggledBin = await writeLauncherCommand(cwdDir, 'smuggled');
    pathextDir = join(sandbox, 'pathext-dir');
    await mkdir(pathextDir);
    for (const name of ['tool.exe', 'tool.cmd']) {
      await writeFile(join(pathextDir, name), 'executable');
      await chmod(join(pathextDir, name), 0o755);
    }
  });

  afterAll(async () => {
    await rm(sandbox, { recursive: true, force: true });
  });

  it.each(['windows-launcher', 'windows-launcher.exe', 'windows-launcher.EXE'])('resolves Windows launcher %s without doubling its extension', async (program) => {
    await writeFile(join(pathDir, 'windows-launcher.exe'), 'executable');
    await chmod(join(pathDir, 'windows-launcher.exe'), 0o755);
    await writeFile(join(pathDir, 'windows-launcher.EXE'), 'executable');
    await chmod(join(pathDir, 'windows-launcher.EXE'), 0o755);
    vi.stubEnv('PATHEXT', '.EXE;.CMD');
    onWindows(() => {
      expect(resolveProgramPath(program, { cwd: cwdDir, pathEnv: pathDir }).toLowerCase()).toBe(join(pathDir, 'windows-launcher.exe').toLowerCase());
      expect(() => resolveProgramPath(program, { cwd: pathDir, pathEnv: pathDir })).toThrow(/refusing cwd match/);
      expect(() => resolveProgramPath(program, { cwd: sandbox.toUpperCase(), pathEnv: pathDir })).toThrow(/refusing cwd match/);
    });
  });

  function resolveToolOnWindows(pathext: string | undefined): string {
    vi.stubEnv('PATHEXT', pathext);
    return onWindows(() => resolveProgramPath('tool', { cwd: cwdDir, pathEnv: pathextDir }));
  }

  it('tries the PATHEXT extensions in their order on Windows', () => {
    expect(resolveToolOnWindows('.CMD;.EXE')).toBe(join(pathextDir, 'tool.cmd'));
  });

  it('still appends an extension on Windows when PATHEXT has an empty entry', () => {
    expect(resolveToolOnWindows('.EXE;')).toBe(join(pathextDir, 'tool.exe'));
  });

  it('falls back to the default extensions on Windows when PATHEXT is unset', () => {
    expect(resolveToolOnWindows(undefined)).toBe(join(pathextDir, 'tool.exe'));
  });

  it('skips relative PATH entries', () => {
    expect(resolveProgramPath('sandbox', { cwd: cwdDir, pathEnv: `relative${delimiter}${pathDir}` })).toBe(
      sandboxBin,
    );
  });

  it('refuses a PATH hit inside the working directory', () => {
    expect(() => resolveProgramPath('smuggled', { cwd: cwdDir, pathEnv: cwdDir })).toThrow(
      /refusing cwd match/,
    );
    expect(() => resolveProgramPath('./sandbox', { cwd: cwdDir, pathEnv: pathDir })).toThrow(
      /must be an absolute path/,
    );
    expect(() =>
      resolveProgramPath(smuggledBin, { cwd: cwdDir, pathEnv: pathDir }),
    ).toThrow(/refusing cwd match/);
  });
});

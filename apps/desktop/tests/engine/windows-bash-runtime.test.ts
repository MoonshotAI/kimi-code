import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readFile, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir, userInfo } from 'node:os';
import { join, win32 } from 'node:path';
import { createInterface } from 'node:readline';
import { text } from 'node:stream/consumers';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { removeDirectory } from '@moonshot-ai/testkit/fixtures';

import type { EngineHostInfo } from '../../src/engine/host';
import { logWindowsBashSelection, pruneUnusedWindowsBashRuntimes, resolveWindowsBashEnv } from '../../src/engine/windows-bash-runtime';

const defaultHost: EngineHostInfo = {
  packaged: false,
  version: 'test',
  appPath: 'C:\\unused',
  resourcesPath: 'C:\\unused-resources',
  userDataPath: 'C:\\unused-user-data',
  singleInstance: true,
};
let host: EngineHostInfo = defaultHost;

beforeEach(() => {
  host = defaultHost;
});

const root = 'C:\\Kimi Code\\resources\\windows-bash';
const bin = `${root}\\usr\\bin`;
const bundledFile = (path: string) => path.includes('\\windows-bash\\');
const standardTemp = win32.join(userInfo().homedir, 'AppData', 'Local', 'Temp');
const stagedRoot = fileURLToPath(new URL('../../resources-stage/windows-bash/', import.meta.url));
const systemGit = 'C:\\Program Files\\Git\\cmd\\git.exe';

describe('logWindowsBashSelection', () => {
  const gitBash = 'D:\\Git\\bin\\bash.exe';
  const bundle = 'C:\\unused\\resources-stage\\windows-bash';
  const cache = win32.join('D:\\User Data\\windows-bash', 'a'.repeat(64));

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    { variant: 'system default', shell: gitBash, source: 'system', bundled: false },
    { variant: 'missing override', shell: gitBash, override: 'D:\\Missing\\bash.exe', source: 'system', bundled: false },
    { variant: 'explicit system shell', shell: gitBash, override: gitBash, source: 'override', bundled: false },
    { variant: 'bundled usr/bin', shell: win32.join(bundle, 'usr\\bin\\bash.exe'), source: 'override', bundled: true },
    { variant: 'bundled bin', shell: win32.join(bundle, 'bin\\bash.exe'), source: 'override', bundled: true },
    { variant: 'cached shell', shell: win32.join(cache, 'usr\\bin\\bash.exe'), source: 'override', bundled: true },
    { variant: 'similarly named directory', shell: win32.join(cache + '-other', 'usr\\bin\\bash.exe'), source: 'override', bundled: false },
    { variant: 'cached fallback', shell: win32.join(cache, 'usr\\bin\\bash.exe'), source: 'fallback', bundled: true },
    { variant: 'override mapped to cache', shell: win32.join(cache, 'usr\\bin\\bash.exe'), override: win32.join(bundle, 'bin\\bash.exe'), source: 'override', bundled: true },
  ])('logs bundled=$bundled source=$source for $variant', async ({ shell, override, source, bundled }) => {
    host = { ...host, userDataPath: 'D:\\User Data' };
    vi.stubEnv('KIMI_SHELL_PATH', override ?? (source === 'override' ? shell : undefined));
    const info = vi.fn();
    await logWindowsBashSelection(host, { info, warn: vi.fn(), error: vi.fn() }, shell);
    expect(info).toHaveBeenCalledExactlyOnceWith(`[kimi-desktop] Windows Bash selected bundled=${bundled} source=${source} path="${shell}"`);
  });
});

describe('resolveWindowsBashEnv', () => {
  it('does nothing outside Windows', async () => {
    const env = {};
    expect(await resolveWindowsBashEnv(host, { platform: 'darwin', env, fileExists: () => false })).toBeUndefined();
    expect(env).toEqual({});
  });

  it.each(['KIMI_SHELL_PATH', 'kimi_shell_path'])('preserves an explicit %s and the existing PATH', async (key) => {
    const env = { [key]: 'D:\\Custom\\bash.exe', Path: 'D:\\Tools' };
    expect(await resolveWindowsBashEnv(host, { platform: 'win32', env, runtimeRoot: root, fileExists: path => path === env[key] }))
      .toEqual({ KIMI_SHELL_PATH: env[key] });
    expect(env).toEqual({ [key]: 'D:\\Custom\\bash.exe', Path: 'D:\\Tools' });
  });

  it.each([true, false])('uses the existing host discovery with git.exe on PATH and Git Bash present=%s', async (hasGitBash) => {
    const gitRoot = 'D:\\Portable Git';
    const gitDir = win32.join(gitRoot, 'cmd');
    const env = Object.freeze({ PATH: gitDir, HOME: 'D:\\Existing Home' });
    const files = new Set([win32.join(gitDir, 'git.exe')]);
    if (hasGitBash) files.add(win32.join(gitRoot, 'bin', 'bash.exe'));
    const checkSystemBash = vi.fn(async () => true);
    const runtime = await resolveWindowsBashEnv(host, { platform: 'win32', env, runtimeRoot: root, checkSystemBash, fileExists: path => files.has(path) || bundledFile(path) });
    expect(checkSystemBash).toHaveBeenCalledTimes(hasGitBash ? 1 : 0);
    expect(runtime).toEqual(hasGitBash ? { KIMI_SHELL_PATH: win32.join(gitRoot, 'bin', 'bash.exe') } : { KIMI_SHELL_PATH: win32.join(bin, 'bash.exe'), PATH: [bin, gitDir].join(';') });
  });

  it('recovers from a deleted external override when Git Bash is absent', async () => {
    const missing = 'D:\\gone\\bin\\bash.exe';
    const env = { KIMI_SHELL_PATH: missing };
    const runtime = await resolveWindowsBashEnv(host, { platform: 'win32', env, runtimeRoot: root, fileExists: bundledFile });
    expect(runtime?.KIMI_SHELL_PATH).toBe(win32.join(bin, 'bash.exe'));
  });

  it.each([true, false])('preserves Git from PATH before a per-user install with Git on PATH=%s', async hasGitOnPath => {
    const tools = 'D:\\Tools';
    const localAppData = 'D:\\User\\Local';
    const userGitCmd = win32.join(localAppData, 'Programs', 'Git', 'cmd');
    const files = new Set([win32.join(userGitCmd, 'git.exe')]);
    if (hasGitOnPath) files.add(win32.join(tools, 'git.exe'));
    const env = { Path: tools, LOCALAPPDATA: localAppData, KIMI_SHELL_PATH: win32.join(bin, 'bash.exe') };
    const runtime = await resolveWindowsBashEnv(host, { platform: 'win32', env, runtimeRoot: root, fileExists: path => files.has(path) || bundledFile(path) });
    expect(runtime?.['Path']).toBe((hasGitOnPath ? [bin, tools] : [bin, tools, userGitCmd]).join(';'));
    expect(env.Path).toBe(tools);
  });

  it.each(['bin\\bash.exe', 'usr\\bin\\bash.exe', 'bin\\sh.exe'])('prepares the scoped environment for a bundled override at %s', async relative => {
    const env = { KIMI_SHELL_PATH: win32.join(root, relative), TMP: standardTemp, USERPROFILE: 'D:\\Home', Path: 'C:\\System' };
    const runtime = await resolveWindowsBashEnv(host, { platform: 'win32', env, runtimeRoot: root, fileExists: bundledFile });
    expect(runtime).toEqual({ KIMI_SHELL_PATH: win32.join(bin, win32.basename(relative)), HOME: 'D:\\Home', Path: bin + ';C:\\System' });
  });

  it('moves an override pointing at an old cached shell onto the current bundle', async () => {
    host = { ...host, userDataPath: 'D:\\Cache Test' };
    const env = { KIMI_SHELL_PATH: win32.join('D:\\Cache Test\\windows-bash', 'c'.repeat(64), 'usr\\bin\\sh.exe'), TMP: standardTemp };
    const runtime = await resolveWindowsBashEnv(host, { platform: 'win32', env, runtimeRoot: root, fileExists: bundledFile });
    expect(runtime).toEqual({ KIMI_SHELL_PATH: win32.join(bin, 'sh.exe'), PATH: bin });
  });

  it('propagates unexpected host probe errors', async () => {
    const error = new Error('Host probe failed');
    const checkSystemBash = async () => { throw error; };
    await expect(resolveWindowsBashEnv(host, { platform: 'win32', env: {}, checkSystemBash, fileExists: () => true })).rejects.toBe(error);
  });

  it('uses the supplied Windows profile when HOME and the home drive are absent', async () => {
    const env = Object.freeze({ Path: 'C:\\Windows\\System32', TMP: standardTemp, USERPROFILE: 'D:\\User' });
    expect(await resolveWindowsBashEnv({ ...host, packaged: true, resourcesPath: 'C:\\Kimi Code\\resources' }, { platform: 'win32', env, fileExists: bundledFile }))
      .toEqual({ KIMI_SHELL_PATH: `${bin}\\bash.exe`, Path: `${bin};C:\\Windows\\System32`, HOME: 'D:\\User' });
  });

  it('preserves an explicit HOME ahead of Windows home settings', async () => {
    const env = { TMP: standardTemp, HOME: 'D:\\Custom', HOMEDRIVE: 'H:', HOMEPATH: '\\Home', USERPROFILE: 'D:\\User' };
    expect(await resolveWindowsBashEnv(host, { platform: 'win32', env, runtimeRoot: root, fileExists: bundledFile })).not.toHaveProperty('HOME');
  });

  it('passes a redirected Windows home to Bash without losing Unicode', async () => {
    const env = { TMP: standardTemp, HOMEDRIVE: 'H:', HOMEPATH: '\\我的目录', USERPROFILE: 'D:\\User' };
    const runtime = await resolveWindowsBashEnv(host, { platform: 'win32', env, runtimeRoot: root, fileExists: bundledFile });
    expect(runtime?.['HOME']).toBe('H:\\我的目录');
  });

  it('resolves the development runtime below resources-stage', async () => {
    const runtime = await resolveWindowsBashEnv({ ...host, packaged: false, appPath: 'D:\\Code\\desktop' }, { platform: 'win32', env: {}, fileExists: bundledFile });
    expect(runtime?.KIMI_SHELL_PATH).toBe('D:\\Code\\desktop\\resources-stage\\windows-bash\\usr\\bin\\bash.exe');
  });

  it('keeps one bundled entry first across repeated starts, ignoring case and trailing separators', async () => {
    const env = { PATH: `C:\\Tools;${bin}\\;${bin.toUpperCase()};D:\\Other` };
    const options = { platform: 'win32', env, runtimeRoot: root, fileExists: bundledFile };
    const runtime = await resolveWindowsBashEnv(host, options);
    expect(runtime?.['PATH']).toBe(`${bin}\\;C:\\Tools;D:\\Other`);
    expect(await resolveWindowsBashEnv(host, options)).toEqual(runtime);
  });

  it('supports spaces and non-ASCII paths', async () => {
    const customRoot = 'D:\\用户目录\\Kimi Code Preview\\resources\\windows-bash';
    const runtime = await resolveWindowsBashEnv(host, { platform: 'win32', env: {}, runtimeRoot: customRoot, fileExists: bundledFile });
    expect(runtime).toEqual({ KIMI_SHELL_PATH: `${customRoot}\\usr\\bin\\bash.exe`, PATH: `${customRoot}\\usr\\bin` });
  });

  it('fails clearly when a required runtime file is missing', async () => {
    await expect(resolveWindowsBashEnv(host, {
      platform: 'win32',
      env: {},
      runtimeRoot: root,
      fileExists: path => bundledFile(path) && !path.endsWith('cygpath.exe'),
    })).rejects.toThrow(`Windows Bash runtime is incomplete at ${root}: missing usr\\bin\\cygpath.exe`);
  });

  it.runIf(process.platform === 'win32' && existsSync(join(stagedRoot, 'usr', 'bin', 'bash.exe')))(
    'rejects unusable shells and pins the next candidate that runs Unix tools', async () => {
      const scratch = await mkdtemp(join(tmpdir(), 'desktop git probe '));
      const tools = join(stagedRoot, 'usr', 'bin');
      const gitRoot = join(scratch, 'Programs', 'Git');
      const fullShell = join(gitRoot, 'usr', 'bin', 'bash.exe');
      const brokenShell = join(gitRoot, 'bin', 'bash.exe');
      const systemPath = join(process.env['SystemRoot']!, 'System32');
      try {
        await mkdir(win32.dirname(brokenShell), { recursive: true });
        await symlink(join(stagedRoot, 'usr'), join(gitRoot, 'usr'), 'junction');
        await copyFile(fullShell, brokenShell);
        await writeFile(join(scratch, 'startup.sh'), 'exit 42\n');
        for (const [path, healthy] of [
          [systemPath, false], [tools + ';' + systemPath, true],
        ] as const) {
          if (healthy) await writeFile(brokenShell, 'incomplete executable');
          const env = { PATH: path, LOCALAPPDATA: scratch, TMP: standardTemp, TEMP: standardTemp, SystemRoot: process.env['SystemRoot'], BASH_ENV: join(scratch, 'startup.sh') };
          const runtime = await resolveWindowsBashEnv(host, {
            runtimeRoot: root, env, fileExists: candidate => candidate === brokenShell || candidate === fullShell || candidate.startsWith(root),
          });
          expect(runtime?.KIMI_SHELL_PATH).toBe(healthy ? fullShell : win32.join(bin, 'bash.exe'));
        }
      } finally {
        await rm(scratch, { recursive: true, force: true });
      }
    }, 30_000,
  );

  it.runIf(process.platform === 'win32' && existsSync(join(stagedRoot, 'usr', 'bin', 'bash.exe')))(
    'reads Unicode homes and keeps each live Bash on its own Windows temp directory',
    async () => {
      const scratch = await mkdtemp(join(tmpdir(), 'desktop bash mounts '));
      host = { ...host, userDataPath: join(scratch, 'user-data') };
      try {
        async function shell(name: string) {
          const home = join(scratch, '用户 ' + name);
          const temp = join(scratch, '临时 ' + name);
          await Promise.all([mkdir(home), mkdir(temp)]);
          await Promise.all([writeFile(join(home, 'marker'), name), writeFile(join(temp, 'marker'), name)]);
          const systemRoot = process.env['SystemRoot']!;
          const env = {
            HOMEDRIVE: home.slice(0, 2), HOMEPATH: home.slice(2), USERPROFILE: scratch,
            TMP: temp, TEMP: temp, PATH: join(systemRoot, 'System32'), SystemRoot: systemRoot,
          };
          const override = name === 'one' ? { KIMI_SHELL_PATH: join(stagedRoot, 'bin', 'bash.exe') } : {};
          const checkSystemBash = vi.fn(async () => true);
          const runtime = await resolveWindowsBashEnv(host, { checkSystemBash, runtimeRoot: stagedRoot, env: { ...env, ...override } });
          expect(checkSystemBash).not.toHaveBeenCalled();
          expect(runtime?.KIMI_SHELL_PATH).toContain(join(scratch, 'user-data', 'windows-bash'));
          return { exe: runtime!.KIMI_SHELL_PATH, options: { cwd: scratch, env: { ...env, ...runtime }, windowsHide: true } };
        }
        const [one, two] = await Promise.all([shell('one'), shell('two')]);
        const check = 'cat ~/marker /tmp/marker && t=$(mktemp) && test "$t" -ef "/tmp/${t##*/}" && rm "$t"';
        const first = spawn(one.exe, ['-c', `printf 'ready\\n' >&2; read -r; ${check}`], one.options);
        const signals = createInterface({ input: first.stderr });
        const output = text(first.stdout);
        const exited = new Promise<number | null>((done, reject) => first.once('error', reject).once('close', done));
        try {
          expect(await signals[Symbol.asyncIterator]().next()).toMatchObject({ done: false, value: 'ready' });
          const cache = join(scratch, 'user-data', 'windows-bash');
          const inactive = join(cache, 'a'.repeat(64));
          await mkdir(join(inactive, 'usr', 'bin'), { recursive: true });
          await writeFile(join(inactive, 'source-manifest.json'), '{}');
          await writeFile(join(inactive, 'usr', 'bin', 'msys-2.0.dll'), '');
          await symlink(join(scratch, '用户 one'), join(inactive, 'usr', 'share'), 'junction');
          const leftover = join(cache, '.retired-' + 'b'.repeat(64));
          await mkdir(join(leftover, 'usr', 'bin'), { recursive: true });
          await writeFile(join(leftover, 'usr', 'bin', 'msys-2.0.dll'), '');
          const old = new Date(0);
          for (const dir of [inactive, win32.resolve(one.exe, '../../..'), win32.resolve(two.exe, '../../..')]) await utimes(dir, old, old);
          try {
            await pruneUnusedWindowsBashRuntimes({ ...host, packaged: true }, two.exe);
            expect(existsSync(inactive)).toBe(false);
            expect(existsSync(leftover)).toBe(false);
            expect(await readFile(join(scratch, '用户 one', 'marker'), 'utf8')).toBe('one');
          } finally {
            vi.restoreAllMocks();
          }
          const { stdout } = await promisify(execFile)(two.exe, ['-c', check], two.options);
          expect(stdout).toBe('twotwo');
        } finally {
          first.stdin.end('\n');
          await exited;
          signals.close();
        }
        expect(await exited).toBe(0);
        expect(await output).toBe('oneone');
      } finally {
        await removeDirectory(scratch);
      }
    }, 90_000,
  );

  it.runIf(process.platform === 'win32' && existsSync(systemGit) && existsSync(join(stagedRoot, 'usr', 'bin', 'bash.exe')))(
    'runs git status with redirected TEMP and Git installed outside Windows PATH', async () => {
      const scratch = await mkdtemp(join(tmpdir(), 'desktop git status '));
      host = { ...host, userDataPath: join(scratch, 'user-data') };
      const workspace = join(scratch, 'workspace');
      try {
        await mkdir(workspace);
        const env = { Path: join(process.env['SystemRoot']!, 'System32'), SystemRoot: process.env['SystemRoot'], USERPROFILE: scratch, TEMP: scratch, TMP: scratch };
        await promisify(execFile)(systemGit, ['init', '--quiet'], { cwd: workspace, env, windowsHide: true });
        await writeFile(join(workspace, 'marker'), 'upgrade');
        const runtime = await resolveWindowsBashEnv(host, { env, runtimeRoot: stagedRoot });
        expect(runtime?.KIMI_SHELL_PATH).toContain(join(scratch, 'user-data', 'windows-bash'));
        const { stdout } = await promisify(execFile)(runtime!.KIMI_SHELL_PATH, ['-c', 'git status --porcelain'], {
          cwd: workspace, env: { ...env, ...runtime }, windowsHide: true,
        });
        expect(stdout.trim()).toBe('?? marker');
      } finally {
        await removeDirectory(scratch);
      }
    }, 30_000,
  );
});

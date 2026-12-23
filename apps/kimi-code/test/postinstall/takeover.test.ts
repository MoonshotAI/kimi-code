import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, readlink, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';

import { ensureKimiCommand } from '../../scripts/postinstall/takeover.mjs';
import {
  detectPackageManager,
  isGlobalInstall,
  ownPackageRoot,
} from '../../scripts/postinstall/reach.mjs';
import { isPythonLauncher, renameTargetFor, isSystemOwnedDir } from '../../scripts/postinstall/migrate.mjs';
import { executableCandidates } from '../../scripts/postinstall/platform.mjs';

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'postinstall-'));
  for (const key of [
    'npm_config_global',
    'pnpm_config_global',
    'npm_config_location',
    'npm_config_user_agent',
    'npm_config_argv',
  ]) {
    vi.stubEnv(key, undefined);
  }
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const python = '#!/usr/bin/python3\nimport sys\nfrom kimi_cli.__main__ import main\nsys.exit(main())\n';

describe.skipIf(process.platform === 'win32')('global CLI takeover', () => {
  let entry: string;
  let bin: string;
  let uv: string;
  let old: string;
  let backup: string;
  let env: { UV_TOOL_BIN_DIR: string; PIPX_BIN_DIR: string; VIRTUAL_ENV?: string; CONDA_PREFIX?: string };

  beforeEach(async () => {
    root = await realpath(root);
    const dist = join(root, 'lib', 'node_modules', '@moonshot-ai', 'kimi-code', 'dist');
    bin = join(root, 'bin');
    uv = join(root, 'uvbin');
    env = { UV_TOOL_BIN_DIR: uv, PIPX_BIN_DIR: join(root, 'pipxbin') };
    for (const dir of [dist, bin, uv, env.PIPX_BIN_DIR]) await mkdir(dir, { recursive: true });
    entry = join(dist, 'main.mjs');
    await writeFile(entry, '#!/usr/bin/env node\n', { mode: 0o755 });
    await symlink(entry, join(bin, 'kimi'));
    old = join(uv, 'kimi');
    backup = join(uv, 'kimi-legacy');
    await writeFile(old, python, { mode: 0o755 });
  });

  function install(...dirs: string[]) {
    return ensureKimiCommand(entry, dirs.join(delimiter), { fix: true, env });
  }

  const uvScript = `#!/usr/bin/python3
# -*- coding: utf-8 -*-
import sys
from kimi_cli.__main__ import main
if __name__ == "__main__":
    if sys.argv[0].endswith("-script.pyw"):
        sys.argv[0] = sys.argv[0][:-11]
    elif sys.argv[0].endswith(".exe"):
        sys.argv[0] = sys.argv[0][:-4]
    sys.exit(main())
`;
  const pipScript = String.raw`#!/usr/bin/python3
# -*- coding: utf-8 -*-
import re
import sys
from kimi_cli.__main__ import main
if __name__ == '__main__':
    sys.argv[0] = re.sub(r'(-script\.pyw|\.exe)?$', '', sys.argv[0])
    sys.exit(main())
`;

  it.each([
    ['uv', uvScript],
    ['pip', pipScript],
    ['pip with deferred import', pipScript.replace("from kimi_cli.__main__ import main\nif __name__ == '__main__':",
      "if __name__ == '__main__':\n    from kimi_cli.__main__ import main")],
  ])('preserves the full %s console script', async (_, script) => {
    await writeFile(old, script);
    expect(install(uv, bin).backup).toBe(backup);
    await expect(readFile(backup, 'utf8')).resolves.toBe(script);
  });

  it.each([
    ['a profile override', uvScript.replace('import sys', 'import sys, os\nos.environ["KIMI_SHARE_DIR"] = "/work"')],
    ['a custom interpreter flag', uvScript.replace('python3', 'python3 -I')],
    ['code after the console entry', pipScript + 'print("other usage")\n'],
    ['content beyond the read limit', uvScript + '\n'.repeat(4096) + 'print("other usage")\n'],
  ])('does not move a launcher with %s', async (_, script) => {
    await writeFile(old, script);
    expect(() => install(uv, bin)).toThrow(old);
    await expect(readFile(old, 'utf8')).resolves.toBe(script);
    expect(existsSync(backup)).toBe(false);
  });

  async function pnpmInstall() {
    const home = join(root, 'pnpm home');
    const pkg = join(home, 'global', '5', 'node_modules', '@moonshot-ai', 'kimi-code');
    const local = join(pkg, 'node_modules', '.bin');
    await mkdir(local, { recursive: true });
    await mkdir(join(pkg, 'dist'));
    const target = join(pkg, 'dist', 'main.mjs');
    await writeFile(target, '#!/usr/bin/env node\n', { mode: 0o755 });
    await writeFile(join(local, 'kimi'), '#!/bin/sh\nexec node "$basedir/../../dist/main.mjs" "$@"\n', { mode: 0o755 });
    const global = join(home, 'kimi');
    const pnpm = { ...env, PNPM_HOME: home, npm_config_global: 'true', npm_config_user_agent: 'pnpm/10.33.0' };
    const run = (dirs = [local, uv, home], overrides = {}) =>
      ensureKimiCommand(target, dirs.join(delimiter), { pm: 'pnpm', env: { ...pnpm, ...overrides }, fix: true });
    return { home, global, local, run, target };
  }

  const pnpmShim = `#!/bin/sh
basedir=$(dirname "$(echo "$0" | sed -e 's,\\\\,/,g')")
if [ -x "$basedir/node" ]; then
  exec "$basedir/node"  "$basedir/global/5/node_modules/@moonshot-ai/kimi-code/dist/main.mjs" "$@"
else
  exec node  "$basedir/global/5/node_modules/@moonshot-ai/kimi-code/dist/main.mjs" "$@"
fi
`;

  it('checks both pnpm exec branches against the installed package before switching', async () => {
    const { global, run } = await pnpmInstall();
    await writeFile(global, pnpmShim, { mode: 0o755 });
    expect(run()).toMatchObject({ command: global, backup });
    await expect(readFile(global, 'utf8')).resolves.toBe(pnpmShim);
    await expect(readFile(backup, 'utf8')).resolves.toBe(python);
  });

  it('keeps both commands when the pnpm shim mentions this installation but can run something else', async () => {
    const { global, run } = await pnpmInstall();
    for (const wrapper of [
      pnpmShim.replace('exec node ', 'exec other '),
      pnpmShim.replace('dist/main.mjs', 'dist/other.mjs'),
      pnpmShim.replace('  exec node ', '  export KIMI_SHARE_DIR=/mine\n  exec node '),
      pnpmShim.replace('if [ -x', 'exit 0\nif [ -x'),
      '#!/bin/sh\n# @moonshot-ai/kimi-code/dist/main.mjs\nexit 0\n',
    ]) {
      await writeFile(global, wrapper, { mode: 0o755 });
      expect(() => run()).toThrow('PATH');
      await expect(readFile(global, 'utf8')).resolves.toBe(wrapper);
      await expect(readFile(old, 'utf8')).resolves.toBe(python);
      expect(existsSync(backup)).toBe(false);
    }
  });

  it('does not create a pnpm link for a custom launcher, a taken backup or a non-executable entry', async () => {
    const { global, run, target } = await pnpmInstall();
    await writeFile(old, '#!/bin/sh\necho user\n');
    expect(() => run()).toThrow(old);
    expect(existsSync(global)).toBe(false);
    await writeFile(old, python);
    await writeFile(backup, 'user backup');
    expect(() => run()).toThrow('existing kimi-legacy');
    expect(existsSync(global)).toBe(false);
    await rm(backup);
    await chmod(target, 0o644);
    expect(() => run()).toThrow();
    expect(existsSync(global)).toBe(false);
    await expect(readFile(old, 'utf8')).resolves.toBe(python);
  });

  it('keeps a global launcher ahead of a project link even when that link runs the same pnpm package', async () => {
    const { global, local, run, target } = await pnpmInstall();
    const project = join(root, 'project-bin');
    await mkdir(project);
    await symlink(target, join(project, 'kimi'));
    expect(() => run([local, uv, project])).toThrow('PATH');
    expect(existsSync(global)).toBe(false);
    await expect(readFile(old, 'utf8')).resolves.toBe(python);
  });

  it('makes the registered pnpm package reachable before moving the old command when bin linking runs last', async () => {
    const { global, run, target } = await pnpmInstall();
    expect(run()).toMatchObject({ command: global, backup });
    await expect(realpath(global)).resolves.toBe(target);
    await expect(readFile(backup, 'utf8')).resolves.toBe(python);
  });

  it('never relies on a lifecycle .bin or fills an occupied, unreachable or redirected pnpm bin', async () => {
    const { global, home, local, run } = await pnpmInstall();
    expect(() => run([local, uv])).toThrow();
    expect(() => run([uv, home])).toThrow();
    expect(() => run([local, uv, home], { npm_config_global_bin_dir: root })).toThrow();
    expect(() => run([local, uv, home], { npm_config_bin_links: '' })).toThrow();
    expect(existsSync(global)).toBe(false);
    await symlink('missing', global);
    expect(() => run()).toThrow();
    await expect(readlink(global)).resolves.toBe('missing');
    await expect(readFile(old, 'utf8')).resolves.toBe(python);
    expect(existsSync(backup)).toBe(false);
  });

  it('backs up only the launcher ahead of this installation and checks the new winner', async () => {
    const behind = join(env.PIPX_BIN_DIR, 'kimi');
    await writeFile(behind, python, { mode: 0o755 });
    const result = install(uv, bin, env.PIPX_BIN_DIR);
    expect(result.command).toBe(join(bin, 'kimi'));
    expect(result.backup).toBe(backup);
    expect(existsSync(old)).toBe(false);
    await expect(readFile(backup, 'utf8')).resolves.toBe(python);
    await expect(readFile(behind, 'utf8')).resolves.toBe(python);
    expect(install(uv, bin, env.PIPX_BIN_DIR).backup).toBeUndefined();
  });

  it('does nothing when two old launchers precede the new command', async () => {
    const second = join(env.PIPX_BIN_DIR, 'kimi');
    await writeFile(second, python, { mode: 0o755 });
    expect(() => install(uv, env.PIPX_BIN_DIR, bin)).toThrow('PATH');
    for (const file of [old, second]) await expect(readFile(file, 'utf8')).resolves.toBe(python);
    expect(existsSync(backup)).toBe(false);
  });

  it.each([
    ['a Python launcher', python],
    ['a custom wrapper', 'user-managed wrapper'],
  ])('leaves both files alone when %s already occupies kimi-legacy', async (_, contents) => {
    await writeFile(backup, contents);
    expect(() => install(uv, bin)).toThrow('existing kimi-legacy');
    await expect(readFile(backup, 'utf8')).resolves.toBe(contents);
    await expect(readFile(old, 'utf8')).resolves.toBe(python);
  });

  it('never falls through to another old launcher when a backup cannot be created', async () => {
    if (process.getuid?.() === 0) return;
    const second = join(env.PIPX_BIN_DIR, 'kimi');
    await writeFile(second, python, { mode: 0o755 });
    await chmod(uv, 0o555);
    try {
      expect(() => install(uv, bin, env.PIPX_BIN_DIR)).toThrow('Could not switch');
      for (const file of [old, second]) await expect(readFile(file, 'utf8')).resolves.toBe(python);
      expect(existsSync(backup)).toBe(false);
    } finally {
      await chmod(uv, 0o755);
    }
  });

  it('preserves an unrelated program and never touches a later Python launcher', async () => {
    const other = join(env.PIPX_BIN_DIR, 'kimi');
    const wrapper = '#!/bin/sh\n# uses kimi_cli\necho mine\n';
    await writeFile(other, wrapper, { mode: 0o755 });
    expect(() => install(env.PIPX_BIN_DIR, uv, bin)).toThrow(other);
    expect(() => install(env.PIPX_BIN_DIR, bin)).toThrow(other);
    await expect(readFile(other, 'utf8')).resolves.toBe(wrapper);
    await expect(readFile(old, 'utf8')).resolves.toBe(python);
  });

  it('leaves the only working command when npm is not on PATH', async () => {
    expect(() => install(uv)).toThrow('Run this installation directly');
    await expect(readFile(old, 'utf8')).resolves.toBe(python);
    expect(() => install(env.PIPX_BIN_DIR)).toThrow('No kimi command');
    expect(install(bin, uv).backup).toBeUndefined();
    expect(existsSync(old)).toBe(true);
  });

  it.each(['VIRTUAL_ENV', 'CONDA_PREFIX', 'pyvenv.cfg', 'conda-meta', 'unconfigured'] as const)(
    'does not move project or environment launchers (%s)', async marker => {
      const prefix = join(root, 'project');
      const dir = join(prefix, 'bin');
      await mkdir(dir, { recursive: true });
      const local = join(dir, 'kimi');
      await writeFile(local, python, { mode: 0o755 });
      if (marker !== 'unconfigured') env.UV_TOOL_BIN_DIR = dir;
      if (marker === 'VIRTUAL_ENV' || marker === 'CONDA_PREFIX') env[marker] = prefix;
      if (marker === 'pyvenv.cfg') await writeFile(join(prefix, marker), '');
      if (marker === 'conda-meta') await mkdir(join(prefix, marker));
      expect(() => install(dir, bin)).toThrow(local);
      await expect(readFile(local, 'utf8')).resolves.toBe(python);
      expect(existsSync(join(dir, 'kimi-legacy'))).toBe(false);
    },
  );
});

describe.runIf(process.platform === 'win32')('global CLI takeover on Windows', () => {
  const launcher = (script: string) => `MZ${'\0'.repeat(100 * 1024)}PK\x03\x04${'\0'.repeat(26)}__main__.py${script.slice(script.indexOf('\n') + 1)}PK\x01\x02`;
  let entry: string;
  let npm: string;
  let uv: string;
  let old: string;
  let backup: string;
  let env: { UV_TOOL_BIN_DIR: string; VIRTUAL_ENV?: string };

  beforeEach(async () => {
    root = await realpath(root);
    npm = join(root, 'npm');
    uv = join(root, 'uv bin');
    env = { UV_TOOL_BIN_DIR: uv };
    entry = join(npm, 'node_modules', '@moonshot-ai', 'kimi-code', 'dist', 'main.mjs');
    await mkdir(dirname(entry), { recursive: true });
    await mkdir(uv);
    await writeFile(entry, "console.log('npm kimi');\n");
    await writeFile(join(npm, 'kimi'), '#!/bin/sh\nexec node "$(dirname "$0")/node_modules/@moonshot-ai/kimi-code/dist/main.mjs" "$@"\n');
    await writeFile(join(npm, 'kimi.cmd'), '@node "%~dp0\\node_modules\\@moonshot-ai\\kimi-code\\dist\\main.mjs" %*\r\n');
    old = join(uv, 'kimi.exe');
    backup = join(uv, 'kimi-legacy.exe');
    await writeFile(old, launcher(python));
  });

  const path = () => [uv, npm, dirname(process.execPath)].join(delimiter);
  const install = () => ensureKimiCommand(entry, path(), { fix: true, env });

  it('keeps the Python launcher as kimi-legacy.exe, and cmd.exe then starts the npm installation', async () => {
    const before = await readFile(old);
    expect(install().backup).toBe(backup);
    await expect(readFile(backup)).resolves.toEqual(before);
    expect(existsSync(old)).toBe(false);
    const cmd = join(process.env['SystemRoot']!, 'System32', 'cmd.exe');
    expect(execFileSync(cmd, ['/d', '/c', 'kimi'], { cwd: root, encoding: 'utf8', env: { ...process.env, PATH: path(), Path: path() } }).trim()).toBe('npm kimi');
  });

  it('takes over the launcher that pip install --user puts under APPDATA', async () => {
    const scripts = join(root, 'Roaming', 'Python', 'Python312', 'Scripts');
    await mkdir(scripts, { recursive: true });
    const pipLauncher = join(scripts, 'kimi.exe');
    await writeFile(pipLauncher, launcher(python));
    const pathWithPip = [scripts, npm, dirname(process.execPath)].join(delimiter);
    const before = await readFile(pipLauncher);

    expect(() => ensureKimiCommand(entry, pathWithPip, { fix: true, env: {} })).toThrow(pipLauncher);
    await expect(readFile(pipLauncher)).resolves.toEqual(before);

    const result = ensureKimiCommand(entry, pathWithPip, { fix: true, env: { APPDATA: join(root, 'Roaming') } });
    expect(result.backup).toBe(join(scripts, 'kimi-legacy.exe'));
    await expect(readFile(result.backup!)).resolves.toEqual(before);
    expect(existsSync(pipLauncher)).toBe(false);
  });

  it.each(['an unrelated program', 'an occupied backup name', 'a launcher of a virtual environment'])('leaves %s alone', async (kind) => {
    if (kind === 'an unrelated program') await writeFile(old, 'MZ another program that mentions kimi_cli');
    if (kind === 'an occupied backup name') await writeFile(backup, 'the user put this here');
    if (kind === 'a launcher of a virtual environment') env.VIRTUAL_ENV = root;
    const before = await readFile(old);
    expect(install).toThrow(old);
    await expect(readFile(old)).resolves.toEqual(before);
    expect(existsSync(backup) ? await readFile(backup, 'utf8') : undefined).toBe(kind === 'an occupied backup name' ? 'the user put this here' : undefined);
  });
});

describe('package-manager and own-root detection', () => {
  it('requires a console entry in a Windows launcher, even if the executable mentions kimi_cli', async () => {
    const exe = join(root, 'kimi.exe');
    await writeFile(exe, 'MZ...kimi_cli');
    expect(isPythonLauncher(exe, 'win32')).toBe(false);
    const header = 'MZ' + '\0'.repeat(100 * 1024) + 'PK\x03\x04' + '\0'.repeat(26) + '__main__.py';
    const body = python.slice(python.indexOf('\n') + 1);
    await writeFile(exe, header + body + 'PK\x01\x02');
    expect(isPythonLauncher(exe, 'win32')).toBe(true);
    await writeFile(exe, header + 'import os\n' + body + 'PK\x01\x02');
    expect(isPythonLauncher(exe, 'win32')).toBe(false);
  });

  it('detects the package manager from npm_config_user_agent', () => {
    vi.stubEnv('npm_config_user_agent', 'pnpm/9.1.0 npm/? node/v22.0.0 darwin arm64');
    expect(detectPackageManager()).toBe('pnpm');
    vi.stubEnv('npm_config_user_agent', 'yarn/1.22.22 npm/? node/v22.0.0 darwin arm64');
    expect(detectPackageManager()).toBe('yarn');
    vi.stubEnv('npm_config_user_agent', 'npm/11.0.0 node/v22.0.0 darwin arm64');
    expect(detectPackageManager()).toBe('npm');
  });

  it('gates on the documented global-install signals', () => {
    expect(isGlobalInstall()).toBe(false);
    vi.stubEnv('npm_config_global', 'true');
    expect(isGlobalInstall()).toBe(true);
    vi.stubEnv('npm_config_global', undefined);
    vi.stubEnv('npm_config_location', 'global');
    expect(isGlobalInstall()).toBe(true);
    vi.stubEnv('npm_config_location', undefined);
    vi.stubEnv('pnpm_config_global', 'true');
    expect(isGlobalInstall()).toBe(true);
  });

  it('locates the own package root from a nested start dir', async () => {
    const pkg = join(root, 'pkgroot');
    await mkdir(join(pkg, 'scripts', 'postinstall'), { recursive: true });
    await writeFile(join(pkg, 'package.json'), '{}', 'utf-8');
    expect(await ownPackageRoot(join(pkg, 'scripts', 'postinstall'))).toBe(await realpath(pkg));
  });
});

describe('windows forms (platform injection, host-agnostic)', () => {
  it('expands PATHEXT candidates for kimi', () => {
    const candidates = executableCandidates('kimi', 'win32');
    expect(candidates).toContain('kimi');
    expect(candidates).toContain('kimi.exe');
    expect(candidates).toContain('kimi.cmd');
    expect(executableCandidates('kimi', 'linux')).toEqual(['kimi']);
  });

  it('preserves the extension in the rename target', () => {
    expect(renameTargetFor('C:\\Users\\me\\.local\\bin\\kimi.exe', 'win32')).toBe(
      'C:\\Users\\me\\.local\\bin\\kimi-legacy.exe',
    );
    expect(renameTargetFor('C:\\Users\\me\\.local\\bin\\kimi', 'win32')).toBe(
      'C:\\Users\\me\\.local\\bin\\kimi-legacy',
    );
    expect(renameTargetFor('/home/me/.local/bin/kimi', 'linux')).toBe(
      '/home/me/.local/bin/kimi-legacy',
    );
  });

  it('classifies system-owned dirs from drive-letter and UNC forms', () => {
    expect(isSystemOwnedDir('C:\\Program Files\\kimi\\kimi.exe', 'win32')).toBe(true);
    expect(isSystemOwnedDir('c:\\programdata\\uv\\kimi.exe', 'win32')).toBe(true);
    expect(isSystemOwnedDir('C:\\Users\\me\\.local\\bin\\kimi.exe', 'win32')).toBe(false);
    expect(isSystemOwnedDir('D:\\tools\\kimi.exe', 'win32')).toBe(false);
    expect(isSystemOwnedDir('\\\\server\\share\\tools\\kimi.exe', 'win32')).toBe(false);
  });
});

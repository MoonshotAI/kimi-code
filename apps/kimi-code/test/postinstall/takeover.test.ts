import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';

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

  it.each([python, 'user-managed wrapper'])('leaves both files alone if the backup name is taken', async contents => {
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

describe('package-manager and own-root detection', () => {
  it('requires a console entry in a Windows launcher, even if the executable mentions kimi_cli', async () => {
    const exe = join(root, 'kimi.exe');
    await writeFile(exe, 'MZ...kimi_cli');
    expect(isPythonLauncher(exe, 'win32')).toBe(false);
    const header = 'MZ...PK\x03\x04' + '\0'.repeat(26) + '__main__.py';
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

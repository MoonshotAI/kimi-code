import { existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';

import { Command } from 'commander';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { registerDoctorCommand, type DoctorDeps } from '#/cli/sub/doctor';
import { checkKimiPath } from '#/cli/sub/doctor-path';
import { checkNpmUpdateTarget, verifyNpmUpdate } from '#/cli/update/npm-install';

const python = '#!/usr/bin/python3\nimport sys\nfrom kimi_cli.__main__ import main\nif __name__ == "__main__":\n    sys.exit(main())\n';

describe.skipIf(process.platform === 'win32')('kimi doctor path', () => {
  let root: string;
  let entry: string;
  let old: string;
  let backup: string;
  let path: string;

  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'kimi path 测-')));
    const uv = join(root, 'uv');
    const bin = join(root, 'bin');
    vi.stubEnv('UV_TOOL_BIN_DIR', uv);
    mkdirSync(uv);
    mkdirSync(bin);
    old = join(uv, 'kimi');
    backup = join(uv, 'kimi-legacy');
    path = [uv, bin].join(delimiter);
    entry = join(bin, 'kimi');
    const dist = join(root, 'lib', 'node_modules', '@moonshot-ai', 'kimi-code', 'dist');
    mkdirSync(dist, { recursive: true });
    writeFileSync(join(dist, 'main.mjs'), '#!/usr/bin/env node\n', { mode: 0o755 });
    symlinkSync(join(dist, 'main.mjs'), entry);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(root, { recursive: true, force: true });
  });

  it('diagnoses without writing, then preserves the uv link and selects the installed bin', async () => {
    writeFileSync(join(root, 'python-launcher'), python, { mode: 0o755 });
    symlinkSync('../python-launcher', old);
    await expect(checkKimiPath(entry, path, false)).rejects.toThrow('--fix');
    expect(readlinkSync(old)).toBe('../python-launcher');
    expect(existsSync(backup)).toBe(false);
    await expect(checkKimiPath(entry, path, true)).resolves.toContain(entry);
    expect(existsSync(old)).toBe(false);
    expect(readlinkSync(backup)).toBe('../python-launcher');
    expect(readFileSync(backup, 'utf8')).toBe(python);
    await expect(checkKimiPath(entry, path, true)).resolves.toContain(entry);
    expect(readlinkSync(backup)).toBe('../python-launcher');
  });

  it('stops for a shell alias or function instead of trusting the PATH scan', async () => {
    writeFileSync(old, python, { mode: 0o755 });
    for (const resolution of ['kimi', 'alias kimi=other', '', entry]) {
      await expect(checkKimiPath(entry, path, true, resolution)).rejects.toThrow('aliases and functions');
    }
    await expect(checkKimiPath(entry, path, true, old, 'kimi-legacy')).rejects.toThrow('existing kimi-legacy');
    expect(readFileSync(old, 'utf8')).toBe(python);
    expect(existsSync(backup)).toBe(false);
  });

  it('preserves a uv launcher with a space in the interpreter path', async () => {
    const launcher = python.replace('#!/usr/bin/python3', `#!/bin/sh\n'''exec' '/my tools/venv/bin/python' "$0" "$@"\n' '''`);
    writeFileSync(old, launcher, { mode: 0o755 });
    await expect(checkKimiPath(entry, path, true, old)).resolves.toContain(entry);
    expect(readFileSync(backup, 'utf8')).toBe(launcher);
    expect(existsSync(old)).toBe(false);
  });

  it('accepts the npm link or a missing bin, but stops on a replaced file, foreign link or stale prefix', async () => {
    const pkg = join(root, 'lib', 'node_modules', '@moonshot-ai', 'kimi-code');
    const npm = join(root, 'bin', 'npm');
    writeFileSync(npm, '#!/bin/sh\n[ "$1 $2" = "prefix -g" ] && echo "$HOME"\n', { mode: 0o755 });
    vi.stubEnv('HOME', root);
    await checkNpmUpdateTarget(npm, pkg);
    unlinkSync(entry);
    await checkNpmUpdateTarget(npm, pkg);
    writeFileSync(entry, python, { mode: 0o755 });
    await expect(checkNpmUpdateTarget(npm, pkg)).rejects.toThrow(entry);
    expect(readFileSync(entry, 'utf8')).toBe(python);
    unlinkSync(entry);
    writeFileSync(old, python, { mode: 0o755 });
    symlinkSync(old, entry);
    await expect(checkNpmUpdateTarget(npm, pkg)).rejects.toThrow(entry);
    expect(readlinkSync(entry)).toBe(old);
    unlinkSync(old);
    await expect(checkNpmUpdateTarget(npm, pkg)).rejects.toThrow(entry);
    expect(readlinkSync(entry)).toBe(old);
    vi.stubEnv('HOME', join(root, 'other'));
    await expect(checkNpmUpdateTarget(npm, pkg)).rejects.toThrow('prefix');
  });

  it('verifies CLI updates without moving a Python launcher', async () => {
    const pkg = join(root, 'lib', 'node_modules', '@moonshot-ai', 'kimi-code');
    writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: '@moonshot-ai/kimi-code', version: '2.10.1' }));
    writeFileSync(old, python, { mode: 0o755 });
    vi.stubEnv('PATH', path);
    expect(() => verifyNpmUpdate('2.10.2', pkg)).toThrow('2.10.2');
    expect(() => verifyNpmUpdate('2.10.1', pkg)).toThrow('doctor path --fix');
    expect(readFileSync(old, 'utf8')).toBe(python);
    expect(existsSync(backup)).toBe(false);
    await checkKimiPath(entry, path, true, old, '');
    expect(readFileSync(backup, 'utf8')).toBe(python);
    expect(verifyNpmUpdate('2.10.1', pkg)).toBeUndefined();
  });

  it('preserves a standalone Python launcher using the earlier console entry point', async () => {
    const earlier = python.replace('__main__ import main', 'cli import cli').replace('main()', 'cli()');
    writeFileSync(old, earlier, { mode: 0o755 });
    await checkKimiPath(entry, path, true);
    expect(readFileSync(backup, 'utf8')).toBe(earlier);
    expect(existsSync(old)).toBe(false);
  });

  it('leaves a later Python launcher alone when the right bin is already first', async () => {
    writeFileSync(old, python, { mode: 0o755 });
    await checkKimiPath(entry, path.split(delimiter).toReversed().join(delimiter), true);
    expect(readFileSync(old, 'utf8')).toBe(python);
    expect(existsSync(backup)).toBe(false);
  });

  it('refuses a different program even when it mentions both package names', async () => {
    const foreign = '#!/bin/sh\n# kimi_cli @moonshot-ai/kimi-code\nexit 0\n';
    writeFileSync(old, foreign, { mode: 0o755 });
    await expect(checkKimiPath(entry, path, true)).rejects.toThrow(old);
    expect(readFileSync(old, 'utf8')).toBe(foreign);
    expect(existsSync(backup)).toBe(false);
  });

  it('requires this exact installation to be next before moving anything', async () => {
    writeFileSync(old, python, { mode: 0o755 });
    const other = join(root, 'other');
    mkdirSync(other);
    writeFileSync(join(other, 'kimi'), '#!/bin/sh\necho @moonshot-ai/kimi-code\n', { mode: 0o755 });
    await expect(checkKimiPath(entry, join(root, 'uv'), true)).rejects.toThrow(old);
    await expect(checkKimiPath(entry, [join(root, 'uv'), other, join(root, 'bin')].join(delimiter), true)).rejects.toThrow(old);
    expect(readFileSync(old, 'utf8')).toBe(python);
    expect(existsSync(backup)).toBe(false);
  });

  it('never overwrites a kimi-legacy entry, even a broken link', async () => {
    writeFileSync(old, python, { mode: 0o755 });
    symlinkSync('../missing', backup);
    await expect(checkKimiPath(entry, path, true)).rejects.toThrow('existing kimi-legacy');
    expect(readlinkSync(backup)).toBe('../missing');
    expect(readFileSync(old, 'utf8')).toBe(python);
  });

  it('does not promote a temporary project install over a global Python launcher', async () => {
    const bin = join(root, 'project', 'node_modules', '.bin');
    const local = join(bin, 'kimi');
    mkdirSync(bin, { recursive: true });
    writeFileSync(local, '#!/usr/bin/env node\n', { mode: 0o755 });
    writeFileSync(old, python, { mode: 0o755 });
    await expect(checkKimiPath(local, [join(root, 'uv'), bin].join(delimiter), true)).rejects.toThrow('not a global npm installation');
    const dist = join(root, 'project', 'node_modules', '@moonshot-ai', 'kimi-code', 'dist');
    const projectBin = join(root, 'project', 'bin');
    mkdirSync(dist, { recursive: true });
    mkdirSync(projectBin);
    const script = join(dist, 'main.mjs');
    writeFileSync(script, '#!/usr/bin/env node\n', { mode: 0o755 });
    symlinkSync(script, join(projectBin, 'kimi'));
    await expect(checkKimiPath(script, [join(root, 'uv'), projectBin].join(delimiter), true)).rejects.toThrow('not a global npm installation');
    expect(readFileSync(old, 'utf8')).toBe(python);
    expect(existsSync(backup)).toBe(false);
  });

  it('prints what kimi doctor path found, and exits with an error when it needs --fix', async () => {
    writeFileSync(old, python, { mode: 0o755 });
    vi.stubEnv('PATH', path);
    vi.spyOn(process, 'argv', 'get').mockReturnValue([process.execPath, entry]);
    const run = async (...args: string[]) => {
      const text = { stdout: '', stderr: '' };
      const exit = vi.fn();
      const program = new Command();
      registerDoctorCommand(program, {
        stdout: { write: (chunk) => (text.stdout += chunk) !== '' },
        stderr: { write: (chunk) => (text.stderr += chunk) !== '' },
        exit: exit as unknown as DoctorDeps['exit'],
      });
      await program.parseAsync(['node', 'kimi', 'doctor', 'path', ...args]);
      return { ...text, exits: exit.mock.calls };
    };

    expect(await run()).toEqual({ stdout: '', stderr: expect.stringContaining('--fix'), exits: [[1]] });
    expect(existsSync(backup)).toBe(false);
    expect(await run('alias kimi=other', '--fix')).toMatchObject({
      stderr: expect.stringContaining('aliases and functions'),
      exits: [[1]],
    });
    expect(await run('--fix')).toEqual({ stdout: expect.stringContaining(entry), stderr: '', exits: [] });
    expect(readFileSync(backup, 'utf8')).toBe(python);
  });
});

describe.runIf(process.platform === 'win32')('npm update checks on Windows', () => {
  let prefix: string;
  let pkg: string;
  let npm: string;
  const shims = {
    'kimi': '#!/bin/sh\nexec node "$basedir/node_modules/@moonshot-ai/kimi-code/dist/main.mjs" "$@"\n',
    'kimi.cmd': '@node "%dp0%\\node_modules\\@moonshot-ai\\kimi-code\\dist\\main.mjs" %*\r\n',
    'kimi.ps1': '& "node$exe" "$basedir/node_modules/@moonshot-ai/kimi-code/dist/main.mjs" $args\n',
  };

  beforeEach(() => {
    prefix = realpathSync.native(mkdtempSync(join(tmpdir(), 'kimi npm 测-')));
    pkg = join(prefix, 'node_modules', '@moonshot-ai', 'kimi-code');
    npm = join(prefix, 'npm.cmd');
    mkdirSync(join(pkg, 'dist'), { recursive: true });
    writeFileSync(join(pkg, 'dist', 'main.mjs'), '');
    writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: '@moonshot-ai/kimi-code', version: '2.10.1' }));
    writeFileSync(npm, '@chcp 65001 >nul\r\n@echo %~dp0.\r\n');
    for (const [name, body] of Object.entries(shims)) writeFileSync(join(prefix, name), body);
  });

  afterEach(() => {
    rmSync(prefix, { recursive: true, force: true });
  });

  it('accepts the commands npm wrote, or none, but stops on one that starts another program', async () => {
    await checkNpmUpdateTarget(npm, pkg);
    writeFileSync(join(prefix, 'kimi.cmd'), '@echo another program\r\n');
    await expect(checkNpmUpdateTarget(npm, pkg)).rejects.toThrow(join(prefix, 'kimi.cmd'));
    expect(readFileSync(join(prefix, 'kimi.cmd'), 'utf8')).toBe('@echo another program\r\n');
    for (const name of Object.keys(shims)) unlinkSync(join(prefix, name));
    await checkNpmUpdateTarget(npm, pkg);
  });

  it('stops when npm installs to another folder', async () => {
    writeFileSync(npm, '@echo C:\\another\\prefix\r\n');
    await expect(checkNpmUpdateTarget(npm, pkg)).rejects.toThrow('prefix');
  });

  it('confirms the installed version and that PATH starts it, whatever case PATH is written in', () => {
    const other = join(prefix, 'earlier on PATH');
    mkdirSync(other);
    vi.stubEnv('PATH', prefix.toUpperCase());
    expect(verifyNpmUpdate('2.10.1', pkg)).toBeUndefined();
    expect(() => verifyNpmUpdate('2.10.2', pkg)).toThrow('2.10.2');
    writeFileSync(join(other, 'kimi.cmd'), '@echo another program\r\n');
    vi.stubEnv('PATH', [other, prefix].join(delimiter));
    expect(() => verifyNpmUpdate('2.10.1', pkg)).toThrow(join(other, 'kimi.cmd'));
  });
});

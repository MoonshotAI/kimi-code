import { existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { checkKimiPath } from '#/cli/sub/doctor-path';
import { activateNpmUpdate, checkNpmUpdateTarget } from '#/cli/update/npm-install';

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

  afterEach(() => rmSync(root, { recursive: true, force: true }));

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

  it('checks the actual version before switching and never moves a launcher in the background', () => {
    const pkg = join(root, 'lib', 'node_modules', '@moonshot-ai', 'kimi-code');
    writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: '@moonshot-ai/kimi-code', version: '2.10.1' }));
    writeFileSync(old, python, { mode: 0o755 });
    vi.stubEnv('PATH', path);
    expect(() => activateNpmUpdate('2.10.2', { fix: true, root: pkg })).toThrow('2.10.2');
    expect(() => activateNpmUpdate('2.10.1', { fix: false, root: pkg })).toThrow('--fix');
    expect(existsSync(old)).toBe(true);
    expect(activateNpmUpdate('2.10.1', { fix: true, root: pkg })).toContain(backup);
    expect(existsSync(old)).toBe(false);
    expect(activateNpmUpdate('2.10.1', { fix: false, root: pkg })).toBeUndefined();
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
});

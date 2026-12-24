import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, parse } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { resolveCommandPath, resolveTrustedExecutable } from '#/utils/process/resolve-command';

const originalPlatform = process.platform;
let tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs) {
    rmSync(dir, { recursive: true, force: true });
  }
  tempDirs = [];
  Object.defineProperty(process, 'platform', { value: originalPlatform });
});

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function mockPlatform(platform: NodeJS.Platform): void {
  Object.defineProperty(process, 'platform', { value: platform });
}

it('resolves a PATH executable from the filesystem root', () => {
  const bin = makeTempDir('kimi-resolve-bin-');
  const name = process.platform === 'win32' ? 'mytool.EXE' : 'mytool';
  const tool = join(bin, name);
  writeFileSync(tool, '');
  chmodSync(tool, 0o755);
  vi.stubEnv('PATH', bin);
  vi.stubEnv('PATHEXT', '.EXE');

  expect(resolveCommandPath(name, parse(bin).root)).toBe(tool);
});

describe('resolveCommandPath (posix)', () => {
  it.skipIf(process.platform === 'win32')('resolves an executable from PATH to an absolute path', () => {
    const bin = makeTempDir('kimi-resolve-bin-');
    const cwd = makeTempDir('kimi-resolve-cwd-');
    const tool = join(bin, 'mytool');
    writeFileSync(tool, '#!/bin/sh\nexit 0\n');
    chmodSync(tool, 0o755);
    vi.stubEnv('PATH', bin);

    expect(resolveCommandPath('mytool', cwd)).toBe(tool);
  });

  it.skipIf(process.platform === 'win32')('ignores PATH files without the executable bit', () => {
    const bin = makeTempDir('kimi-resolve-bin-');
    const cwd = makeTempDir('kimi-resolve-cwd-');
    writeFileSync(join(bin, 'mytool'), '#!/bin/sh\nexit 0\n');
    chmodSync(join(bin, 'mytool'), 0o644);
    vi.stubEnv('PATH', bin);

    expect(resolveCommandPath('mytool', cwd)).toBeUndefined();
  });

  it.skipIf(process.platform === 'win32')('refuses a hit inside the current working directory', () => {
    const cwd = makeTempDir('kimi-resolve-cwd-');
    const tool = join(cwd, 'mytool');
    writeFileSync(tool, '#!/bin/sh\nexit 0\n');
    chmodSync(tool, 0o755);
    vi.stubEnv('PATH', cwd);

    expect(resolveCommandPath('mytool', cwd)).toBeUndefined();
  });

  it.skipIf(process.platform === 'win32')('refuses a hit from a relative PATH entry landing in the cwd', () => {
    const cwd = makeTempDir('kimi-resolve-cwd-');
    const tool = join(cwd, 'mytool');
    writeFileSync(tool, '#!/bin/sh\nexit 0\n');
    chmodSync(tool, 0o755);
    vi.stubEnv('PATH', '.');

    expect(resolveCommandPath('mytool', cwd)).toBeUndefined();
  });

  it.skipIf(process.platform === 'win32')('refuses a hit in a subdirectory of the cwd', () => {
    const cwd = makeTempDir('kimi-resolve-cwd-');
    const nested = join(cwd, 'bin');
    mkdirSync(nested);
    const tool = join(nested, 'mytool');
    writeFileSync(tool, '#!/bin/sh\nexit 0\n');
    chmodSync(tool, 0o755);
    vi.stubEnv('PATH', nested);

    expect(resolveCommandPath('mytool', cwd)).toBeUndefined();
  });

  it.skipIf(process.platform === 'win32')('refuses a hit reached through a symlink to the cwd', () => {
    const cwd = realpathSync(makeTempDir('kimi-resolve-cwd-'));
    mkdirSync(join(cwd, 'bin'));
    const tool = join(cwd, 'bin', 'mytool');
    writeFileSync(tool, '#!/bin/sh\nexit 0\n');
    chmodSync(tool, 0o755);
    const link = join(makeTempDir('kimi-resolve-link-'), 'workspace');
    symlinkSync(cwd, link);
    vi.stubEnv('PATH', join(link, 'bin'));

    expect(resolveCommandPath('mytool', cwd)).toBeUndefined();
    expect(resolveCommandPath('mytool', link)).toBeUndefined();
  });

  it.skipIf(process.platform === 'win32')('continues to a safe PATH hit after a workspace executable', () => {
    const cwd = makeTempDir('kimi-resolve-cwd-');
    const bin = makeTempDir('kimi-resolve-bin-');
    for (const dir of [cwd, bin]) {
      writeFileSync(join(dir, 'mytool'), '#!/bin/sh\nexit 0\n');
      chmodSync(join(dir, 'mytool'), 0o755);
    }
    vi.stubEnv('PATH', `${cwd}:${bin}`);
    expect(resolveCommandPath('mytool', cwd)).toBe(join(bin, 'mytool'));
  });

  it('returns undefined when the command is not on PATH', () => {
    const bin = makeTempDir('kimi-resolve-bin-');
    const cwd = makeTempDir('kimi-resolve-cwd-');
    vi.stubEnv('PATH', bin);

    expect(resolveCommandPath('definitely-not-a-real-command', cwd)).toBeUndefined();
  });
});

describe('resolveCommandPath (win32)', () => {
  it('resolves a bare name through PATHEXT', () => {
    mockPlatform('win32');
    const bin = makeTempDir('kimi-resolve-bin-');
    const cwd = makeTempDir('kimi-resolve-cwd-');
    const shim = join(bin, 'npm.CMD');
    writeFileSync(shim, '@echo off\r\n');
    vi.stubEnv('PATH', bin);
    vi.stubEnv('PATHEXT', '.COM;.EXE;.BAT;.CMD');

    expect(resolveCommandPath('npm', cwd)).toBe(shim);
  });

  it('tries an explicitly suffixed name as-is', () => {
    mockPlatform('win32');
    const bin = makeTempDir('kimi-resolve-bin-');
    const cwd = makeTempDir('kimi-resolve-cwd-');
    const shim = join(bin, 'npm.cmd');
    writeFileSync(shim, '@echo off\r\n');
    vi.stubEnv('PATH', bin);
    vi.stubEnv('PATHEXT', '.COM;.EXE;.BAT;.CMD');

    expect(resolveCommandPath('npm.cmd', cwd)).toBe(shim);
  });

  it('falls back to the default PATHEXT when the variable is unset', () => {
    mockPlatform('win32');
    const bin = makeTempDir('kimi-resolve-bin-');
    const cwd = makeTempDir('kimi-resolve-cwd-');
    const shim = join(bin, 'bun.EXE');
    writeFileSync(shim, 'MZ');
    vi.stubEnv('PATH', bin);
    vi.stubEnv('PATHEXT', undefined);

    expect(resolveCommandPath('bun', cwd)).toBe(shim);
  });

  it('searches every directory of a semicolon-separated PATH and takes the first hit', () => {
    mockPlatform('win32');
    const empty = makeTempDir('kimi-resolve-empty-');
    const first = makeTempDir('kimi-resolve-first-');
    const second = makeTempDir('kimi-resolve-second-');
    const cwd = makeTempDir('kimi-resolve-cwd-');
    for (const dir of [first, second]) writeFileSync(join(dir, 'npm.CMD'), '@echo off\r\n');
    vi.stubEnv('PATH', [empty, first, second].join(';'));
    vi.stubEnv('PATHEXT', '.COM;.EXE;.BAT;.CMD');

    expect(resolveCommandPath('npm', cwd)).toBe(join(first, 'npm.CMD'));
  });

  it('refuses a hit inside the current working directory', () => {
    mockPlatform('win32');
    const cwd = makeTempDir('kimi-resolve-cwd-');
    writeFileSync(join(cwd, 'npm.cmd'), '@echo off\r\n');
    vi.stubEnv('PATH', cwd);
    vi.stubEnv('PATHEXT', '.COM;.EXE;.BAT;.CMD');

    expect(resolveCommandPath('npm', cwd)).toBeUndefined();
  });
});

describe('resolveTrustedExecutable', () => {
  it('accepts an executable outside cwd and rejects one inside cwd', () => {
    mockPlatform('win32');
    const trustedDir = makeTempDir('kimi-trusted-bin-');
    const cwd = makeTempDir('kimi-untrusted-cwd-');
    const trustedExe = join(trustedDir, 'kimi.exe');
    const untrustedExe = join(cwd, 'kimi.exe');
    const nestedDir = join(cwd, 'bin');
    mkdirSync(nestedDir);
    const nestedExe = join(nestedDir, 'kimi.exe');
    writeFileSync(trustedExe, 'MZ');
    writeFileSync(untrustedExe, 'MZ');
    writeFileSync(nestedExe, 'MZ');

    expect(resolveTrustedExecutable(trustedExe, cwd)).toBe(trustedExe);
    expect(resolveTrustedExecutable(untrustedExe, cwd)).toBeUndefined();
    expect(resolveTrustedExecutable(nestedExe, cwd)).toBeUndefined();
    expect(resolveTrustedExecutable(nestedDir, cwd)).toBeUndefined();
    expect(resolveTrustedExecutable(join(trustedDir, 'missing.exe'), cwd)).toBeUndefined();
  });
});

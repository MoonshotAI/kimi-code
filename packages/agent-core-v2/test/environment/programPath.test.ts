import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { installedProgram, resolveProgramPath } from '#/environment/programPath';

const PROGRAM = 'kimi-probe.exe';

describe('resolveProgramPath', () => {
  let root: string;
  let earlierDir: string;
  let laterDir: string;
  let workspace: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'kimi-program-path-'));
    earlierDir = join(root, 'earlier');
    laterDir = join(root, 'later');
    workspace = join(root, 'workspace');
    for (const dir of [earlierDir, laterDir, workspace]) mkdirSync(dir);
    vi.stubEnv('PATHEXT', '.EXE;.CMD');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  });

  function install(dir: string): string {
    const path = join(dir, PROGRAM);
    writeFileSync(path, '');
    chmodSync(path, 0o755);
    return path;
  }

  function lookup(options: { cwd?: string; pathEnv?: string } = {}): string {
    return resolveProgramPath(PROGRAM, {
      cwd: options.cwd ?? workspace,
      pathEnv: options.pathEnv ?? [earlierDir, laterDir].join(delimiter),
    });
  }

  it('keeps the first resolution when an earlier PATH directory gains the program later', () => {
    const first = install(laterDir);
    expect(lookup()).toBe(first);

    install(earlierDir);

    expect(lookup()).toBe(first);
  });

  it('searches PATH again once the remembered program is gone', () => {
    const removed = install(laterDir);
    expect(lookup()).toBe(removed);
    const replacement = install(earlierDir);

    rmSync(removed);

    expect(lookup()).toBe(replacement);
  });

  it('finds a program installed after a lookup that found nothing', () => {
    expect(() => lookup()).toThrow(/was not found on PATH/);

    const installed = install(laterDir);

    expect(lookup()).toBe(installed);
  });

  it('resolves each PATH value on its own', () => {
    const inEarlier = install(earlierDir);
    const inLater = install(laterDir);

    expect(lookup({ pathEnv: earlierDir })).toBe(inEarlier);
    expect(lookup({ pathEnv: laterDir })).toBe(inLater);
  });

  it.each([
    { where: 'the PATH directory itself', cwd: () => earlierDir },
    { where: 'a parent of the PATH directory', cwd: () => root },
  ])('refuses a remembered program when the working directory is $where', ({ cwd }) => {
    const installed = install(earlierDir);
    expect(lookup({ cwd: workspace, pathEnv: earlierDir })).toBe(installed);

    expect(() => lookup({ cwd: cwd(), pathEnv: earlierDir })).toThrow(/refusing cwd match/);
  });
});

describe('installedProgram', () => {
  const platform = process.platform;
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'kimi-installed-program-'));
    vi.stubEnv('PATHEXT', '.EXE;.CMD');
  });

  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: platform });
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  });

  function install(...segments: string[]): string {
    const path = join(root, ...segments);
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, '', { mode: 0o755 });
    return path;
  }

  it('picks the first program on PATH on Windows, wherever its folder is', () => {
    Object.defineProperty(process, 'platform', { value: 'win32' });
    const inProject = install('project', '.pixi', 'bin', 'probe.exe');
    const outside = install('tools', 'probe.cmd');
    install('project', 'probe.exe');

    expect(installedProgram('probe', [join(inProject, '..'), join(outside, '..')].join(delimiter))).toBe(inProject);
    expect(installedProgram('probe', ['.', '', join(outside, '..')].join(delimiter))).toBe(outside);
    expect(installedProgram('probe', '')).toBeUndefined();
  });

  it('leaves the search to other systems, which never look in the working directory', () => {
    Object.defineProperty(process, 'platform', { value: 'linux' });

    expect(installedProgram('probe', '')).toBe('probe');
  });
});

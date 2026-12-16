import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { resolveProgramPath } from '#/environment/programPath';
import { HostProcessService } from '#/os/backends/node-local/hostProcessService';
import { HostProcessErrorCode } from '#/os/interface/hostProcess';

const PROGRAM = 'probe-tool.exe';

function makeExecutable(path: string): void {
  writeFileSync(path, '#!/bin/sh\nexit 0\n');
  chmodSync(path, 0o755);
}

describe('program path resolution cache', () => {
  let sandbox: string;
  let binDir: string;
  let otherBinDir: string;
  let cwdDir: string;
  let pathEnv: string;

  beforeEach(() => {
    sandbox = mkdtempSync(join(tmpdir(), 'program-path-cache-'));
    binDir = join(sandbox, 'bin-a');
    otherBinDir = join(sandbox, 'bin-b');
    cwdDir = join(sandbox, 'cwd');
    mkdirSync(binDir);
    mkdirSync(otherBinDir);
    mkdirSync(cwdDir);
    pathEnv = `${binDir}${delimiter}${otherBinDir}`;
    vi.stubEnv('PATHEXT', '.EXE;.CMD');
  });

  afterEach(() => {
    rmSync(sandbox, { recursive: true, force: true });
  });

  it('reuses a resolved PATH program on repeated lookups without rescanning PATH directories', () => {
    const resolved = join(binDir, PROGRAM);
    makeExecutable(resolved);

    expect(resolveProgramPath(PROGRAM, { cwd: cwdDir, pathEnv })).toBe(resolved);
    rmSync(resolved);

    expect(resolveProgramPath(PROGRAM, { cwd: cwdDir, pathEnv })).toBe(resolved);
  });

  it('still refuses a cached program when it resolves inside the current working directory', () => {
    const cachedPath = join(binDir, PROGRAM);
    makeExecutable(cachedPath);
    expect(resolveProgramPath(PROGRAM, { cwd: cwdDir, pathEnv })).toBe(cachedPath);

    expect(() => resolveProgramPath(PROGRAM, { cwd: binDir, pathEnv })).toThrow(/refusing cwd match/);
    expect(() => resolveProgramPath(PROGRAM, { cwd: sandbox, pathEnv })).toThrow(/refusing cwd match/);
  });

  it('keeps cached resolutions separate per PATH value', () => {
    makeExecutable(join(binDir, PROGRAM));
    makeExecutable(join(otherBinDir, PROGRAM));

    expect(resolveProgramPath(PROGRAM, { cwd: cwdDir, pathEnv: binDir })).toBe(join(binDir, PROGRAM));
    expect(resolveProgramPath(PROGRAM, { cwd: cwdDir, pathEnv: otherBinDir })).toBe(
      join(otherBinDir, PROGRAM),
    );
  });

  it('does not cache a missing program so a newly available binary is found on the next lookup', () => {
    expect(() => resolveProgramPath(PROGRAM, { cwd: cwdDir, pathEnv })).toThrow(/was not found on PATH/);

    const addedPath = join(otherBinDir, PROGRAM);
    makeExecutable(addedPath);

    expect(resolveProgramPath(PROGRAM, { cwd: cwdDir, pathEnv })).toBe(addedPath);
  });

  it('drops a cached path after it fails to start so the next lookup picks another PATH entry', async () => {
    const stalePath = join(binDir, PROGRAM);
    const fallbackPath = join(otherBinDir, PROGRAM);
    makeExecutable(stalePath);
    makeExecutable(fallbackPath);
    expect(resolveProgramPath(PROGRAM, { cwd: cwdDir, pathEnv })).toBe(stalePath);

    rmSync(stalePath);
    await expect(new HostProcessService().spawn(stalePath, ['--version'])).rejects.toMatchObject({
      code: HostProcessErrorCode.SpawnFailed,
    });

    expect(resolveProgramPath(PROGRAM, { cwd: cwdDir, pathEnv })).toBe(fallbackPath);
  });
});

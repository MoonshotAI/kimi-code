import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'bun:test';
import { Command } from 'commander';

import { registerSpecInstallCheckCommand } from '../../src/cli/sub/spec-install-check';

let temp: string | undefined;

afterEach(() => {
  if (temp !== undefined) rmSync(temp, { recursive: true, force: true });
  temp = undefined;
});

function resultPath(): { path: string; desktopBackup: string; desktopExe: string } {
  temp = mkdtempSync(join(tmpdir(), 'kimi-spec-install-'));
  const desktopBackup = join(temp, 'desktop.bak');
  const desktopExe = join(temp, 'Kimi Code.exe');
  writeFileSync(desktopBackup, 'backup');
  writeFileSync(desktopExe, 'desktop');
  return { path: join(temp, 'install-result.json'), desktopBackup, desktopExe };
}

describe('kimi spec-install-check', () => {
  it('fails when the result file is missing', async () => {
    temp = mkdtempSync(join(tmpdir(), 'kimi-spec-install-'));
    const program = new Command();
    const output: string[] = [];
    registerSpecInstallCheckCommand(program, {
      resultPath: join(temp, 'missing.json'),
      stdout: { write: (chunk: string) => output.push(chunk) } as never,
    });
    await program.parseAsync(['node', 'kimi', 'spec-install-check']);
    expect(process.exitCode).toBe(1);
    expect(output.join('')).toContain('result file is missing');
  });

  it('passes when the SHA pair, version, backup and desktop exe are valid', async () => {
    const paths = resultPath();
    writeFileSync(
      paths.path,
      JSON.stringify({
        builtSha256: 'same',
        installedSha256: 'same',
        version: '2.9.0',
        desktopBackup: paths.desktopBackup,
        installerExitCode: 0,
        installedDesktopExe: paths.desktopExe,
      }),
    );
    const program = new Command();
    const output: string[] = [];
    registerSpecInstallCheckCommand(program, {
      resultPath: paths.path,
      stdout: { write: (chunk: string) => output.push(chunk) } as never,
    });
    await program.parseAsync(['node', 'kimi', 'spec-install-check']);
    expect(process.exitCode).toBe(0);
    expect(output.join('')).toContain('is valid');
    expect(existsSync(paths.desktopExe)).toBe(true);
  });
});

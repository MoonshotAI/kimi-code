import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';

import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { resumeInDirectoryCommand } from '#/utils/resume-command';
import { resumeElsewhereHint } from '#/utils/session-directory';

describe('commands that resume a session in its own folder', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function onPlatform(platform: NodeJS.Platform): void {
    vi.stubGlobal('process', Object.create(process, { platform: { value: platform } }));
  }

  it('uses one line on macOS and Linux', () => {
    onPlatform('linux');
    expect(resumeInDirectoryCommand("/work/it's", 'ses-1')).toEqual({
      clipboard: "cd '/work/it'\\''s' && kimi --resume 'ses-1'",
      shown: " cd '/work/it'\\''s' && kimi --resume 'ses-1'",
    });
    expect(resumeElsewhereHint('ses-1', tmpdir()).detail).toBe(`  cd "${tmpdir()}" && kimi -r ses-1`);
  });

  it('uses two lines and changes the drive on Windows', () => {
    onPlatform('win32');
    expect(resumeInDirectoryCommand('D:\\my work', 'ses-1')).toEqual({
      clipboard: 'pushd "D:\\my work"\r\nkimi --resume "ses-1"',
      shown: '\n    pushd "D:\\my work"\n    kimi --resume "ses-1"',
    });
    expect(resumeElsewhereHint('ses-1', tmpdir()).detail).toBe(`  pushd "${tmpdir()}"\n  kimi -r ses-1`);
  });

  it.runIf(process.platform === 'win32').each([
    ['cmd.exe', ['/d', '/q']],
    ['powershell.exe', ['-NoProfile', '-Command', '-']],
  ])('starts kimi in the session folder when pasted into %s', (shell, args) => {
    const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'kimi resume-')));
    onTestFinished(() => rmSync(root, { recursive: true, force: true }));
    const project = join(root, 'my project');
    const bin = join(root, 'bin');
    mkdirSync(project);
    mkdirSync(bin);
    writeFileSync(join(bin, 'kimi.cmd'), '@echo started in %CD% with %*\r\n');
    const pasted = `${resumeInDirectoryCommand(project, 'ses-1').clipboard}\r\n`;

    const { stdout } = spawnSync(shell, args, {
      cwd: `${process.env['SystemDrive']}\\`,
      input: pasted,
      encoding: 'utf8',
      env: { ...process.env, Path: [bin, process.env['Path']].join(delimiter) },
    });

    expect(stdout.replaceAll('"', '')).toContain(`started in ${project} with --resume ses-1`);
  });
});

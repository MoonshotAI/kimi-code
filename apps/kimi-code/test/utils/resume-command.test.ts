import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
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
    ['cmd', (lines: string[]) => ({ command: lines.join(' & '), input: '' })],
    ['Windows PowerShell', (lines: string[]) => ({ command: 'chcp 65001 >nul & powershell -NoProfile -Command -', input: `${lines.join('\r\n')}\r\n` })],
  ] as const)('starts kimi in the session folder when its lines run in %s', (_name, run) => {
    const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'kimi resume 测-')));
    onTestFinished(() => rmSync(root, { recursive: true, force: true }));
    const project = join(root, 'my project');
    const bin = join(root, 'bin');
    mkdirSync(project);
    mkdirSync(bin);
    writeFileSync(join(bin, 'kimi.cmd'), '@node "%~dp0kimi.mjs" %*\r\n');
    writeFileSync(join(bin, 'kimi.mjs'), `
      import { writeFileSync } from 'node:fs';
      import { join } from 'node:path';
      writeFileSync(join(import.meta.dirname, 'started.json'), JSON.stringify({ cwd: process.cwd(), args: process.argv.slice(2) }));
    `);
    const { PATH: path, ...env } = Object.fromEntries(Object.entries(process.env).map(([key, value]) => [key.toUpperCase(), value]));
    const { command, input } = run(resumeInDirectoryCommand(project, 'ses-1').clipboard.split('\r\n'));

    const { stdout, stderr } = spawnSync(command, {
      shell: true,
      cwd: `${process.env['SystemDrive']}\\`,
      input,
      encoding: 'utf8',
      env: { ...env, PATH: [bin, path].join(delimiter) },
    });

    const started = join(bin, 'started.json');
    expect(existsSync(started), `${stdout}\n${stderr}`).toBe(true);
    expect(JSON.parse(readFileSync(started, 'utf8'))).toEqual({ cwd: project, args: ['--resume', 'ses-1'] });
  });
});

import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { removeDirectory } from '@moonshot-ai/testkit/fixtures';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  launchDetached,
  type LaunchCommand,
  openFileCommandFor,
  openInAppCommandFor,
  revealFileCommandFor,
} from '../src/lib/fileLaunch';

const FILE = '/work/my notes/plan.md';

describe('fileLaunch', () => {
  describe('with no editor configured on macOS and Linux', () => {
    it.each<{ action: string; platform: NodeJS.Platform; command: () => LaunchCommand; expected: LaunchCommand }>([
      { action: 'opens a file', platform: 'darwin', command: () => openFileCommandFor(FILE, 7, {}, 'darwin'), expected: { command: 'open', args: [FILE] } },
      { action: 'opens a file', platform: 'linux', command: () => openFileCommandFor(FILE, 7, {}, 'linux'), expected: { command: 'xdg-open', args: [FILE] } },
      { action: 'reveals a file', platform: 'darwin', command: () => revealFileCommandFor(FILE, 'darwin'), expected: { command: 'open', args: ['-R', FILE] } },
      { action: 'reveals a file', platform: 'linux', command: () => revealFileCommandFor(FILE, 'linux'), expected: { command: 'xdg-open', args: ['/work/my notes'] } },
      { action: 'shows a file in the file manager', platform: 'darwin', command: () => openInAppCommandFor('finder', FILE, { isDirectory: false }, 'darwin'), expected: { command: 'open', args: ['-R', FILE] } },
      { action: 'shows a folder in the file manager', platform: 'darwin', command: () => openInAppCommandFor('finder', '/work/my notes', { isDirectory: true }, 'darwin'), expected: { command: 'open', args: ['/work/my notes'] } },
      { action: 'shows a file in the file manager', platform: 'linux', command: () => openInAppCommandFor('finder', FILE, { isDirectory: false }, 'linux'), expected: { command: 'xdg-open', args: ['/work/my notes'] } },
      { action: 'shows a folder in the file manager', platform: 'linux', command: () => openInAppCommandFor('finder', '/work/my notes', { isDirectory: true }, 'linux'), expected: { command: 'xdg-open', args: ['/work/my notes'] } },
      { action: 'opens a folder in iTerm', platform: 'darwin', command: () => openInAppCommandFor('iterm', '/work/my notes', { isDirectory: true }, 'darwin'), expected: { command: 'open', args: ['-a', 'iTerm', '/work/my notes'] } },
      { action: 'opens a folder in Terminal', platform: 'darwin', command: () => openInAppCommandFor('terminal', '/work/my notes', { isDirectory: true }, 'darwin'), expected: { command: 'open', args: ['-a', 'Terminal', '/work/my notes'] } },
      { action: 'falls back to the default application for a macOS terminal', platform: 'linux', command: () => openInAppCommandFor('iterm', '/work/my notes', { isDirectory: true }, 'linux'), expected: { command: 'xdg-open', args: ['/work/my notes'] } },
    ])('$action on $platform', ({ command, expected }) => {
      for (const name of ['KIMI_CODE_EDITOR', 'VISUAL', 'EDITOR']) vi.stubEnv(name, '');
      expect(command()).toEqual(expected);
    });
  });

  describe('with an editor configured', () => {
    it.each([
      { env: { KIMI_CODE_EDITOR: 'code --wait', VISUAL: 'vim', EDITOR: 'nano' }, expected: `code --wait '${FILE}:7'` },
      { env: { KIMI_CODE_EDITOR: '  ', VISUAL: '/usr/local/bin/cursor', EDITOR: 'nano' }, expected: `/usr/local/bin/cursor '${FILE}:7'` },
      { env: { EDITOR: 'subl' }, expected: `subl '${FILE}'` },
    ])('opens the file at its line only in an editor that takes one: $expected', ({ env, expected }) => {
      expect(openFileCommandFor(FILE, 7, env, 'linux')).toEqual({ command: expected, args: [], shell: true });
    });

    it('hands the editor the exact path of a file whose name has quotes and spaces', async () => {
      const directory = await mkdtemp(join(tmpdir(), 'kimi-file-launch-'));
      onTestFinished(() => removeDirectory(directory));
      const editor = join(directory, 'editor.cjs');
      const opened = join(directory, 'opened.json');
      await writeFile(editor, `require('node:fs').writeFileSync(${JSON.stringify(opened)}, JSON.stringify(process.argv.slice(2)));`);
      const target = join(directory, "it's $HOME & more.txt");

      await launchDetached(openFileCommandFor(target, 3, { EDITOR: `"${process.execPath}" "${editor}" --wait` }));

      await vi.waitFor(async () => {
        expect(JSON.parse(await readFile(opened, 'utf8'))).toEqual(['--wait', target]);
      }, { timeout: 10_000 });
    });

    it('reports a program that is not installed', async () => {
      const missing = join(tmpdir(), 'kimi-no-such-program');
      await expect(launchDetached({ command: missing, args: [] })).rejects.toThrow(`spawn ${missing} ENOENT`);
    });
  });

  describe('win32 explorer /select, quoting', () => {
    it('revealFileCommandFor quotes only the path and uses verbatim arguments', () => {
      const cmd = revealFileCommandFor('C:\\some dir\\sub\\file.txt', 'win32');
      expect(cmd.command).toBe('explorer.exe');
      expect(cmd.args).toEqual(['/select,"C:\\some dir\\sub\\file.txt"']);
      expect(cmd.windowsVerbatimArguments).toBe(true);
    });

    it('openInAppCommandFor (finder) quotes only the path and uses verbatim arguments', () => {
      const cmd = openInAppCommandFor(
        'finder',
        'C:\\some dir\\sub\\file.txt',
        { isDirectory: false },
        'win32',
      );
      expect(cmd.command).toBe('explorer.exe');
      expect(cmd.args).toEqual(['/select,"C:\\some dir\\sub\\file.txt"']);
      expect(cmd.windowsVerbatimArguments).toBe(true);
    });

    it('openInAppCommandFor (finder) opens directories without /select,', () => {
      const cmd = openInAppCommandFor(
        'finder',
        'C:\\some dir\\sub',
        { isDirectory: true },
        'win32',
      );
      expect(cmd.command).toBe('explorer.exe');
      expect(cmd.args).toEqual(['C:\\some dir\\sub']);
      expect(cmd.windowsVerbatimArguments).toBeUndefined();
    });

    it('drops a trailing backslash so it cannot escape the closing quote', () => {
      const cmd = revealFileCommandFor('C:\\some dir\\sub\\', 'win32');
      expect(cmd.args).toEqual(['/select,"C:\\some dir\\sub"']);
    });

    it('paths without spaces keep the same quoting', () => {
      const cmd = revealFileCommandFor('C:\\proj\\file.txt', 'win32');
      expect(cmd.args).toEqual(['/select,"C:\\proj\\file.txt"']);
      expect(cmd.windowsVerbatimArguments).toBe(true);
    });
  });

  describe('openFileCommandFor on win32', () => {
    it.each([
      'C:\\work\\notes\\Q&A.md',
      'C:\\work\\notes\\50%off%.txt',
      'C:\\some dir\\sub\\Q&A.md',
      'C:\\work\\notes\\a,b.md',
      'C:\\work,a\\notes\\plain.md',
    ])('opens %s directly through explorer.exe with verbatim quoting', (target) => {
      expect(openFileCommandFor(target, undefined, {}, 'win32')).toEqual({
        command: 'explorer.exe',
        args: [`"${target}"`],
        windowsVerbatimArguments: true,
      });
    });
  });

  describe('openInAppCommandFor vscode / cursor', () => {
    it('passes executable and args directly without a shell on posix', () => {
      expect(openInAppCommandFor('vscode', '/work/notes/Q&A.md', { line: 7 }, 'darwin')).toEqual({
        command: 'code',
        args: ['-g', '/work/notes/Q&A.md:7'],
      });
      expect(openInAppCommandFor('cursor', '/work/notes/Q&A.md', {}, 'linux')).toEqual({
        command: 'cursor',
        args: ['/work/notes/Q&A.md'],
      });
    });

    it('keeps shell launch for .cmd shims on win32', () => {
      expect(openInAppCommandFor('vscode', 'C:\\work\\notes\\Q&A.md', { line: 7 }, 'win32')).toEqual({
        command: 'code -g "C:\\work\\notes\\Q&A.md:7"',
        args: [],
        shell: true,
      });
    });
  });
});

import { describe, expect, it } from 'vitest';

import { openFileCommandFor, openInAppCommandFor, revealFileCommandFor } from '../src/lib/fileLaunch';

describe('fileLaunch', () => {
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

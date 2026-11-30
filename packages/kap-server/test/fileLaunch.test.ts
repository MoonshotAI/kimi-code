import { describe, expect, it } from 'bun:test';

import {
  openFileCommandFor,
  openInAppCommandFor,
  revealFileCommandFor,
} from '../src/lib/fileLaunch';

function unquotedCommandLine(command: string, args: readonly string[]): string {
  return [command, ...args].join(' ').replaceAll(/"[^"]*"/g, '');
}

describe('fileLaunch', () => {
  describe('win32 open-file command', () => {
    it('never hands the path to a command interpreter', () => {
      for (const name of [
        'a&calc.exe',
        'a|calc.exe',
        'a&&calc.exe',
        'a^&calc.exe',
        'a>out.txt',
        'a&calc.exe ',
      ]) {
        const cmd = openFileCommandFor(`C:\\proj\\${name}`, undefined, {}, 'win32');
        expect(cmd.command.toLowerCase()).not.toContain('cmd');
        expect(cmd.shell).toBeUndefined();
        expect(unquotedCommandLine(cmd.command, cmd.args)).not.toMatch(/[&|<>^%]/);
      }
    });

    it('passes the whole path to explorer.exe as one quoted verbatim argument', () => {
      const cmd = openFileCommandFor('C:\\proj\\a&calc.exe', undefined, {}, 'win32');
      expect(cmd.command).toBe('explorer.exe');
      expect(cmd.args).toEqual(['"C:\\proj\\a&calc.exe"']);
      expect(cmd.windowsVerbatimArguments).toBe(true);
    });

    it('drops a trailing backslash so it cannot escape the closing quote', () => {
      const cmd = openFileCommandFor('C:\\some dir\\sub\\', undefined, {}, 'win32');
      expect(cmd.args).toEqual(['"C:\\some dir\\sub"']);
    });

    it('keeps the non-Windows launchers unchanged', () => {
      expect(openFileCommandFor('/tmp/a&b', undefined, {}, 'darwin')).toEqual({
        command: 'open',
        args: ['/tmp/a&b'],
      });
      expect(openFileCommandFor('/tmp/a&b', undefined, {}, 'linux')).toEqual({
        command: 'xdg-open',
        args: ['/tmp/a&b'],
      });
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
});

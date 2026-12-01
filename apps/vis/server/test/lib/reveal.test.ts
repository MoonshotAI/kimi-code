import { describe, expect, it } from 'bun:test';

import { revealCommandFor } from '../../src/lib/reveal';

describe('reveal', () => {
  it('uses `open` on macOS', () => {
    expect(revealCommandFor('/tmp/x', 'darwin')).toEqual({
      command: 'open',
      args: ['/tmp/x'],
    });
  });

  it('launches explorer.exe directly on Windows', () => {
    expect(revealCommandFor('C:\\x', 'win32')).toEqual({
      command: 'explorer.exe',
      args: ['"C:\\x"'],
      windowsVerbatimArguments: true,
    });
  });

  it('keeps shell metacharacters in the Windows path inert', () => {
    // `cmd /c start "" <path>` used to hand these to the command shell.
    expect(revealCommandFor('C:\\a & calc.exe\\b', 'win32')).toEqual({
      command: 'explorer.exe',
      args: ['"C:\\a & calc.exe\\b"'],
      windowsVerbatimArguments: true,
    });
  });

  it('trims a trailing backslash so it cannot escape the closing quote', () => {
    expect(revealCommandFor('C:\\dir\\', 'win32')).toEqual({
      command: 'explorer.exe',
      args: ['"C:\\dir"'],
      windowsVerbatimArguments: true,
    });
  });

  it('uses xdg-open on Linux and other unixes', () => {
    expect(revealCommandFor('/tmp/x', 'linux')).toEqual({
      command: 'xdg-open',
      args: ['/tmp/x'],
    });
    expect(revealCommandFor('/tmp/x', 'freebsd')).toEqual({
      command: 'xdg-open',
      args: ['/tmp/x'],
    });
  });
});

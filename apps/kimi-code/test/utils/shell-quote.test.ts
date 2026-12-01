import { describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';

import { quoteShellArg } from '#/utils/shell-quote';

const isWin32 = process.platform === 'win32';

describe('quoteShellArg', () => {
  it.skipIf(!isWin32)('rejects a value containing a double quote on Windows', () => {
    expect(() => quoteShellArg('C:\\dir\\a"b')).toThrow('shell_quote_unsupported_double_quote');
  });

  it.skipIf(!isWin32)('breaks out of the quotes around a percent so cmd.exe cannot expand it', () => {
    expect(quoteShellArg('C:\\a%PATH%b')).toBe('"C:\\a"%"PATH"%"b"');
  });

  it.skipIf(!isWin32)('round-trips a hostile value through cmd.exe unchanged', () => {
    const value = 'C:\\dir & calc %PATH% ^ x';
    const quoted = quoteShellArg(value);
    const inner = `"${process.execPath}" -e "console.log(JSON.stringify(process.argv.at(-1)))" ${quoted}`;
    const result = spawnSync(
      process.env['COMSPEC'] ?? 'cmd.exe',
      ['/d', '/s', '/c', `"${inner}"`],
      { encoding: 'utf8', windowsVerbatimArguments: true },
    );

    expect(result.status).toBe(0);
    expect(JSON.parse(String(result.stdout).trim())).toBe(value);
  });

  it.skipIf(isWin32)('quotes POSIX arguments with single quotes', () => {
    expect(quoteShellArg("it's")).toBe("'it'\\''s'");
  });
});

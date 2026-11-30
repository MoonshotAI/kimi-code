import { describe, expect, it } from 'vitest';

import { cleanTelemetryProperties, cleanTelemetryString } from '#/app/telemetry/privacy';

const REDACTED = '<REDACTED: user-file-path>';

describe('cleanTelemetryString (absolute path redaction)', () => {
  it('redacts an ANSI-colored home path', () => {
    expect(cleanTelemetryString('\x1b[31m/home/alice/secret.txt\x1b[0m')).toBe(REDACTED);
  });

  it.each([
    '\t',
    '\n',
    '\v',
    '\f',
    '\r',
    ' ',
    '\u00A0',
    '\u1680',
    '\u2000',
    '\u2001',
    '\u2002',
    '\u2003',
    '\u2004',
    '\u2005',
    '\u2006',
    '\u2007',
    '\u2008',
    '\u2009',
    '\u200A',
    '\u2028',
    '\u2029',
    '\u202F',
    '\u205F',
    '\u3000',
    '\uFEFF',
  ])('redacts nested roots after whitespace %j', (space) => {
    const result = cleanTelemetryString(`/home/a/node_modules/pkg${space}/home/bob/private`);
    expect(result).not.toContain('/home/bob/private');
    expect(result).toContain(REDACTED);
  });

  it.each(['branch feature/foo / status clean', 'branch café/foo / status clean'])(
    'preserves relative paths in prose (%s)',
    (text) => {
      expect(cleanTelemetryString(text)).toBe(text);
    },
  );

  it.each(['&&', '&', '||', '|', ';'])(
    'preserves shell commands after file extensions (%s)',
    (operator) => {
      expect(cleanTelemetryString(`/home/a/file.txt${operator}echo retry`)).toBe(
        `${REDACTED}${operator}echo retry`,
      );
    },
  );

  it('splits labeled Windows paths', () => {
    expect(
      cleanTelemetryString(String.raw`old=C:\Users\alice\cache,new=C:\Users\bob\private`),
    ).toBe(`old=${REDACTED},new=${REDACTED}`);
  });

  it('splits labeled POSIX paths before preserving dependency tails', () => {
    expect(cleanTelemetryString('old=/home/alice/node_modules/pkg,new=/home/bob/private')).toBe(
      `old=node_modules/pkg,new=${REDACTED}`,
    );
  });

  it.each([
    ['/home/alice/file.txt. Permission denied', `${REDACTED}. Permission denied`],
    ['[/home/alice/file.txt] Permission denied', `[${REDACTED}] Permission denied`],
  ])('preserves punctuation and diagnostics (%s)', (text, expected) => {
    expect(cleanTelemetryString(text)).toBe(expected);
  });

  it('redacts ASCII POSIX and Windows paths', () => {
    expect(cleanTelemetryString('/home/alice/proj/x.txt')).toBe(REDACTED);
    expect(cleanTelemetryString('C:\\Users\\alice\\proj\\x.txt')).toBe(REDACTED);
  });

  it('redacts POSIX paths whose home directory is non-ASCII', () => {
    expect(cleanTelemetryString('/home/李明/proj/secret.txt')).toBe(REDACTED);
    expect(cleanTelemetryString('/home/иван/proj/secret.txt')).toBe(REDACTED);
    expect(cleanTelemetryString('/home/josé/proj/secret.txt')).toBe(REDACTED);
    expect(cleanTelemetryString('/home/alice/秘密🔒/secret.txt')).toBe(REDACTED);
    expect(cleanTelemetryString('/home/alice,smith/project/secret.txt')).toBe(REDACTED);
  });

  it('redacts Windows paths whose user folder is non-ASCII or contains an apostrophe', () => {
    expect(cleanTelemetryString('C:\\Users\\李明\\proj\\secret.txt')).toBe(REDACTED);
    expect(cleanTelemetryString('C:\\Users\\josé\\proj\\secret.txt')).toBe(REDACTED);
    expect(cleanTelemetryString("C:\\Users\\O'Brien\\proj\\secret.txt")).toBe(REDACTED);
  });

  it('redacts decomposed Unicode path segments including combining marks', () => {
    expect(cleanTelemetryString('C:\\Users\\jose\u0301\\proj\\secret.txt')).toBe(REDACTED);
    expect(cleanTelemetryString('/home/jose\u0301/proj/secret.txt')).toBe(REDACTED);
  });

  it('redacts spaces in final filenames without swallowing diagnostic text', () => {
    expect(cleanTelemetryString('C:\\Users\\alice\\Secret File.txt could not be read')).toBe(
      `${REDACTED} could not be read`,
    );
    expect(cleanTelemetryString('/home/alice/Secret File.txt could not be read')).toBe(
      `${REDACTED} could not be read`,
    );
  });

  it('redacts a trailing spaced directory when its separator marks the boundary', () => {
    expect(cleanTelemetryString('C:\\Users\\alice\\Secret Folder\\')).toBe(REDACTED);
    expect(cleanTelemetryString('/home/alice/Secret Folder/')).toBe(REDACTED);
  });

  it('redacts extensionless spaced final path components', () => {
    expect(cleanTelemetryString('C:\\Users\\alice\\Secret Folder')).toBe(REDACTED);
    expect(cleanTelemetryString('/home/alice/Secret Folder')).toBe(REDACTED);
    expect(cleanTelemetryString('C:\\Users\\Alice  Smith\\project\\secret.txt')).toBe(REDACTED);
  });

  it('redacts UNC and long-path Windows spellings', () => {
    expect(cleanTelemetryString('\\\\fileserver\\home\\alice.chen\\proj\\secret.txt')).toBe(
      REDACTED,
    );
    expect(cleanTelemetryString('\\\\?\\C:\\Users\\alice\\proj\\secret.txt')).toBe(REDACTED);
    expect(cleanTelemetryString('\\\\?\\UNC\\fileserver\\home\\alice\\proj\\secret.txt')).toBe(
      REDACTED,
    );
    expect(cleanTelemetryString('\\\\server\\Shared Files\\alice\\secret.txt')).toBe(REDACTED);
    expect(cleanTelemetryString('\\\\?\\UNC\\server\\Shared Files\\alice\\secret.txt')).toBe(
      REDACTED,
    );
    expect(cleanTelemetryString('\\\\server/share\\alice\\secret.txt')).toBe(REDACTED);
    expect(cleanTelemetryString('\\\\fileserver\\alice')).toBe(REDACTED);
    expect(cleanTelemetryString('\\\\fileserver\\alice\\')).toBe(REDACTED);
    expect(cleanTelemetryString('\\\\server\\C$\\Users\\alice\\secret.txt')).toBe(REDACTED);
    expect(cleanTelemetryString('\\\\server\\team#1\\alice\\secret.txt')).toBe(REDACTED);
    expect(cleanTelemetryString('\\\\server\\share\\alice#1\\secret.txt')).toBe(REDACTED);
    expect(cleanTelemetryString('\\\\?\\C:\\Users\\alice\\Secret \\file.txt')).toBe(REDACTED);
  });

  it('redacts Win32 device-drive paths without leaving their tails', () => {
    expect(cleanTelemetryString(String.raw`\\.\C:\Users\alice\secret.txt`)).toBe(REDACTED);
    expect(cleanTelemetryString(String.raw`\\.\C:\Users\alice\cache`)).toBe(REDACTED);
  });

  it('redacts mixed-separator Windows device prefixes before UNC roots', () => {
    for (const prefix of ['//.\\', '/\\.\\', '\\/.\\', '//./', '//?\\']) {
      expect(cleanTelemetryString(prefix + String.raw`C:\Users\alice\secret.txt`)).toBe(REDACTED);
      expect(cleanTelemetryString(prefix + String.raw`C:\Users\alice\cache`)).toBe(REDACTED);
    }
  });

  it('splits shell-delimited drive paths without exposing the second path', () => {
    for (const separator of ['&&', '&', '||', '|', ';']) {
      expect(cleanTelemetryString(String.raw`C:\a\cache` + separator + String.raw`C:\Users\bob\private`)).toBe(
        `${REDACTED}${separator}${REDACTED}`,
      );
      expect(cleanTelemetryString(String.raw`C:\a\node_modules\pkg` + separator + String.raw`D:\Users\bob\private`)).toBe(
        `node_modules/pkg${separator}${REDACTED}`,
      );
    }
    expect(cleanTelemetryString(String.raw`C:\Users\alice\a&&b\secret.txt`)).toBe(REDACTED);
  });

  it('does not keep a dependency tail that runs into a bracketed root', () => {
    for (const [open, close] of [['(', ')'], ['[', ']'], ['{', '}']]) {
      expect(cleanTelemetryString(String.raw`C:\Users\alice\node_modules\pkg ` + `${open}/home/bob/private${close}`)).toBe(
        `${REDACTED}${close}`,
      );
    }
    expect(cleanTelemetryString(String.raw`C:\Users\alice\node_modules\pkg (index.js)`)).toBe('node_modules/pkg (index.js)');
  });

  it('does not keep a quoted dependency tail that lists a second root', () => {
    for (const separator of [';', ',', '&&']) {
      expect(cleanTelemetryString(`"C:\\Users\\alice\\node_modules\\pkg${separator}/home/bob/private"`)).toBe(
        `"${REDACTED}"`,
      );
    }
  });

  it('redacts a root attached to a command-line option', () => {
    expect(cleanTelemetryString('clang -I/home/alice/project/include')).toBe(`clang -I${REDACTED}`);
    expect(cleanTelemetryString('cc -isystem/home/alice/inc -L/home/alice/lib')).toBe(
      `cc -isystem${REDACTED} -L${REDACTED}`,
    );
    expect(cleanTelemetryString('see I/O and A/B testing')).toBe('see I/O and A/B testing');
  });

  it('splits shell-delimited POSIX paths before preserving dependency tails', () => {
    for (const separator of [';', '&&', '&', '||', '|']) {
      expect(cleanTelemetryString('/home/alice/node_modules/pkg' + separator + '/home/bob/private')).toBe(
        `node_modules/pkg${separator}${REDACTED}`,
      );
      expect(cleanTelemetryString('/home/alice/cache' + separator + '/home/bob/private')).toBe(
        `${REDACTED}${separator}${REDACTED}`,
      );
    }
    expect(cleanTelemetryString('/home/alice/a;b&&c/secret.txt')).toBe(REDACTED);
  });

  it('redacts POSIX paths with repeated separators', () => {
    expect(cleanTelemetryString('/home/alice//secret.txt')).toBe(REDACTED);
    expect(cleanTelemetryString('/home/alice/secret.txt//')).toBe(REDACTED);
    expect(cleanTelemetryString('//home///alice//cache///')).toBe(REDACTED);
    expect(cleanTelemetryString('failed at /home//alice/cache///: permission denied')).toBe(
      `failed at ${REDACTED}: permission denied`,
    );
  });

  it('redacts the entire double-quoted Windows filename while preserving diagnostics', () => {
    expect(cleanTelemetryString(String.raw`open "C:\Users\example\.env Production Notes" failed`)).toBe(
      `open "${REDACTED}" failed`,
    );
    expect(cleanTelemetryString(String.raw`open "C:\Users\example\.env, Production Notes" failed`)).toBe(
      `open "${REDACTED}" failed`,
    );
    expect(cleanTelemetryString(String.raw`open "C:\user\node_modules\pkg\index.js" failed`)).toBe(
      'open "node_modules/pkg/index.js" failed',
    );
  });

  it('keeps CRLF atomic at the end of the value budget', () => {
    const prefix = '\n'.repeat(32_767);
    expect(cleanTelemetryString(prefix + '\r\nnext')).toBe(prefix + '<REDACTED: oversized telemetry-line>');
    expect(cleanTelemetryString(prefix + '\r')).toBe(prefix + '\r');
  });

  it('preserves diagnostics after single-quoted extensionless Windows paths', () => {
    expect(
      cleanTelemetryString(String.raw`failure at 'C:\Users\alice\cache' could not be read`),
    ).toBe(`failure at '${REDACTED}' could not be read`);
    expect(
      cleanTelemetryString(String.raw`failure at 'C:\Users\O'Brien\cache' could not be read`),
    ).toBe(`failure at '${REDACTED}' could not be read`);
    expect(cleanTelemetryString(String.raw`C:\Users\O'Brien\cache`)).toBe(REDACTED);
    expect(cleanTelemetryString(String.raw`C:\Users\O' Brien\cache`)).toBe(REDACTED);
    expect(
      cleanTelemetryString(String.raw`failure at 'C:\Users\alice\cache' couldn't be read`),
    ).toBe(`failure at '${REDACTED}' couldn't be read`);
  });

  it('keeps escaped apostrophes inside single-quoted Windows paths', () => {
    expect(cleanTelemetryString(String.raw`file 'C:\Users\example''s\.config\prefs' failed`)).toBe(
      `file '${REDACTED}' failed`,
    );
    expect(cleanTelemetryString(String.raw`'C:\proj\node_modules\pkg''s\index.js'`)).toBe(
      "'node_modules/pkg''s/index.js'",
    );
    expect(cleanTelemetryString(String.raw`'C:\a' 'D:\b'`)).toBe(`'${REDACTED}' '${REDACTED}'`);
  });

  it('keeps Windows paths whole across repeated separators and extension-like components', () => {
    expect(cleanTelemetryString(String.raw`C:\Users\alice\\project\secret.txt`)).toBe(REDACTED);
    expect(cleanTelemetryString(String.raw`C:\Users\alice\\cache\\`)).toBe(REDACTED);
    expect(cleanTelemetryString(String.raw`C:\Users\alice\archive.txt files\secret`)).toBe(
      REDACTED,
    );
    expect(cleanTelemetryString(String.raw`opened C:\Users\alice\a.txt and more`)).toBe(
      `opened ${REDACTED} and more`,
    );
  });

  it('redacts multiword Windows components after an extension-like prefix', () => {
    expect(cleanTelemetryString(String.raw`C:\Users\alice\archive.txt files here\secret`)).toBe(REDACTED);
    expect(cleanTelemetryString(String.raw`C:\Users\alice\archive.txt files here\secret.txt`)).toBe(REDACTED);
  });

  it('splits adjacent drive paths and keeps comma diagnostics on extensionless paths', () => {
    expect(cleanTelemetryString(String.raw`C:\Users\alice\bin;C:\Users\bob\bin`)).toBe(
      `${REDACTED};${REDACTED}`,
    );
    expect(cleanTelemetryString(String.raw`C:\Users\alice\bin; D:\Users\bob\bin`)).toBe(
      `${REDACTED}; ${REDACTED}`,
    );
    expect(cleanTelemetryString(String.raw`C:\a\node_modules\pkg;C:\Users\bob\secret`)).toBe(
      `node_modules/pkg;${REDACTED}`,
    );
    expect(cleanTelemetryString(String.raw`C:\Users\alice\file;name.txt`)).toBe(REDACTED);
    expect(cleanTelemetryString(String.raw`failed at C:\Users\alice\cache, retrying now`)).toBe(
      `failed at ${REDACTED}, retrying now`,
    );
    expect(
      cleanTelemetryString(String.raw`failure at 'C:\Users\alice\bin;C:\Users\bob\bin' done`),
    ).toBe(`failure at '${REDACTED};${REDACTED}' done`);
  });

  it('splits colon-delimited POSIX paths before preserving dependency tails', () => {
    expect(cleanTelemetryString('/home/alice/app/node_modules/pkg:/home/bob/private')).toBe(
      `node_modules/pkg:${REDACTED}`,
    );
    expect(cleanTelemetryString('/home/alice/cache:/home/bob/private')).toBe(`${REDACTED}:${REDACTED}`);
    expect(cleanTelemetryString('/home/alice/node_modules/pkg,/tmp/log')).toBe(
      `node_modules/pkg,${REDACTED}`,
    );
    expect(cleanTelemetryString('/home/alice/foo:bar/secret.txt')).toBe(REDACTED);
    expect(cleanTelemetryString('/home/alice/a.txt:/home/bob/b.txt')).toBe(`${REDACTED}:${REDACTED}`);
  });

  it('redacts consecutive Windows drive paths without consuming the next drive letter', () => {
    expect(cleanTelemetryString(String.raw`C:\Users\alice\cache, see C:\Users\bob\log`)).toBe(
      `${REDACTED}, see ${REDACTED}`,
    );
    expect(cleanTelemetryString(String.raw`C:\Users\alice\cache see D:\Users\bob\log`)).toBe(
      `${REDACTED} ${REDACTED}`,
    );
    expect(cleanTelemetryString(String.raw`C:\Users\alice, smith\secret.txt`)).toBe(REDACTED);
  });

  it('redacts extensionless POSIX paths separated by prose', () => {
    expect(cleanTelemetryString('open /home/alice/cache see /tmp/log')).toBe(
      `open ${REDACTED} see ${REDACTED}`,
    );
    expect(cleanTelemetryString('open /home/alice/node_modules/pkg see /tmp/log')).toBe(
      `open node_modules/pkg see ${REDACTED}`,
    );
  });

  it('stops before a drive path wrapped in punctuation', () => {
    expect(cleanTelemetryString(String.raw`paths C:\Users\alice\cache (D:\Users\bob\private)`)).toBe(
      `paths ${REDACTED} (${REDACTED})`,
    );
    expect(cleanTelemetryString(String.raw`C:\Program Files (x86)\app\secret.txt`)).toBe(REDACTED);
  });

  it('keeps diagnostics after an extensionless POSIX path', () => {
    expect(cleanTelemetryString('failed at /home/alice/cache could not be read')).toBe(
      `failed at ${REDACTED} could not be read`,
    );
  });

  it('counts line separators against the value budget', () => {
    const started = performance.now();
    const cleaned = cleanTelemetryString('\n'.repeat(1_000_000));
    expect(performance.now() - started).toBeLessThan(1000);
    expect(cleaned.endsWith('<REDACTED: oversized telemetry-line>')).toBe(true);
    expect(cleaned.length).toBeLessThan(40_000);
    expect(cleaned.split('<REDACTED: oversized telemetry-line>')).toHaveLength(2);
  });

  it('redacts POSIX components ending in spaces', () => {
    expect(cleanTelemetryString('/home/alice/private /secret.txt')).toBe(REDACTED);
    expect(cleanTelemetryString('/home/alice/private /cache')).toBe(REDACTED);
  });

  it('redacts UNC paths with forward-slash and mixed leading separators', () => {
    expect(cleanTelemetryString(String.raw`//server\share\alice\secret.txt`)).toBe(REDACTED);
    expect(cleanTelemetryString(String.raw`/\server\share\alice\cache`)).toBe(REDACTED);
    expect(cleanTelemetryString(String.raw`\/server\share\alice\cache`)).toBe(REDACTED);
    expect(cleanTelemetryString(String.raw`//server\share\alice\NODE_MODULES\pkg\index.js`)).toBe(
      'NODE_MODULES/pkg/index.js',
    );
    expect(cleanTelemetryString('//home/alice/NODE_MODULES/private-project/secret.js')).toBe(REDACTED);
  });

  it('preserves diagnostics after backtick-delimited paths', () => {
    expect(cleanTelemetryString('failed at `/home/alice/file.txt` could not be read')).toBe(
      `failed at \`${REDACTED}\` could not be read`,
    );
    expect(cleanTelemetryString('failed at `C:\\Users\\alice\\cache` could not be read')).toBe(
      `failed at \`${REDACTED}\` could not be read`,
    );
  });

  it('redacts long whitespace components without excessive backtracking', () => {
    const started = performance.now();
    expect(cleanTelemetryString(String.raw`C:\Users\alice` + '/' + ' '.repeat(3000) + 'x')).toBe(REDACTED);
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it('preserves diagnostics after single-quoted extensionless POSIX paths', () => {
    expect(cleanTelemetryString(`failure at '/home/alice/cache' could not be read`)).toBe(
      `failure at '${REDACTED}' could not be read`,
    );
    expect(cleanTelemetryString(`/home/o'brien/cache`)).toBe(REDACTED);
  });

  it('redacts drive-letter paths spelled with forward slashes', () => {
    expect(cleanTelemetryString('C:/Users/alice.chen/proj/secret.txt')).toBe(REDACTED);
  });

  it('keeps node_modules tails on POSIX and Windows', () => {
    expect(cleanTelemetryString('/home/alice/app/node_modules/pkg/index.js')).toBe(
      'node_modules/pkg/index.js',
    );
    expect(cleanTelemetryString('C:\\Users\\alice\\app\\node_modules\\pkg\\index.js')).toBe(
      'node_modules/pkg/index.js',
    );
    expect(cleanTelemetryString('/home/alice/NODE_MODULES/private-project/secret.js')).toBe(
      REDACTED,
    );
    expect(cleanTelemetryString('C:\\Users\\alice-node_modules\\private\\secret.txt')).toBe(
      REDACTED,
    );
  });

  it('redacts dependency tails containing another drive or parent traversal', () => {
    expect(cleanTelemetryString(String.raw`/home/alice/node_modules/pkg\C:\Users\bob\private`)).toBe(REDACTED);
    expect(cleanTelemetryString(String.raw`C:\Users\alice\node_modules\pkg\..\..\Users\bob\secret`)).toBe(REDACTED);
    expect(cleanTelemetryString('/home/alice/node_modules/pkg/../../private')).toBe(REDACTED);
    expect(cleanTelemetryString('/home/alice/node_modules/pkg/..cache/index.js')).toBe('node_modules/pkg/..cache/index.js');
  });

  it('does not swallow trailing diagnostic text after a spaced Windows path', () => {
    expect(cleanTelemetryString('C:\\Program Files\\a.txt could not be read')).toBe(
      `${REDACTED} could not be read`,
    );
    expect(cleanTelemetryString("failure at '/home/alice/file.txt' could not be read")).toBe(
      `failure at '${REDACTED}' could not be read`,
    );
    expect(cleanTelemetryString('failure at C:\\Users\\alice\\file.txt, retrying now')).toBe(
      `failure at ${REDACTED}, retrying now`,
    );
    expect(cleanTelemetryString('failure at /home/alice/file.txt, retrying now')).toBe(
      `failure at ${REDACTED}, retrying now`,
    );
    expect(cleanTelemetryString('failed at C:\\Users\\alice\\cache: permission denied')).toBe(
      `failed at ${REDACTED}: permission denied`,
    );
    expect(cleanTelemetryString('failed at C:\\Users\\alice\\cache\npermission denied')).toBe(
      `failed at ${REDACTED}\npermission denied`,
    );
  });

  it('redacts each POSIX path separately and stops at diagnostic boundaries', () => {
    expect(cleanTelemetryString('open /home/a/x.txt, see /tmp/log.txt')).toBe(
      `open ${REDACTED}, see ${REDACTED}`,
    );
    expect(cleanTelemetryString('open /home/a/x.txt see /tmp/log.txt')).toBe(
      `open ${REDACTED} see ${REDACTED}`,
    );
    expect(cleanTelemetryString('failed at /home/alice/cache: permission denied')).toBe(
      `failed at ${REDACTED}: permission denied`,
    );
    expect(cleanTelemetryString('failed at /home/alice/cache, retrying now')).toBe(
      `failed at ${REDACTED}, retrying now`,
    );
    expect(cleanTelemetryString('failed at /home/alice/cache\npermission denied')).toBe(
      `failed at ${REDACTED}\npermission denied`,
    );
  });

  it('leaves non-path text alone', () => {
    expect(cleanTelemetryString('edit failed: missing old_string')).toBe(
      'edit failed: missing old_string',
    );
  });

  it('bounds synchronous cleaning for oversized telemetry lines', () => {
    expect(cleanTelemetryString(`/home/${'a.'.repeat(30_000)}x`)).toBe(
      '<REDACTED: oversized telemetry-line>',
    );
  });

  it('keeps long multi-line values and only replaces the oversized line', () => {
    const longLine = 'x'.repeat(9000);
    expect(cleanTelemetryString(`start\n${longLine}\r\n/home/alice/file.txt done`)).toBe(
      `start\n<REDACTED: oversized telemetry-line>\r\n${REDACTED} done`,
    );
    const manyLines = Array.from({ length: 2000 }, (_, i) => `line ${String(i)}`).join('\n');
    expect(cleanTelemetryString(manyLines)).toBe(manyLines);
  });

  it('caps total cleaning work across many long lines', () => {
    const line = `/home/${'a.'.repeat(4090)}x`;
    const parts = cleanTelemetryString(Array.from({ length: 25 }, () => line).join('\n')).split('\n');
    expect(parts).toHaveLength(5);
    expect(parts.at(-1)).toBe('<REDACTED: oversized telemetry-line>');
  });

  it('splits on Unicode line and paragraph separators', () => {
    expect(cleanTelemetryString('/home/alice/cache\u2028permission denied')).toBe(
      `${REDACTED}\u2028permission denied`,
    );
    expect(cleanTelemetryString('/home/alice/cache\u2029permission denied')).toBe(
      `${REDACTED}\u2029permission denied`,
    );
  });

  it('ends a Windows dependency path before a following POSIX or UNC entry', () => {
    expect(cleanTelemetryString('C:\\Users\\alice\\node_modules\\pkg;/home/bob/private')).toBe(
      `node_modules/pkg;${REDACTED}`,
    );
    expect(cleanTelemetryString('C:\\Users\\alice\\node_modules\\pkg,/home/bob/private')).toBe(
      `node_modules/pkg,${REDACTED}`,
    );
    expect(
      cleanTelemetryString('C:\\Users\\alice\\node_modules\\pkg&&\\\\srv\\share\\bob\\x.txt'),
    ).toBe(`node_modules/pkg&&${REDACTED}`);
  });

  it('keeps POSIX dependency lookups case-sensitive even with backslashes in names', () => {
    expect(
      cleanTelemetryString('///home/alice/foo\\bar/NODE_MODULES/private-project/secret.js'),
    ).toBe(REDACTED);
    expect(cleanTelemetryString('//home/alice/foo\\bar/NODE_MODULES/x.js')).toBe(REDACTED);
    expect(cleanTelemetryString('C:\\Users\\a\\NODE_MODULES\\pkg\\i.js')).toBe(
      'NODE_MODULES/pkg/i.js',
    );
  });

  it.each(['source.c++', 'my_file.tar_gz', 'notes.averyveryverylongextension'])(
    'keeps the diagnostic after a punctuated or long extension (%s)',
    (name) => {
      expect(cleanTelemetryString(`/home/alice/${name} failed to compile`)).toBe(
        `${REDACTED} failed to compile`,
      );
      expect(cleanTelemetryString(`C:\\Users\\alice\\${name} failed to compile`)).toBe(
        `${REDACTED} failed to compile`,
      );
    },
  );

  it('collapses everything past the value budget into a single marker', () => {
    const cleaned = cleanTelemetryString('x\n'.repeat(100_000));
    expect(cleaned.length).toBeLessThan(70_000);
    expect(cleaned.endsWith('<REDACTED: oversized telemetry-line>')).toBe(true);
    expect(cleaned.split('<REDACTED: oversized telemetry-line>')).toHaveLength(2);
  });

  it('splits labeled paths separated by whitespace', () => {
    expect(cleanTelemetryString('old=C:\\Users\\alice\\cache new=D:\\Users\\bob\\private')).toBe(
      `old=${REDACTED} new=${REDACTED}`,
    );
    expect(cleanTelemetryString('old=/home/alice/node_modules/pkg new=/home/bob/private')).toBe(
      `old=node_modules/pkg new=${REDACTED}`,
    );
  });

  it('redacts UNC paths with a separator run between host and share', () => {
    expect(cleanTelemetryString('\\\\server\\\\share\\alice\\secret.txt')).toBe(REDACTED);
  });

  it('stops extensionless POSIX paths at shell operators', () => {
    expect(cleanTelemetryString('/home/alice/cache&&echo retry')).toBe(`${REDACTED}&&echo retry`);
    expect(cleanTelemetryString('/home/alice/cache||echo retry')).toBe(`${REDACTED}||echo retry`);
  });

  it('leaves spaced division and relative slash text intact', () => {
    expect(cleanTelemetryString('result = total / count / duration')).toBe(
      'result = total / count / duration',
    );
    expect(cleanTelemetryString('branch feature/foo / status clean')).toBe(
      'branch feature/foo / status clean',
    );
    expect(cleanTelemetryString('/home/alice/private /secret.txt')).toBe(REDACTED);
  });

  it('still redacts emails and URLs before paths', () => {
    expect(cleanTelemetryString('user@example.com')).toBe('<REDACTED: Email>');
    expect(cleanTelemetryString('see https://example.com/a/b for details')).toBe(
      'see <REDACTED: URL> for details',
    );
  });

  it('handles dotted diagnostics, POSIX backslashes, Unicode casefold offsets, and mixed roots', () => {
    expect(cleanTelemetryString('/home/alice/file.txt is not supported by node.js 24')).toBe(
      `${REDACTED} is not supported by node.js 24`,
    );
    expect(cleanTelemetryString('C:\\Users\\alice\\file.txt is not supported by node.js 24')).toBe(
      `${REDACTED} is not supported by node.js 24`,
    );
    expect(cleanTelemetryString(String.raw`/home/alice/foo\node_modules/private-project/secret.txt`)).toBe(
      REDACTED,
    );
    expect(cleanTelemetryString('C:\\Users\\İpek\\node_modules\\pkg\\index.js')).toBe(
      'node_modules/pkg/index.js',
    );
    expect(cleanTelemetryString('old=C:\\Users\\alice\\node_modules\\pkg new=/home/bob/private')).toBe(
      `old=node_modules/pkg new=${REDACTED}`,
    );
    expect(cleanTelemetryString('[C:\\Users\\alice\\cache][D:\\Users\\bob\\private]')).toBe(
      `[${REDACTED}][${REDACTED}]`,
    );
    expect(cleanTelemetryString('/home/alice/cache 无法读取文件')).toBe(
      `${REDACTED} 无法读取文件`,
    );
    expect(cleanTelemetryString('C:\\Users\\alice\\cache; retrying')).toBe(
      `${REDACTED}; retrying`,
    );
  });
});

describe('cleanTelemetryProperties', () => {
  it('redacts string values and leaves non-strings untouched', () => {
    expect(
      cleanTelemetryProperties({
        path: '/home/李明/proj/secret.txt',
        count: 3,
        ok: true,
      }),
    ).toEqual({
      path: REDACTED,
      count: 3,
      ok: true,
    });
  });
});

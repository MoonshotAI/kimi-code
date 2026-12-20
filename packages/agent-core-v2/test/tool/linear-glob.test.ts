import picomatch from 'picomatch';
import { describe, expect, it } from 'vitest';

import { isLinearGlobMatch, type LinearGlobOptions } from '#/tool/linear-glob';

const PARITY_PATTERNS = [
  '*',
  '**',
  '**/*',
  'a/**/b',
  './foo/*',
  'foo/',
  '*.js',
  '.*.js',
  '*.!(*a)',
  '!(foo)',
  '!(foo)bar',
  'a/!(foo)/b',
  '**/!(*.d).ts',
  '!(foo*bar)baz',
  '@(a|b|c)',
  '?(a|b)c',
  '+(a|b)c',
  '*(a|b)c',
  '*(*/)foo*',
  '[a-z]*',
  '[!a-z]*',
  '[^a-z]*',
  '[[:alpha:]][[:digit:]]',
  'foo[]a]bar',
  'foo[a-z-]bar',
  '{a,b}/*',
  '{1..5}',
  'echo (foo|bar)',
  'echo $HOME ^start',
  'a+b',
  '"quoted * string"',
  '\\*escaped\\?',
  'C:\\1\\foo',
  'foo\\bar\\baz',
  '!foo*',
  '!!foo*',
  'mcp__server__@(read|write)',
  'mcp__server__get_?_details',
  'Edit(/repo/Sub/**)',
  '/etc/**',
  '!./src/**',
  'git *',
  'αβγ*',
  '😀*🚀',
  'a\\x41b',
  'a\\u0042b',
  'a\\0b',
  'a\\07b',
  'a\\cAb',
] as const;

const PARITY_VALUES = [
  '',
  'a',
  'b',
  'c',
  'foo',
  'foo/',
  './foo/bar',
  'a/b',
  'a/x/b',
  'a/x/y/b',
  'axxb',
  'index.js',
  '.hidden.js',
  'dir/.hidden.js',
  'a.a',
  'a.b',
  'foobar',
  'barbar',
  'a/foo/b',
  'a/bar/b',
  'src/types.d.ts',
  'src/index.ts',
  'fooxxxbarbaz',
  'fooxxxquxbaz',
  'ac',
  'bc',
  'abc',
  'aabbc',
  'foo.py',
  'a/b/foo.py',
  'z1',
  'A1',
  '9a',
  'foo]bar',
  'fooabar',
  'foo-bar',
  'a/x',
  'b/y',
  '3',
  '6',
  'echo foo',
  'echo bar',
  'echo $HOME ^start',
  'a+b',
  'aab',
  'quoted * string',
  '*escaped?',
  'C:\\1\\foo',
  'C:\u0001foo',
  'foo\\bar\\baz',
  'bar',
  'foo123',
  'bar\nbaz',
  'python3 -c "1\n2"',
  '\nfoo',
  'mcp__server__read',
  'mcp__server__delete',
  'mcp__server__get_1_details',
  '/repo/sub/a.ts',
  '/REPO/SUB/A.TS',
  '/etc/passwd',
  './src/a.ts',
  'git status',
  'αβγ123',
  'ΑΒΓ123',
  '😀hello🚀',
  'aAb',
  'aBb',
  'a\u0000b',
  'a\u0007b',
  'a\u0001b',
] as const;

const OPTION_VARIANTS: readonly (LinearGlobOptions | undefined)[] = [
  undefined,
  { nocase: true },
  { dot: true },
  { nonegate: true },
  { dot: true, nocase: true, nonegate: true },
];

describe('isLinearGlobMatch', () => {
  it('matches picomatch semantics across glob, extglob, bracket, brace, and escape forms', () => {
    for (const options of OPTION_VARIANTS) {
      for (const pattern of PARITY_PATTERNS) {
        for (const value of PARITY_VALUES) {
          expect(isLinearGlobMatch(value, pattern, options)).toBe(
            picomatch.isMatch(value, pattern, options),
          );
        }
      }
    }
  });

  it('rejects empty patterns consistently with picomatch', () => {
    expect(() => isLinearGlobMatch('foo', '')).toThrow(TypeError);
  });

  it('does not stall on backreference patterns combined with quantified groups', { timeout: 1_000 }, () => {
    expect(isLinearGlobMatch(`${'a'.repeat(5_000)}b`, '((a+)\\1)+c')).toBe(false);
    expect(isLinearGlobMatch('aa', '(a)\\1')).toBe(true);
    expect(isLinearGlobMatch('ab', '(a)\\1')).toBe(false);
  });
});

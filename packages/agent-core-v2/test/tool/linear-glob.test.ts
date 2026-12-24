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
  '(a)\\1',
  '(?<g>a)\\k<g>',
  '(a)\\k<g>',
  '(?<g>a+)b',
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
  'aa',
  'ab',
  'ak<g>',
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

  it.each([
    {
      label: 'numeric backreference to plus-quantified capture',
      pattern: '(a+)\\1',
      value: `${'a'.repeat(50_000)}b`,
    },
    {
      label: 'case-insensitive numeric backreference to plus-quantified capture',
      pattern: '(a+)\\1',
      value: `${'a'.repeat(50_000)}b`,
      options: { nocase: true } satisfies LinearGlobOptions,
    },
    {
      label: 'numeric backreference to star-quantified capture',
      pattern: '(a*)\\1',
      value: `${'a'.repeat(50_000)}b`,
    },
    {
      label: 'named backreference to plus-quantified capture',
      pattern: '(?<g>a+)\\k<g>',
      value: `${'a'.repeat(50_000)}b`,
    },
    {
      label: 'numeric backreference to named plus-quantified capture',
      pattern: '(?<g>a+)\\1',
      value: `${'a'.repeat(50_000)}b`,
    },
    {
      label: 'nested capture with numeric backreference',
      pattern: '((a+))\\2',
      value: `${'a'.repeat(50_000)}b`,
    },
    {
      label: 'quantified group wrapping backreference',
      pattern: '((a+)\\1)+c',
      value: `${'a'.repeat(50_000)}b`,
    },
    {
      label: 'multiple unbounded captures with backreferences',
      pattern: '(a+)(a+)\\1\\2',
      value: `${'a'.repeat(50_000)}b`,
    },
    {
      label: 'alternating capture with numeric backreference',
      pattern: '(a|aa)\\1',
      value: `${'a'.repeat(50_000)}b`,
    },
    {
      label: 'alternating named capture with named backreference',
      pattern: '(?<g>a|aa)\\k<g>',
      value: `${'a'.repeat(50_000)}b`,
    },
    {
      label: 'repeated alternation cascade with backreference',
      pattern: `${'(a|a)'.repeat(30)}\\1c`,
      value: `${'a'.repeat(30)}b`,
    },
    {
      label: 'repeated optional extglob cascade with backreference',
      pattern: `${'?(a)'.repeat(30)}(b)\\1`,
      value: `${'a'.repeat(30)}c`,
    },
    {
      label: 'lookahead capture with backreference',
      pattern: '(?=(a+))\\1',
      value: `${'a'.repeat(50_000)}b`,
    },
    {
      label: 'backreference inside positive lookahead',
      pattern: '(a+)(?=\\1)',
      value: `${'a'.repeat(50_000)}b`,
    },
    {
      label: 'negated extglob wrapping backreference',
      pattern: '!((a+)\\1)',
      value: `${'a'.repeat(50_000)}b`,
    },
  ])(
    'blocks non-deterministic backreference fallback without stalling: $label',
    { timeout: 1_000 },
    ({ pattern, value, options }) => {
      expect(isLinearGlobMatch(value, pattern, options)).toBe(false);
    },
  );

  it('preserves deterministic zero-backtracking backreference patterns', { timeout: 1_000 }, () => {
    expect(isLinearGlobMatch('aa', '(a)\\1')).toBe(true);
    expect(isLinearGlobMatch('ab', '(a)\\1')).toBe(false);
    expect(isLinearGlobMatch('aA', '(a)\\1', { nocase: true })).toBe(true);
    expect(isLinearGlobMatch('aa', '(?<g>a)\\k<g>')).toBe(true);
    expect(isLinearGlobMatch('ab', '(?<g>a)\\k<g>')).toBe(false);
    expect(isLinearGlobMatch('ak<g>', '(?<g>a)\\k<g>')).toBe(false);
    expect(isLinearGlobMatch('ak<g>', '(a)\\k<g>')).toBe(true);
    expect(isLinearGlobMatch('zz', '([a-z])\\1')).toBe(true);
    expect(isLinearGlobMatch('za', '([a-z])\\1')).toBe(false);
    expect(isLinearGlobMatch(`${'a'.repeat(50_000)}b`, '(a)\\1')).toBe(false);
  });
});

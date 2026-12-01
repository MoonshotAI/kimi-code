import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test } from 'bun:test';

import { digestOf, ledgerVerdict, staleEntries } from '../lib/no-comments-ledger.mjs';

const violation = (snippet: string) => ({ line: 1, snippet, isDirective: false, jsdoc: false });

test('a dropped-and-replaced comment is a swap, not a pass', () => {
  const allowed = { count: 2, digest: digestOf([violation('// a'), violation('// b')]) };

  expect(ledgerVerdict([violation('// a'), violation('// b')], allowed)).toBe('accepted');
  expect(ledgerVerdict([violation('// a'), violation('// new')], allowed)).toBe('swapped');
  // One reviewed comment removed and a new one added: the count drops, so the
  // old equal-count-only comparison never ran.
  expect(ledgerVerdict([violation('// a'), violation('// new')], { ...allowed, count: 3 })).toBe(
    'swapped',
  );
  expect(ledgerVerdict([violation('// a'), violation('// b'), violation('// c')], allowed)).toBe(
    'rejected',
  );
});

test('stale baseline entries are listed', () => {
  const baseline = new Map([
    ['packages/a/src/x.ts', { count: 1, digest: 'abc' }],
    ['packages/a/src/y.ts', { count: 2, digest: 'def' }],
  ]);

  expect(staleEntries(baseline, new Set(['packages/a/src/y.ts']))).toEqual([
    'packages/a/src/x.ts  1',
  ]);
});

test('the check fails on a stale ledger entry and on any digest change', () => {
  const script = readFileSync(join(import.meta.dirname, '..', 'check-no-comments.mjs'), 'utf8');

  expect(script).toContain('ledgerVerdict(violations, allowed)');
  expect(script).toContain('const stale = staleEntries(baseline, matchedBaseline);');
  const staleBlock = script.slice(script.indexOf('if (stale.length > 0) {', script.indexOf('process.exit(1)')));
  expect(staleBlock).toContain('process.exit(1)');
});

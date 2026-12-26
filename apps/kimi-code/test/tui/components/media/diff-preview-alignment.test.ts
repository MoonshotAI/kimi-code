import { describe, expect, it } from 'vitest';

import { buildDeletionTable } from '#/tui/components/media/diff-alignment';
import { computeDiffLines } from '#/tui/components/media/diff-preview';

describe('edit preview alignment', () => {
  it('stays below 64 comparisons per line for an insertion at the top and deletion at the end', () => {
    const size = 500;
    let comparisons = 0;
    const shouldDelete = buildDeletionTable(size, size, (i, j) => {
      comparisons++;
      return i + 1 === j;
    });
    expect(shouldDelete(size, size)).toBe(true);
    expect(comparisons).toBeLessThan(size * 64);
  });

  it('keeps all deletions before additions when every line changes', () => {
    expect(computeDiffLines('A\nB', 'C\nD')).toEqual([
      { kind: 'delete', lineNum: 1, code: 'A' },
      { kind: 'delete', lineNum: 2, code: 'B' },
      { kind: 'add', lineNum: 1, code: 'C' },
      { kind: 'add', lineNum: 2, code: 'D' },
    ]);
  });

  it('matches the last copy of a repeated line and preserves the original line numbers', () => {
    expect(computeDiffLines('A\nA\nB', 'A\nB', 11, 107)).toEqual([
      { kind: 'delete', lineNum: 11, code: 'A' },
      { kind: 'context', lineNum: 107, code: 'A' },
      { kind: 'context', lineNum: 108, code: 'B' },
    ]);
  });

  it('keeps the same line highlighted when two alignments are equally short', () => {
    expect(computeDiffLines('A\nB', 'B\nA')).toEqual([
      { kind: 'delete', lineNum: 1, code: 'A' },
      { kind: 'context', lineNum: 1, code: 'B' },
      { kind: 'add', lineNum: 2, code: 'A' },
    ]);
  });

  it.each([8, 9, 33])('keeps a block shifted by %i lines in both directions', (shift) => {
    const block = Array.from({ length: 80 }, (_, i) => 'line ' + String(i));
    const head = Array<string>(shift).fill('head');
    const tail = Array<string>(shift).fill('tail');
    const before = [...block, ...tail].join('\n');
    const after = [...head, ...block].join('\n');

    const forward = computeDiffLines(before, after, 11, 107);
    const backward = computeDiffLines(after, before, 107, 11);
    expect(forward).toEqual([
      ...head.map((code, i) => ({ kind: 'add', lineNum: 107 + i, code })),
      ...block.map((code, i) => ({ kind: 'context', lineNum: 107 + shift + i, code })),
      ...tail.map((code, i) => ({ kind: 'delete', lineNum: 11 + block.length + i, code })),
    ]);
    expect(backward).toEqual([
      ...head.map((code, i) => ({ kind: 'delete', lineNum: 107 + i, code })),
      ...block.map((code, i) => ({ kind: 'context', lineNum: 11 + i, code })),
      ...tail.map((code, i) => ({ kind: 'add', lineNum: 11 + block.length + i, code })),
    ]);
    expect(computeDiffLines(before, after, 11, 107, true)).toEqual(forward.slice(0, -shift));
  });
});

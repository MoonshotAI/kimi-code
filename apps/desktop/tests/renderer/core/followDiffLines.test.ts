import { describe, expect, it } from 'vitest';
import { buildWholeFileDiffLines, followDiffLine, followDiffLines, followOldLineRanges, parseDiff } from '../../../src/renderer/core/client';
import type { DiffViewLine } from '../../../src/renderer/core/client/types';

const BASE = ['alpha', '}', 'beta', '}', 'gamma', '}', 'delta'];

function diffOf(after: readonly string[], before: readonly string[] = BASE): DiffViewLine[] {
  return buildWholeFileDiffLines(`${before.join('\n')}\n`, `${after.join('\n')}\n`)!;
}

function lineOf(lines: readonly DiffViewLine[], side: 'oldNo' | 'newNo', no: number): DiffViewLine {
  return lines.find((line) => line[side] === no)!;
}

describe('followDiffLine', () => {
  it('follows an unchanged line past repeated lines when lines are added above it', () => {
    const before = diffOf(BASE.with(6, 'edited'));
    const after = diffOf(['}', 'new', ...BASE.with(6, 'edited')]);
    expect(followDiffLine(lineOf(before, 'newNo', 4), before, after)).toMatchObject({ text: '}', oldNo: 4, newNo: 6 });
  });

  it('follows an added line and gives up once it is rewritten', () => {
    const before = diffOf(BASE.toSpliced(2, 0, 'added'));
    const added = lineOf(before, 'newNo', 3);
    expect(followDiffLine(added, before, diffOf(['top', ...BASE.toSpliced(2, 0, 'added')]))).toMatchObject({ type: 'add', newNo: 4 });
    expect(followDiffLine(added, before, diffOf(BASE.toSpliced(2, 0, 'rewritten')))).toBeNull();
    expect(followDiffLine(added, before, [])).toBeNull();
  });

  it('turns to the old side when a context line is deleted and back when a deleted line is restored', () => {
    const edited = diffOf(BASE.with(6, 'edited'));
    const without = diffOf(BASE.with(6, 'edited').toSpliced(4, 1));
    const context = lineOf(edited, 'newNo', 5);
    const deleted = followDiffLine(context, edited, without);
    expect(deleted).toMatchObject({ type: 'del', text: 'gamma', oldNo: 5 });
    expect(followDiffLine(deleted!, without, edited)).toMatchObject({ type: 'context', newNo: 5 });
  });

  it('follows several lines at once and marks the lost ones', () => {
    const before = diffOf(BASE.toSpliced(2, 0, 'one', 'two'));
    const after = diffOf(['top', ...BASE.toSpliced(2, 0, 'one', 'changed')]);
    const lines = [3, 4, 5].map((no) => lineOf(before, 'newNo', no));
    expect(followDiffLines(lines, before, after).map((line) => line?.newNo ?? null)).toEqual([4, null, 6]);
  });

  it('matches by text when the old side itself moved', () => {
    const before = parseDiff('@@ -10,3 +10,3 @@\n keep\n-old\n+new\n tail\n');
    const after = parseDiff('@@ -14,3 +14,3 @@\n keep\n-old\n+new\n tail\n');
    const between = parseDiff('@@ -10,3 +10,3 @@\n other\n-x\n+y\n z\n@@ -14,3 +14,3 @@\n keep\n-old\n+new\n tail\n');
    expect(followDiffLine(lineOf(before, 'oldNo', 11), before, between)).toMatchObject({ type: 'del', oldNo: 15 });
    expect(followDiffLine(lineOf(before, 'newNo', 11), before, after)).toMatchObject({ type: 'add', newNo: 15 });
  });
});

describe('followOldLineRanges', () => {
  it('keeps ranges while the old side stays and shifts or drops them when it moves', () => {
    const before = diffOf(BASE.with(0, 'edited'));
    const ranges = [[3, 5]] as const;
    expect(followOldLineRanges(ranges, before, diffOf(['top', ...BASE]))).toBe(ranges);
    const rebased = ['zero', ...BASE];
    expect(followOldLineRanges(ranges, before, diffOf(rebased.with(1, 'edited'), rebased))).toEqual([[4, 6]]);
    expect(followOldLineRanges(ranges, before, diffOf(['b'], ['q', 'r', 's', 't', 'u']))).toEqual([]);
  });
});

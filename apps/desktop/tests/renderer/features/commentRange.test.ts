import { describe, expect, it } from 'vitest';
import { buildWholeFileDiffLines } from '../../../src/renderer/core/client';
import type { DiffViewLine } from '../../../src/renderer/core/client/types';
import { codeOf, followPick, pickableRuns, pickOf, rangeLabel, rangePayload, type CommentPick } from '../../../src/renderer/features/changes/commentRange';
import { buildHunks } from '../../../src/renderer/features/changes/diffModel';

const BASE = Array.from({ length: 30 }, (_, index) => `line ${index + 1}`);

function diffOf(after: readonly string[]): DiffViewLine[] {
  return buildWholeFileDiffLines(`${BASE.join('\n')}\n`, `${after.join('\n')}\n`)!;
}

const LINES = diffOf(BASE.with(4, 'line 5 new').with(24, 'line 25 new'));
const label = (pick: CommentPick): string => rangeLabel(pick, (key, named) => [key, named['from'], named['to']].join(' '));
const anchorOf = (pick: CommentPick) => ({ key: 'k', path: 'a.ts', ...pick, lines: LINES });

describe('comment ranges', () => {
  it('offers only the picked side and never crosses a collapsed gap', () => {
    const hunks = buildHunks(LINES);
    const [first, second] = pickableRuns(hunks, 'new', false);
    expect(first!.every((line) => line.newNo !== undefined)).toBe(true);
    expect(first!.at(-1)!.newNo).toBeLessThan(second![0]!.newNo! - 1);
    expect(pickableRuns(hunks, 'old', false)[0]!.map((line) => line.text)).toContain('line 5');
    expect(pickableRuns(hunks, 'old', false)[0]!.map((line) => line.text)).not.toContain('line 5 new');
  });

  it('names mixed unified ranges by both sides and quotes them as a diff', () => {
    const run = pickableRuns(buildHunks(LINES), 'unified', false)[0]!;
    const from = run.findIndex((line) => line.type === 'del');
    const changed = pickOf(run.slice(from, from + 2), 'unified');
    expect(label(changed)).toBe('diff.linesMixed −5 +5');
    expect(codeOf(changed)).toBe('-line 5\n+line 5 new');
    expect(rangePayload(changed)).toEqual({ side: 'both', oldLines: [5, 5], newLines: [5, 5] });

    const added = pickOf(run.slice(from + 1, from + 3), 'unified');
    expect(label(added)).toBe('diff.lines 5 6');
    expect(codeOf(added)).toBe('line 5 new\nline 6');
    expect(rangePayload(added)).toEqual({ side: 'new', newLines: [5, 6] });
    expect(rangePayload(pickOf(added.covered.slice(0, 1), 'unified'))).toBeUndefined();
  });

  it('keeps a split range on the old side', () => {
    const run = pickableRuns(buildHunks(LINES), 'old', false)[0]!;
    const pick = pickOf(run.filter((line) => line.oldNo! >= 4 && line.oldNo! <= 6), 'old');
    expect(label(pick)).toBe('diff.linesOld 4 6');
    expect(codeOf(pick)).toBe('line 4\nline 5\nline 6');
    expect(rangePayload(pick)).toEqual({ side: 'old', oldLines: [4, 6] });
  });

  it('follows a range through edits above and inside it, and reports it gone once every line is', () => {
    const run = pickableRuns(buildHunks(LINES), 'new', false)[0]!;
    const pick = pickOf(run.filter((line) => line.newNo! >= 5 && line.newNo! <= 7), 'new');
    const moved = followPick(anchorOf(pick), diffOf(['top', ...BASE.with(4, 'line 5 new').toSpliced(6, 0, 'inside')]), false)!;
    expect(label(moved)).toBe('diff.lines 6 9');
    expect(codeOf(moved)).toBe('line 5 new\nline 6\ninside\nline 7');
    expect(followPick(anchorOf(pick), diffOf(BASE.toSpliced(4, 3)), false)).toBeNull();
    expect(followPick(anchorOf(pick), [], false)).toBeNull();
  });
});

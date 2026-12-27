import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  buildDiffLines,
  buildWholeFileDiffLines,
  diffStats,
  splitLines,
  type DiffViewLine,
  type WholeFileDiffUnavailable,
} from '../../../src/renderer/core/client';

function referenceLcsLength(oldLines: readonly string[], newLines: readonly string[]): number {
  const n = oldLines.length;
  const m = newLines.length;
  let prev = new Int32Array(m + 1);
  let curr = new Int32Array(m + 1);
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      curr[j] =
        oldLines[i - 1] === newLines[j - 1]
          ? prev[j - 1]! + 1
          : Math.max(prev[j]!, curr[j - 1]!);
    }
    const tmp = prev;
    prev = curr;
    curr = tmp;
    curr.fill(0);
  }
  return prev[m]!;
}

function expectValidOptimalDiff(
  rows: DiffViewLine[] | null,
  expectedOld: readonly string[],
  expectedNew: readonly string[],
  expectedLcs: number,
): void {
  expect(rows).not.toBeNull();
  const list = rows ?? [];
  const reconstructedOld: string[] = [];
  const reconstructedNew: string[] = [];
  const oldNos: number[] = [];
  const newNos: number[] = [];
  const invalidRows: string[] = [];
  let contextCount = 0;

  for (let idx = 0; idx < list.length; idx++) {
    const row = list[idx]!;
    if (idx > 0 && list[idx - 1]!.type === 'add' && row.type === 'del') {
      invalidRows.push(`add-before-del@${idx}`);
    }
    if (row.type === 'context') {
      if (row.oldNo === undefined || row.newNo === undefined) {
        invalidRows.push(`context-no@${idx}`);
      } else {
        oldNos.push(row.oldNo);
        newNos.push(row.newNo);
      }
      reconstructedOld.push(row.text);
      reconstructedNew.push(row.text);
      contextCount++;
    } else if (row.type === 'del') {
      if (row.oldNo === undefined || row.newNo !== undefined) {
        invalidRows.push(`del-no@${idx}`);
      } else {
        oldNos.push(row.oldNo);
      }
      reconstructedOld.push(row.text);
    } else if (row.type === 'add') {
      if (row.oldNo !== undefined || row.newNo === undefined) {
        invalidRows.push(`add-no@${idx}`);
      } else {
        newNos.push(row.newNo);
      }
      reconstructedNew.push(row.text);
    } else {
      invalidRows.push(`unexpected-type:${row.type}@${idx}`);
    }
  }

  expect(invalidRows).toEqual([]);
  expect(oldNos).toEqual(Array.from({ length: expectedOld.length }, (_, i) => i + 1));
  expect(newNos).toEqual(Array.from({ length: expectedNew.length }, (_, i) => i + 1));
  expect(reconstructedOld).toEqual(expectedOld);
  expect(reconstructedNew).toEqual(expectedNew);
  expect(contextCount).toBe(expectedLcs);
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeLineSequence(rng: () => number, length: number, alphabet: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < length; i++) {
    out.push(alphabet[Math.floor(rng() * alphabet.length)]!);
  }
  return out;
}

describe('buildDiffLines and buildWholeFileDiffLines', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    { name: 'both empty', before: '', after: '' },
    { name: 'single newline vs empty', before: '\n', after: '' },
    { name: 'empty vs single newline', before: '', after: '\n' },
    { name: 'both single newline', before: '\n', after: '\n' },
    { name: 'identical single line', before: 'alpha', after: 'alpha' },
    { name: 'changed single line', before: 'alpha', after: 'beta' },
    { name: 'pure deletion', before: 'a\nb\nc', after: '' },
    { name: 'pure insertion', before: '', after: 'a\nb\nc' },
    { name: 'CRLF identical', before: 'a\r\nb\r\n', after: 'a\r\nb\r\n' },
    { name: 'CRLF middle edit', before: 'a\r\nb\r\nc\r\n', after: 'a\r\nB\r\nc\r\n' },
    { name: 'CRLF vs LF mismatch', before: 'a\r\nb\r\n', after: 'a\nb\n' },
    { name: 'whitespace-only lines', before: '\n \n\t\n  \n', after: '\n  \n\t\n \n' },
    { name: 'single line split with inner match', before: 'x', after: 'p\nx\nq' },
    { name: 'single line split without match', before: 'x', after: 'p\nq\nr' },
    { name: 'multi-line join with inner match', before: 'p\nx\nq', after: 'x' },
    { name: 'multi-line join without match', before: 'p\nq\nr', after: 'x' },
    { name: 'complete rewrite', before: 'a\nb\nc\nd', after: 'w\nx\ny\nz' },
    { name: 'completely reversed', before: '1\n2\n3\n4\n5\n6', after: '6\n5\n4\n3\n2\n1' },
    { name: 'repeated braces and blanks', before: '{\n\n}\n{\n\n}\n', after: '{\n  a\n}\n\n{\n  b\n}\n' },
    { name: 'asymmetric short to long', before: 'b\nd', after: 'a\nb\nc\nd\ne\nf\ng' },
    { name: 'asymmetric long to short', before: 'a\nb\nc\nd\ne\nf\ng', after: 'b\nd' },
  ])('produces a valid minimal diff for $name', ({ before, after }) => {
    const oldLines = splitLines(before);
    const newLines = splitLines(after);
    const expectedLcs = referenceLcsLength(oldLines, newLines);
    expectValidOptimalDiff(buildDiffLines(before, after), oldLines, newLines, expectedLcs);

    const oldWhole = splitLines(before === '' || before.endsWith('\n') ? before : `${before}\u0000`);
    const newWhole = splitLines(after === '' || after.endsWith('\n') ? after : `${after}\u0000`);
    const wholeExpectedLcs = referenceLcsLength(oldWhole, newWhole);
    expectValidOptimalDiff(buildWholeFileDiffLines(before, after), oldLines, newLines, wholeExpectedLcs);
  });

  it('handles trailing-newline semantics and literal NUL characters in whole-file diffs', () => {
    expect(buildWholeFileDiffLines('a\nb', 'a\nb\nc')).toEqual([
      { type: 'context', text: 'a', oldNo: 1, newNo: 1 },
      { type: 'del', text: 'b', oldNo: 2 },
      { type: 'add', text: 'b', newNo: 2 },
      { type: 'add', text: 'c', newNo: 3 },
    ]);
    expect(buildWholeFileDiffLines('a', 'a')).toEqual([
      { type: 'context', text: 'a', oldNo: 1, newNo: 1 },
    ]);
    expect(buildWholeFileDiffLines('x\na', 'a')).toEqual([
      { type: 'del', text: 'x', oldNo: 1 },
      { type: 'context', text: 'a', oldNo: 2, newNo: 1 },
    ]);
    expect(buildWholeFileDiffLines('a\u0000\nb\n', 'a\u0000\nB\n')).toEqual([
      { type: 'context', text: 'a\u0000', oldNo: 1, newNo: 1 },
      { type: 'del', text: 'b', oldNo: 2 },
      { type: 'add', text: 'B', newNo: 2 },
    ]);
  });

  it('matches reference 2D LCS optimality across 500 seeded random and adversarial inputs', () => {
    const rng = mulberry32(0x5eed1234);
    const alphabets: readonly (readonly string[])[] = [
      ['a', 'b'],
      ['a', 'b', 'c'],
      ['', '}', '{', 'return;'],
      ['l0', 'l1', 'l2', 'l3', 'l4', 'l5', 'l6', 'l7', 'l8', 'l9'],
      Array.from({ length: 24 }, (_, i) => `tok-${i}`),
    ];

    for (let trial = 0; trial < 500; trial++) {
      const alphabet = alphabets[trial % alphabets.length]!;
      const n = trial % 17 === 0 ? Math.floor(rng() * 3) : Math.floor(rng() * 32);
      const m = trial % 19 === 0 ? Math.floor(rng() * 3) : Math.floor(rng() * 32);
      const oldLines = makeLineSequence(rng, n, alphabet);
      const newLines = makeLineSequence(rng, m, alphabet);
      const before = oldLines.length > 0 ? `${oldLines.join('\n')}\n` : '';
      const after = newLines.length > 0 ? `${newLines.join('\n')}\n` : '';
      const expectedLcs = referenceLcsLength(oldLines, newLines);

      expectValidOptimalDiff(buildDiffLines(before, after), oldLines, newLines, expectedLcs);
      expectValidOptimalDiff(buildWholeFileDiffLines(before, after), oldLines, newLines, expectedLcs);
    }
  });

  it('respects exact size guards in buildDiffLines and succeeds up to the boundary', () => {
    const boundaryLines = Array.from({ length: 999 }, (_, i) => `line-${i}`);
    const boundaryAfter = boundaryLines.with(500, 'edited-500');
    const boundaryRows = buildDiffLines(boundaryLines.join('\n'), boundaryAfter.join('\n'));
    expect(boundaryRows).not.toBeNull();
    expect(diffStats(boundaryRows!)).toEqual({ added: 1, removed: 1 });

    const overCells = Array.from({ length: 1000 }, (_, i) => `line-${i}`).join('\n');
    expect(buildDiffLines(overCells, overCells)).toBeNull();

    const overRows = Array.from({ length: 5001 }, (_, i) => `line-${i}`).join('\n');
    expect(buildDiffLines('single', overRows)).toBeNull();
    expect(buildDiffLines(overRows, 'single')).toBeNull();
  });

  it('handles large 950-line fragment diffs and 4000-line whole-file diffs across edit patterns', () => {
    const base950 = Array.from({ length: 950 }, (_, i) => `const value_${i} = ${i};`);
    const scattered950 = base950.map((line, i) => (i % 10 === 0 ? `${line} // updated` : line));
    const rewrite950 = Array.from({ length: 950 }, (_, i) => `export const next_${i} = ${i};`);
    const reversed950 = base950.toReversed();

    const scatteredRows = buildDiffLines(base950.join('\n'), scattered950.join('\n'));
    expect(scatteredRows).not.toBeNull();
    expect(diffStats(scatteredRows!)).toEqual({ added: 95, removed: 95 });

    const rewriteRows = buildDiffLines(base950.join('\n'), rewrite950.join('\n'));
    expect(rewriteRows).not.toBeNull();
    expect(diffStats(rewriteRows!)).toEqual({ added: 950, removed: 950 });

    const reversedRows = buildDiffLines(base950.join('\n'), reversed950.join('\n'));
    expect(reversedRows).not.toBeNull();
    expect(diffStats(reversedRows!)).toEqual({ added: 949, removed: 949 });

    const base4000 = Array.from({ length: 4000 }, (_, i) => `const item_${i} = ${i};`);
    const scattered4000 = base4000.map((line, i) => (i % 10 === 0 ? `const item_${i} = ${i + 1};` : line));
    const rewrite4000 = Array.from({ length: 4000 }, (_, i) => `let replaced_${i} = ${i};`);

    const wholeScattered = buildWholeFileDiffLines(`${base4000.join('\n')}\n`, `${scattered4000.join('\n')}\n`);
    expect(wholeScattered).not.toBeNull();
    expect(diffStats(wholeScattered!)).toEqual({ added: 400, removed: 400 });

    const wholeRewrite = buildWholeFileDiffLines(`${base4000.join('\n')}\n`, `${rewrite4000.join('\n')}\n`);
    expect(wholeRewrite).not.toBeNull();
    expect(diffStats(wholeRewrite!)).toEqual({ added: 4000, removed: 4000 });

    const repeatedBefore = Array.from({ length: 4000 }, (_, i) => (i % 4 === 0 ? '}' : `stmt_${i}`));
    const repeatedAfter = repeatedBefore.map((line, i) => (i % 20 === 0 ? '' : i % 20 === 10 ? '}' : line));
    const wholeRepeated = buildWholeFileDiffLines(
      `${repeatedBefore.join('\n')}\n`,
      `${repeatedAfter.join('\n')}\n`,
    );
    expect(wholeRepeated).not.toBeNull();
    expect(wholeRepeated!.filter((r) => r.oldNo !== undefined).map((r) => r.text)).toEqual(repeatedBefore);
    expect(wholeRepeated!.filter((r) => r.newNo !== undefined).map((r) => r.text)).toEqual(repeatedAfter);
  });

  it('reports line_limit and timeout via onUnavailable in buildWholeFileDiffLines', () => {
    const events: WholeFileDiffUnavailable[] = [];
    const overLimit = Array.from({ length: 11 }, (_, i) => `l${i}`).join('\n');
    expect(buildWholeFileDiffLines(overLimit, 'l0\n', (detail) => events.push(detail), 10)).toBeNull();
    expect(events).toEqual([{ reason: 'line_limit', oldLines: 11, newLines: 1, maxLines: 10 }]);

    let nowMs = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => {
      const current = nowMs;
      nowMs += 250;
      return current;
    });
    const revA = Array.from({ length: 200 }, (_, i) => `row-${i}`);
    const revB = revA.toReversed();
    const timeoutEvents: WholeFileDiffUnavailable[] = [];
    expect(
      buildWholeFileDiffLines(`${revA.join('\n')}\n`, `${revB.join('\n')}\n`, (detail) => timeoutEvents.push(detail)),
    ).toBeNull();
    expect(timeoutEvents).toEqual([{ reason: 'timeout', oldLines: 200, newLines: 200, timeoutMs: 200 }]);
  });
});

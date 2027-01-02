import { diffArrays } from 'diff';
import type { DiffViewLine } from './types';

export type DiffLineRange = readonly [from: number, to: number];

type LineNumber = 'oldNo' | 'newNo';

const MAX_ALIGN_MS = 200;

function hasSameOldSide(before: readonly DiffViewLine[], after: readonly DiffViewLine[]): boolean {
  const texts = new Map<number, string>();
  for (const line of before) {
    if (line.oldNo !== undefined) texts.set(line.oldNo, line.text);
  }
  return after.every((line) => {
    const text = line.oldNo === undefined ? undefined : texts.get(line.oldNo);
    return text === undefined || text === line.text;
  });
}

function alignLines(
  before: readonly DiffViewLine[],
  after: readonly DiffViewLine[],
  side: LineNumber,
  tokenOf: (line: DiffViewLine) => string,
): Map<number, DiffViewLine> {
  const old = before.filter((line) => line[side] !== undefined);
  const next = after.filter((line) => line[side] !== undefined);
  const matched = new Map<number, DiffViewLine>();
  let oldIndex = 0;
  let nextIndex = 0;
  for (const part of diffArrays(old.map(tokenOf), next.map(tokenOf), { timeout: MAX_ALIGN_MS }) ?? []) {
    const count = part.value.length;
    if (!part.added && !part.removed) {
      for (let i = 0; i < count; i++) matched.set(old[oldIndex + i]![side]!, next[nextIndex + i]!);
    }
    if (!part.added) oldIndex += count;
    if (!part.removed) nextIndex += count;
  }
  return matched;
}

export function followDiffLines(
  lines: readonly DiffViewLine[],
  before: readonly DiffViewLine[],
  after: readonly DiffViewLine[],
): (DiffViewLine | null)[] {
  const lazy = <T>(build: () => T): (() => T) => {
    let built: { value: T } | null = null;
    return () => (built ??= { value: build() }).value;
  };
  if (hasSameOldSide(before, after)) {
    const byOldNo = lazy(() => new Map(after.flatMap((line) => (line.oldNo === undefined ? [] : [[line.oldNo, line] as const]))));
    const byNewNo = lazy(() => alignLines(before, after, 'newNo', (item) => (item.oldNo === undefined ? `+${item.text}` : `#${item.oldNo}`)));
    return lines.map(({ oldNo, newNo }) => {
      if (oldNo !== undefined) return byOldNo().get(oldNo) ?? null;
      return newNo === undefined ? null : byNewNo().get(newNo) ?? null;
    });
  }
  const byNewText = lazy(() => alignLines(before, after, 'newNo', (item) => item.text));
  const byOldText = lazy(() => alignLines(before, after, 'oldNo', (item) => item.text));
  return lines.map(({ oldNo, newNo }) => {
    const onNewSide = newNo === undefined ? undefined : byNewText().get(newNo);
    if (onNewSide !== undefined || oldNo === undefined) return onNewSide ?? null;
    return byOldText().get(oldNo) ?? null;
  });
}

export function followDiffLine(
  line: DiffViewLine,
  before: readonly DiffViewLine[],
  after: readonly DiffViewLine[],
): DiffViewLine | null {
  return followDiffLines([line], before, after)[0] ?? null;
}

export function followOldLineRanges(
  ranges: readonly DiffLineRange[],
  before: readonly DiffViewLine[],
  after: readonly DiffViewLine[],
): readonly DiffLineRange[] {
  if (ranges.length === 0 || hasSameOldSide(before, after)) return ranges;
  const matched = alignLines(before, after, 'oldNo', (item) => item.text);
  return ranges.flatMap(([from, to]) => {
    const kept: number[] = [];
    for (let no = from; no <= to; no++) {
      const next = matched.get(no)?.oldNo;
      if (next !== undefined) kept.push(next);
    }
    return kept.length === 0 ? [] : [[kept[0]!, kept.at(-1)!] as const];
  });
}

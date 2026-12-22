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

export function followDiffLine(
  line: DiffViewLine,
  before: readonly DiffViewLine[],
  after: readonly DiffViewLine[],
): DiffViewLine | null {
  const { oldNo, newNo } = line;
  if (hasSameOldSide(before, after)) {
    if (oldNo !== undefined) return after.find((candidate) => candidate.oldNo === oldNo) ?? null;
    if (newNo === undefined) return null;
    return alignLines(before, after, 'newNo', (item) => (item.oldNo === undefined ? `+${item.text}` : `#${item.oldNo}`)).get(newNo) ?? null;
  }
  const onNewSide = newNo === undefined ? undefined : alignLines(before, after, 'newNo', (item) => item.text).get(newNo);
  if (onNewSide !== undefined || oldNo === undefined) return onNewSide ?? null;
  return alignLines(before, after, 'oldNo', (item) => item.text).get(oldNo) ?? null;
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

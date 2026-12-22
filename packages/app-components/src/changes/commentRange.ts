import { followDiffLines, type DiffLineRange } from '@moonshot-ai/app-core/client';
import type { DiffViewLine } from '@moonshot-ai/app-core/client/types';
import type { ChangesCommentAnchor, ChangesCommentSide } from '@moonshot-ai/app-client/stores';
import { filterHunkLines, type ChangeHunk } from './diffModel';
import type { DiffSide } from './useDiffHighlighter';

export type PickMode = 'unified' | DiffSide;

export interface DiffCommentTarget {
  line: number;
  side: DiffSide;
}

export interface CommentPick {
  side: ChangesCommentSide;
  covered: readonly DiffViewLine[];
}

export interface CommentRangePayload {
  side: ChangesCommentSide;
  oldLines?: DiffLineRange;
  newLines?: DiffLineRange;
}

type LineNumbers = Pick<DiffViewLine, 'oldNo' | 'newNo'>;

export function lineKey(line: LineNumbers): string {
  return line.newNo === undefined ? `old-${line.oldNo}` : `new-${line.newNo}`;
}

export function pickKey(line: LineNumbers, mode: PickMode): string {
  return mode === 'old' ? `old-${line.oldNo}` : lineKey(line);
}

function onSide(line: LineNumbers, mode: PickMode | 'both'): boolean {
  if (mode === 'old') return line.oldNo !== undefined;
  if (mode === 'new') return line.newNo !== undefined;
  return true;
}

export function pickableRuns(hunks: readonly ChangeHunk[], mode: PickMode, hideWhitespace: boolean): DiffViewLine[][] {
  const runs: DiffViewLine[][] = [];
  for (const hunk of hunks) {
    const lines = [...(hunk.lead ?? []), ...filterHunkLines(hunk.lines, hideWhitespace)].filter((line) => onSide(line, mode));
    const last = runs.at(-1);
    if (last && !hunk.gapBefore) last.push(...lines);
    else runs.push(lines);
  }
  return runs;
}

export function pickOf(covered: readonly DiffViewLine[], mode: PickMode): CommentPick {
  const deleted = covered.filter((line) => line.newNo === undefined).length;
  if (deleted === 0) return { side: 'new', covered };
  return { side: mode === 'old' || deleted === covered.length ? 'old' : 'both', covered };
}

export function targetOf(line: LineNumbers, side: ChangesCommentSide): DiffCommentTarget {
  const old = line.newNo === undefined || (side === 'old' && line.oldNo !== undefined);
  return old ? { line: line.oldNo ?? 0, side: 'old' } : { line: line.newNo!, side: 'new' };
}

export function samePick(a: CommentPick, b: CommentPick): boolean {
  const ends = ({ side, covered }: CommentPick): string => `${side} ${lineKey(covered[0]!)} ${lineKey(covered.at(-1)!)}`;
  return ends(a) === ends(b);
}

function unbrokenRuns(lines: readonly DiffViewLine[]): DiffViewLine[][] {
  const runs: DiffViewLine[][] = [[]];
  for (const line of lines) {
    if (line.type === 'hunk') runs.push([]);
    else runs.at(-1)!.push(line);
  }
  return runs;
}

export function followPick(anchor: ChangesCommentAnchor, lines: readonly DiffViewLine[], hideWhitespace: boolean): CommentPick | null {
  const { covered, side } = anchor;
  if (lines === anchor.lines) return { side, covered };
  const followed = followDiffLines(covered, anchor.lines, lines).filter((line) => line !== null);
  if (covered.length === 1) return followed.length === 0 ? null : pickOf(followed, 'unified');
  const keys = new Set(followed.filter((line) => onSide(line, side)).map(lineKey));
  if (keys.size === 0) return null;
  const isKept = (line: DiffViewLine): boolean =>
    keys.has(lineKey(line)) || (line.oldNo !== undefined && keys.has(`old-${line.oldNo}`));
  const run = unbrokenRuns(lines)
    .map((part) => filterHunkLines(part, hideWhitespace).filter((line) => onSide(line, side)))
    .findLast((part) => part.some(isKept));
  if (!run) return null;
  const kept = run.slice(run.findIndex(isKept), run.findLastIndex(isKept) + 1);
  return pickOf(kept, side === 'both' ? 'unified' : side);
}

export function oldLinesOf(covered: readonly DiffViewLine[]): DiffLineRange[] {
  const span = spanOf(covered.map((line) => line.oldNo));
  return span ? [span] : [];
}

function spanOf(numbers: readonly (number | undefined)[]): DiffLineRange | undefined {
  const known = numbers.filter((no) => no !== undefined);
  return known.length === 0 ? undefined : [known[0]!, known.at(-1)!];
}

export function codeOf({ side, covered }: CommentPick): string {
  const sign = { add: '+', del: '-', context: ' ', hunk: '' };
  return covered.map((line) => (side === 'both' ? `${sign[line.type]}${line.text}` : line.text)).join('\n');
}

export function rangePayload({ side, covered }: CommentPick): CommentRangePayload | undefined {
  if (covered.length < 2) return undefined;
  const deleted = side === 'both' ? covered.filter((line) => line.newNo === undefined) : covered;
  return {
    side,
    ...(side === 'new' ? {} : { oldLines: spanOf(deleted.map((line) => line.oldNo)) }),
    ...(side === 'old' ? {} : { newLines: spanOf(covered.map((line) => line.newNo)) }),
  };
}

export function rangeLabel({ side, covered }: CommentPick, t: (key: string, named: Record<string, unknown>) => string): string {
  const first = covered[0]!;
  const last = covered.at(-1)!;
  if (side === 'both') {
    const signed = (line: DiffViewLine): string =>
      line.newNo === undefined ? `−${line.oldNo}` : `${line.type === 'add' ? '+' : ''}${line.newNo}`;
    return t('diff.linesMixed', { from: signed(first), to: signed(last) });
  }
  const numbers = { from: targetOf(first, side).line, to: targetOf(last, side).line };
  return t(side === 'old' ? 'diff.linesOld' : 'diff.lines', numbers);
}

import { diffArrays, diffWordsWithSpace } from 'diff';
import type { DiffLineRange } from '../../core/client';
import type { DiffViewLine } from '../../core/client/types';

export type DiffLayout = 'unified' | 'split';
export type DiffCellKind = 'context' | 'add' | 'del';
export type DiffTextRange = readonly [number, number];

export interface DiffCell {
  kind: DiffCellKind;
  text: string;
  oldNo?: number;
  newNo?: number;
  marks?: readonly DiffTextRange[];
}

export interface UnifiedDiffRow extends DiffCell {
  key: string;
}

export interface SplitDiffRow {
  key: string;
  left: DiffCell | null;
  right: DiffCell | null;
}

export interface HiddenContextGap {
  count: number;
  missing: number;
  range: DiffLineRange;
}

export type HunkStaging = 'staged' | 'part' | 'unstaged';

export interface StagingPatches {
  staged: readonly DiffViewLine[];
  unstaged: readonly DiffViewLine[];
}

export interface ChangeHunk {
  id: string;
  oldStart: number;
  newStart: number;
  header: string;
  lines: DiffViewLine[];
  lead?: DiffViewLine[];
  staging?: HunkStaging;
  gapBefore?: HiddenContextGap;
}

export interface DiffRenderOptions {
  layout: DiffLayout;
  wordHighlight: boolean;
  hideWhitespace: boolean;
}

const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/;
const FUNCTION_LINE = /^[A-Za-z_$]/;
const MAX_SIGNATURE_LENGTH = 80;
export const CONTEXT_RADIUS = 3;

export function parseHunkHeader(text: string): { oldStart: number; newStart: number; header: string } | null {
  const match = HUNK_HEADER.exec(text);
  if (!match) return null;
  return {
    oldStart: Number.parseInt(match[1]!, 10),
    newStart: Number.parseInt(match[3]!, 10),
    header: match[5] ?? '',
  };
}

function forEachPatchLine(
  lines: readonly DiffViewLine[],
  visit: (line: DiffViewLine, newPosition: number) => void,
): void {
  let newPosition = 0;
  for (const line of lines) {
    if (line.type === 'hunk') {
      const start = parseHunkHeader(line.text)?.newStart;
      if (start !== undefined) newPosition = start;
      continue;
    }
    if (line.newNo !== undefined) newPosition = line.newNo;
    visit(line, newPosition);
  }
}

function markHunkStaging(hunks: ChangeHunk[], patches: StagingPatches | undefined): void {
  if (!patches) return;
  const stagedDels = new Set<number>();
  const stagedAdds = new Set<number>();
  forEachPatchLine(patches.staged, (line) => {
    if (line.type === 'del' && line.oldNo !== undefined) stagedDels.add(line.oldNo);
    else if (line.type === 'add' && line.newNo !== undefined) stagedAdds.add(line.newNo);
  });
  const unstagedAdds = new Set<number>();
  const droppedStagedAt: number[] = [];
  forEachPatchLine(patches.unstaged, (line, newPosition) => {
    if (line.type === 'add' && line.newNo !== undefined) unstagedAdds.add(line.newNo);
    else if (line.type === 'del' && line.oldNo !== undefined && stagedAdds.has(line.oldNo)) droppedStagedAt.push(newPosition);
  });

  for (const hunk of hunks) {
    let staged = false;
    let unstaged = false;
    let changed = false;
    let minNew = Number.POSITIVE_INFINITY;
    let maxNew = Number.NEGATIVE_INFINITY;
    for (const line of hunk.lines) {
      if (line.newNo !== undefined) {
        minNew = Math.min(minNew, line.newNo);
        maxNew = Math.max(maxNew, line.newNo);
      }
      if (line.type === 'del') {
        changed = true;
        if (line.oldNo !== undefined && stagedDels.has(line.oldNo)) staged = true;
        else unstaged = true;
      } else if (line.type === 'add') {
        changed = true;
        if (line.newNo !== undefined && unstagedAdds.has(line.newNo)) unstaged = true;
        else staged = true;
      } else if (line.type === 'context' && line.oldNo !== undefined && stagedDels.has(line.oldNo)) {
        staged = true;
        unstaged = true;
      }
    }
    if (!changed) continue;
    if (droppedStagedAt.some((position) => position + 1 >= minNew && position <= maxNew)) {
      staged = true;
      unstaged = true;
    }
    hunk.staging = staged && unstaged ? 'part' : staged ? 'staged' : 'unstaged';
  }
}

interface PatchChunk {
  oldStart: number;
  newStart: number;
  header: string | null;
  lines: DiffViewLine[];
}

type GapItem = { missing: DiffLineRange } | { line: DiffViewLine };

function splitPatch(lines: readonly DiffViewLine[]): PatchChunk[] {
  if (!lines.some((line) => line.type === 'hunk')) return [{ oldStart: 1, newStart: 1, header: null, lines: [...lines] }];
  const chunks: PatchChunk[] = [];
  for (const line of lines) {
    if (line.type === 'hunk') {
      const parsed = parseHunkHeader(line.text);
      chunks.push({ oldStart: parsed?.oldStart ?? 0, newStart: parsed?.newStart ?? 0, header: parsed?.header ?? line.text, lines: [] });
    } else {
      chunks.at(-1)?.lines.push(line);
    }
  }
  return chunks.filter((chunk) => chunk.lines.length > 0);
}

function changedRanges(lines: readonly DiffViewLine[]): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  lines.forEach((line, index) => {
    if (line.type !== 'add' && line.type !== 'del') return;
    const start = Math.max(0, index - CONTEXT_RADIUS);
    const end = Math.min(lines.length - 1, index + CONTEXT_RADIUS);
    const last = ranges.at(-1);
    if (last && start <= last[1] + 1) last[1] = end;
    else ranges.push([start, end]);
  });
  return ranges;
}

function signatureBefore(chunk: PatchChunk, index: number): string {
  if (chunk.header === null) return '';
  for (let i = index - 1; i >= 0; i--) {
    const line = chunk.lines[i]!;
    if (line.type !== 'add' && FUNCTION_LINE.test(line.text)) return line.text.slice(0, MAX_SIGNATURE_LENGTH).trimEnd();
  }
  return chunk.header;
}

export function buildHunks(
  lines: readonly DiffViewLine[],
  staging?: StagingPatches,
  revealed: readonly DiffLineRange[] = [],
): ChangeHunk[] {
  const isRevealed = (line: DiffViewLine): boolean =>
    line.oldNo !== undefined && revealed.some(([from, to]) => line.oldNo! >= from && line.oldNo! <= to);
  const hunks: ChangeHunk[] = [];
  let changes = 0;
  let gap: GapItem[] = [];
  let hidden: HiddenContextGap | undefined;
  let shown: DiffViewLine[] = [];

  const takeHidden = (): Pick<ChangeHunk, 'gapBefore'> => {
    const taken = hidden;
    hidden = undefined;
    return taken ? { gapBefore: taken } : {};
  };
  const flushShown = (): void => {
    if (shown.length === 0) return;
    const { oldNo = 0, newNo = 0 } = shown[0]!;
    hunks.push({ id: `context-${oldNo}`, oldStart: oldNo, newStart: newNo, header: '', lines: shown, ...takeHidden() });
    shown = [];
  };
  const placeGap = (): void => {
    for (const item of gap) {
      if ('line' in item && isRevealed(item.line)) {
        shown.push(item.line);
        continue;
      }
      flushShown();
      const [from, to] = 'line' in item ? [item.line.oldNo ?? 0, item.line.oldNo ?? 0] : item.missing;
      hidden = {
        count: (hidden?.count ?? 0) + to - from + 1,
        missing: (hidden?.missing ?? 0) + ('line' in item ? 0 : to - from + 1),
        range: [hidden?.range[0] ?? from, to],
      };
    }
    gap = [];
  };

  let lastOld = 0;
  for (const chunk of splitPatch(lines)) {
    if (chunk.oldStart > lastOld + 1) gap.push({ missing: [lastOld + 1, chunk.oldStart - 1] });
    let cursor = 0;
    for (const [start, end] of changedRanges(chunk.lines)) {
      for (const line of chunk.lines.slice(cursor, start)) gap.push({ line });
      placeGap();
      const slice = chunk.lines.slice(start, end + 1);
      hunks.push({
        id: `change-${changes++}`,
        oldStart: start === 0 ? chunk.oldStart : slice.find((line) => line.oldNo !== undefined)?.oldNo ?? 0,
        newStart: start === 0 ? chunk.newStart : slice.find((line) => line.newNo !== undefined)?.newNo ?? 0,
        header: signatureBefore(chunk, start),
        lines: slice,
        ...(shown.length > 0 ? { lead: shown } : {}),
        ...takeHidden(),
      });
      shown = [];
      cursor = end + 1;
    }
    for (const line of chunk.lines.slice(cursor)) gap.push({ line });
    lastOld = Math.max(lastOld, chunk.oldStart - 1);
    for (const line of chunk.lines) {
      if (line.oldNo !== undefined && line.oldNo > lastOld) lastOld = line.oldNo;
    }
  }
  if (changes === 0) return [];
  placeGap();
  flushShown();
  markHunkStaging(hunks, staging);
  return hunks;
}

function withoutWhitespace(text: string): string {
  return text.replace(/\s+/g, '');
}

type PairedBlock =
  | { kind: 'context'; line: DiffViewLine }
  | { kind: 'change'; dels: DiffViewLine[]; adds: DiffViewLine[] };

function pairDiffLines(lines: readonly DiffViewLine[]): PairedBlock[] {
  const blocks: PairedBlock[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (line.type === 'hunk') {
      i++;
      continue;
    }
    if (line.type === 'context') {
      blocks.push({ kind: 'context', line });
      i++;
      continue;
    }
    const dels: DiffViewLine[] = [];
    while (i < lines.length && lines[i]!.type === 'del') dels.push(lines[i++]!);
    const adds: DiffViewLine[] = [];
    while (i < lines.length && lines[i]!.type === 'add') adds.push(lines[i++]!);
    blocks.push({ kind: 'change', dels, adds });
  }
  return blocks;
}

export function filterHunkLines(lines: readonly DiffViewLine[], hideWhitespace: boolean): DiffViewLine[] {
  if (!hideWhitespace) return lines.filter((line) => line.type !== 'hunk');
  const out: DiffViewLine[] = [];
  for (const block of pairDiffLines(lines)) {
    if (block.kind === 'context') {
      out.push(block.line);
      continue;
    }
    const { dels, adds } = block;
    let oldIndex = 0;
    let newIndex = 0;
    for (const part of diffArrays(dels.map((line) => withoutWhitespace(line.text)), adds.map((line) => withoutWhitespace(line.text)))) {
      for (let k = 0; k < part.value.length; k++) {
        if (part.removed) out.push(dels[oldIndex++]!);
        else if (part.added) out.push(adds[newIndex++]!);
        else out.push({ type: 'context', text: adds[newIndex]!.text, oldNo: dels[oldIndex++]!.oldNo, newNo: adds[newIndex++]!.newNo });
      }
    }
  }
  return out;
}

function appendRange(ranges: [number, number][], start: number, end: number): void {
  const last = ranges[ranges.length - 1];
  if (last && last[1] === start) last[1] = end;
  else ranges.push([start, end]);
}

export function computeLineWordMarks(
  oldText: string,
  newText: string,
): { oldMarks?: readonly DiffTextRange[]; newMarks?: readonly DiffTextRange[] } | null {
  if (oldText === newText) return null;
  const oldMarks: [number, number][] = [];
  const newMarks: [number, number][] = [];
  let oldOffset = 0;
  let newOffset = 0;
  for (const part of diffWordsWithSpace(oldText, newText)) {
    const length = part.value.length;
    const hasText = part.value.trim().length > 0;
    if (part.added) {
      if (hasText) {
        appendRange(newMarks, newOffset, newOffset + length);
      }
    } else if (part.removed) {
      if (hasText) {
        appendRange(oldMarks, oldOffset, oldOffset + length);
      }
      oldOffset += length;
    } else {
      oldOffset += length;
      newOffset += length;
    }
  }
  return {
    oldMarks: oldMarks.length > 0 ? oldMarks : undefined,
    newMarks: newMarks.length > 0 ? newMarks : undefined,
  };
}

function shownLines(hunk: ChangeHunk, hideWhitespace: boolean): DiffViewLine[] {
  return [...(hunk.lead ?? []), ...filterHunkLines(hunk.lines, hideWhitespace)];
}

export function forEachUnifiedChangePair<T extends DiffCell>(
  rows: readonly T[],
  visit: (del: T, add: T) => void,
): void {
  let i = 0;
  while (i < rows.length) {
    if (rows[i]!.kind !== 'del') {
      i++;
      continue;
    }
    const dels: T[] = [];
    while (i < rows.length && rows[i]!.kind === 'del') dels.push(rows[i++]!);
    const adds: T[] = [];
    while (i < rows.length && rows[i]!.kind === 'add') adds.push(rows[i++]!);
    const count = Math.min(dels.length, adds.length);
    for (let k = 0; k < count; k++) {
      visit(dels[k]!, adds[k]!);
    }
  }
}

export function buildUnifiedRows(hunk: ChangeHunk, opts: Pick<DiffRenderOptions, 'wordHighlight' | 'hideWhitespace'>): UnifiedDiffRow[] {
  const lines = shownLines(hunk, opts.hideWhitespace);
  const rows: UnifiedDiffRow[] = lines.map((line, index) => ({
    key: `${hunk.id}-${index}`,
    kind: line.type === 'hunk' ? 'context' : line.type,
    text: line.text,
    oldNo: line.oldNo,
    newNo: line.newNo,
  }));
  if (!opts.wordHighlight) return rows;

  forEachUnifiedChangePair(rows, (del, add) => {
    const marks = computeLineWordMarks(del.text, add.text);
    if (marks?.oldMarks) del.marks = marks.oldMarks;
    if (marks?.newMarks) add.marks = marks.newMarks;
  });
  return rows;
}

export function buildSplitRows(hunk: ChangeHunk, opts: Pick<DiffRenderOptions, 'wordHighlight' | 'hideWhitespace'>): SplitDiffRow[] {
  const blocks = pairDiffLines(shownLines(hunk, opts.hideWhitespace));
  const out: SplitDiffRow[] = [];
  let index = 0;
  for (const block of blocks) {
    if (block.kind === 'context') {
      const line = block.line;
      const cell: DiffCell = { kind: 'context', text: line.text, oldNo: line.oldNo, newNo: line.newNo };
      out.push({ key: `${hunk.id}-${index++}`, left: cell, right: cell });
      continue;
    }
    const { dels, adds } = block;
    const count = Math.max(dels.length, adds.length);
    for (let k = 0; k < count; k++) {
      const del = dels[k];
      const add = adds[k];
      const marks = opts.wordHighlight && del && add ? computeLineWordMarks(del.text, add.text) : null;
      out.push({
        key: `${hunk.id}-${index++}`,
        left: del
          ? { kind: 'del', text: del.text, oldNo: del.oldNo, ...(marks?.oldMarks ? { marks: marks.oldMarks } : {}) }
          : null,
        right: add
          ? { kind: 'add', text: add.text, newNo: add.newNo, ...(marks?.newMarks ? { marks: marks.newMarks } : {}) }
          : null,
      });
    }
  }
  return out;
}

export function hunkStats(lines: readonly DiffViewLine[]): { additions: number; deletions: number } {
  let additions = 0;
  let deletions = 0;
  for (const line of lines) {
    if (line.type === 'add') additions++;
    else if (line.type === 'del') deletions++;
  }
  return { additions, deletions };
}

export function fileStatsFromDiff(lines: readonly DiffViewLine[]): { additions: number; deletions: number } {
  return hunkStats(lines);
}

/** Fast row count for raw diff lines in a given layout without running word-level diffing. */
export function countDiffLinesForLayout(lines: readonly DiffViewLine[], layout: DiffLayout): number {
  if (layout === 'unified') {
    let count = 0;
    for (const line of lines) if (line.type !== 'hunk') count++;
    return count;
  }
  let count = 0;
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (line.type === 'hunk') {
      i++;
      continue;
    }
    if (line.type === 'context') {
      count++;
      i++;
      continue;
    }
    let dels = 0;
    while (i < lines.length && lines[i]!.type === 'del') {
      dels++;
      i++;
    }
    let adds = 0;
    while (i < lines.length && lines[i]!.type === 'add') {
      adds++;
      i++;
    }
    count += Math.max(dels, adds);
  }
  return count;
}

/** Fast row count for a hunk without running word-level diffing. */
export function countHunkRows(hunk: ChangeHunk, layout: DiffLayout, hideWhitespace: boolean): number {
  return countDiffLinesForLayout(shownLines(hunk, hideWhitespace), layout);
}

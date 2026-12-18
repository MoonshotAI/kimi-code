import { diffWordsWithSpace } from 'diff';
import type { DiffViewLine } from '@moonshot-ai/app-core/client/types';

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
  lines: DiffViewLine[];
  expanded?: boolean;
}

export interface ChangeHunk {
  id: string;
  oldStart: number;
  newStart: number;
  header: string;
  lines: DiffViewLine[];
  staged?: boolean;
  gapBefore?: HiddenContextGap;
}

export interface DiffRenderOptions {
  layout: DiffLayout;
  wordHighlight: boolean;
  hideWhitespace: boolean;
}

const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/;
const CONTEXT_RADIUS = 3;

export function parseHunkHeader(text: string): { oldStart: number; newStart: number; header: string } | null {
  const match = HUNK_HEADER.exec(text);
  if (!match) return null;
  return {
    oldStart: Number.parseInt(match[1]!, 10),
    newStart: Number.parseInt(match[3]!, 10),
    header: match[5] ?? '',
  };
}

function changedSignature(lines: readonly DiffViewLine[]): string {
  return lines
    .filter((line) => line.type === 'add' || line.type === 'del')
    .map((line) => `${line.type === 'add' ? '+' : '-'}${line.text}`)
    .join('\n');
}

function oldLineSpan(lines: readonly DiffViewLine[], fallbackStart: number): [number, number] {
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (const line of lines) {
    if (line.oldNo === undefined) continue;
    if (line.oldNo < min) min = line.oldNo;
    if (line.oldNo > max) max = line.oldNo;
  }
  if (!Number.isFinite(min)) return [fallbackStart, fallbackStart];
  return [min, max];
}

function markStagedHunks(hunks: ChangeHunk[], stagedLines: readonly DiffViewLine[] | undefined): void {
  if (!stagedLines || stagedLines.length === 0) return;
  const stagedHunks: Array<{ sig: string; min: number; max: number }> = [];
  let stagedOldStart = 0;
  let current: DiffViewLine[] = [];
  const flushStaged = (): void => {
    const sig = changedSignature(current);
    if (sig.length > 0) {
      const [min, max] = oldLineSpan(current, stagedOldStart);
      stagedHunks.push({ sig, min, max });
    }
    current = [];
  };
  for (const line of stagedLines) {
    if (line.type === 'hunk') {
      flushStaged();
      stagedOldStart = parseHunkHeader(line.text)?.oldStart ?? 0;
      continue;
    }
    current.push(line);
  }
  flushStaged();

  for (const hunk of hunks) {
    const sig = changedSignature(hunk.lines);
    if (sig.length === 0) continue;
    const [min, max] = oldLineSpan(hunk.lines, hunk.oldStart);
    const matched = stagedHunks.some((s) => s.sig === sig && s.min <= max && min <= s.max);
    if (matched) hunk.staged = true;
  }
}

function foldWholeFileLines(lines: readonly DiffViewLine[]): ChangeHunk[] {
  const changedIdx: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    const type = lines[i]!.type;
    if (type === 'add' || type === 'del') changedIdx.push(i);
  }
  if (changedIdx.length === 0) return [];

  const ranges: Array<[number, number]> = [];
  for (const idx of changedIdx) {
    const start = Math.max(0, idx - CONTEXT_RADIUS);
    const end = Math.min(lines.length - 1, idx + CONTEXT_RADIUS);
    const last = ranges[ranges.length - 1];
    if (last && start <= last[1] + 1) last[1] = end;
    else ranges.push([start, end]);
  }

  const hunks: ChangeHunk[] = [];
  let cursor = 0;
  ranges.forEach(([start, end], index) => {
    const slice = lines.slice(start, end + 1);
    const firstOld = slice.find((l) => l.oldNo !== undefined)?.oldNo ?? 0;
    const firstNew = slice.find((l) => l.newNo !== undefined)?.newNo ?? 0;
    const gapLines = lines.slice(cursor, start);
    hunks.push({
      id: `turn-${index}`,
      oldStart: firstOld,
      newStart: firstNew,
      header: '',
      lines: [...slice],
      ...(gapLines.length > 0 ? { gapBefore: { count: gapLines.length, lines: [...gapLines] } } : {}),
    });
    cursor = end + 1;
  });
  return hunks;
}

export function buildHunks(lines: readonly DiffViewLine[], stagedLines?: readonly DiffViewLine[]): ChangeHunk[] {
  const hasMarkers = lines.some((line) => line.type === 'hunk');
  if (!hasMarkers) {
    const folded = foldWholeFileLines(lines);
    markStagedHunks(folded, stagedLines);
    return folded;
  }

  const hunks: ChangeHunk[] = [];
  let oldStart = 0;
  let newStart = 0;
  let header = '';
  let current: DiffViewLine[] = [];
  const flush = (): void => {
    if (current.length === 0) return;
    hunks.push({
      id: `h-${hunks.length}-${oldStart}-${newStart}`,
      oldStart,
      newStart,
      header,
      lines: current,
    });
    current = [];
  };
  for (const line of lines) {
    if (line.type === 'hunk') {
      flush();
      const parsed = parseHunkHeader(line.text);
      oldStart = parsed?.oldStart ?? 0;
      newStart = parsed?.newStart ?? 0;
      header = parsed?.header ?? line.text;
      continue;
    }
    current.push(line);
  }
  flush();
  markStagedHunks(hunks, stagedLines);
  return hunks;
}

export function isWhitespaceOnlyChange(oldText: string, newText: string): boolean {
  return oldText.replace(/\s+/g, '') === newText.replace(/\s+/g, '') && oldText !== newText;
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
    const pairCount = Math.min(dels.length, adds.length);
    for (let k = 0; k < pairCount; k++) {
      if (!isWhitespaceOnlyChange(dels[k]!.text, adds[k]!.text)) {
        out.push(dels[k]!, adds[k]!);
      }
    }
    for (let k = pairCount; k < dels.length; k++) out.push(dels[k]!);
    for (let k = pairCount; k < adds.length; k++) out.push(adds[k]!);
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

function withGap(hunk: ChangeHunk, hideWhitespace: boolean): DiffViewLine[] {
  const gap = hunk.gapBefore?.expanded ? filterHunkLines(hunk.gapBefore.lines, hideWhitespace) : [];
  return [...gap, ...filterHunkLines(hunk.lines, hideWhitespace)];
}

export function buildUnifiedRows(hunk: ChangeHunk, opts: Pick<DiffRenderOptions, 'wordHighlight' | 'hideWhitespace'>): UnifiedDiffRow[] {
  const lines = withGap(hunk, opts.hideWhitespace);
  const rows: UnifiedDiffRow[] = lines.map((line, index) => ({
    key: `${hunk.id}-${index}`,
    kind: line.type === 'hunk' ? 'context' : line.type,
    text: line.text,
    oldNo: line.oldNo,
    newNo: line.newNo,
  }));
  if (!opts.wordHighlight) return rows;

  let i = 0;
  while (i < rows.length) {
    if (rows[i]!.kind !== 'del') {
      i++;
      continue;
    }
    const dels: UnifiedDiffRow[] = [];
    while (i < rows.length && rows[i]!.kind === 'del') dels.push(rows[i++]!);
    const adds: UnifiedDiffRow[] = [];
    while (i < rows.length && rows[i]!.kind === 'add') adds.push(rows[i++]!);
    const count = Math.min(dels.length, adds.length);
    for (let k = 0; k < count; k++) {
      const marks = computeLineWordMarks(dels[k]!.text, adds[k]!.text);
      if (marks?.oldMarks) dels[k]!.marks = marks.oldMarks;
      if (marks?.newMarks) adds[k]!.marks = marks.newMarks;
    }
  }
  return rows;
}

export function buildSplitRows(hunk: ChangeHunk, opts: Pick<DiffRenderOptions, 'wordHighlight' | 'hideWhitespace'>): SplitDiffRow[] {
  const blocks = pairDiffLines(withGap(hunk, opts.hideWhitespace));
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

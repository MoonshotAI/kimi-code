import chalk from 'chalk';

import { t } from '#/tui/i18n';
import { currentTheme } from '#/tui/theme';

import { buildDeletionTable } from './diff-alignment';

export type DiffLineKind = 'context' | 'add' | 'delete';

interface DiffStyles {
  add: (s: string) => string;
  del: (s: string) => string;
  addBold: (s: string) => string;
  delBold: (s: string) => string;
  gutter: (s: string) => string;
  meta: (s: string) => string;
}

function makeDiffStyles(): DiffStyles {
  const palette = currentTheme.palette;
  return {
    add: (s) => chalk.hex(palette.diffAdded)(s),
    del: (s) => chalk.hex(palette.diffRemoved)(s),
    addBold: (s) => chalk.bold.hex(palette.diffAddedStrong)(s),
    delBold: (s) => chalk.bold.hex(palette.diffRemovedStrong)(s),
    gutter: (s) => chalk.hex(palette.diffGutter)(s),
    meta: (s) => chalk.hex(palette.diffMeta)(s),
  };
}

export interface DiffLine {
  kind: DiffLineKind;
  lineNum: number;
  code: string;
}

function planDeletions(oldLines: readonly string[], newLines: readonly string[]) {
  if (oldLines.length === 0 || newLines.length === 0) return () => false;
  const ids = new Map<string, number>();
  for (let i = 0; i < oldLines.length; i++) ids.set(oldLines[i]!, i);
  const newIds = newLines.map((line) => ids.get(line));
  if (newIds.every((id) => id === undefined)) return () => false;
  const oldIds = oldLines.map((line) => ids.get(line)!);
  return buildDeletionTable(oldLines.length, newLines.length, (i, j) => oldIds[i] === newIds[j]);
}

export function computeDiffLines(
  oldText: string,
  newText: string,
  oldStart: number = 1,
  newStart: number = 1,
  isIncomplete: boolean = false,
): DiffLine[] {
  const oldLines = oldText ? oldText.split('\n') : [];
  const newLines = newText ? newText.split('\n') : [];
  const m = oldLines.length;
  const n = newLines.length;

  const shouldDelete = planDeletions(oldLines, newLines);

  const reversed: DiffLine[] = [];
  let i = m;
  let j = n;
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && oldLines[i - 1] === newLines[j - 1]) {
      reversed.push({ kind: 'context', lineNum: newStart + j - 1, code: newLines[j - 1]! });
      i--;
      j--;
    } else if (j > 0 && (i === 0 || !shouldDelete(i, j))) {
      reversed.push({ kind: 'add', lineNum: newStart + j - 1, code: newLines[j - 1]! });
      j--;
    } else {
      reversed.push({ kind: 'delete', lineNum: oldStart + i - 1, code: oldLines[i - 1]! });
      i--;
    }
  }

  const result: DiffLine[] = [];
  for (let k = reversed.length - 1; k >= 0; k--) {
    result.push(reversed[k]!);
  }

  if (isIncomplete && result.length > 0) {
    let lastNonDelete = result.length - 1;
    while (lastNonDelete >= 0 && result[lastNonDelete]!.kind === 'delete') {
      lastNonDelete--;
    }
    if (lastNonDelete >= 0) {
      result.length = lastNonDelete + 1;
    } else {
      result.length = 0;
    }
  }

  return result;
}

export interface ClusteredDiffOptions {
  readonly contextLines?: number;
  readonly maxLines?: number;
  readonly isIncomplete?: boolean;
  readonly expandKeyHint?: string;
  readonly oldStart?: number;
  readonly newStart?: number;
}

interface Cluster {
  readonly start: number;
  readonly end: number;
}

function buildClusters(
  diffLines: DiffLine[],
  contextLines: number,
): { clusters: Cluster[]; changedCount: number; addedCount: number; removedCount: number } {
  const changeIndices: number[] = [];
  let added = 0;
  let removed = 0;
  for (const [i, line] of diffLines.entries()) {
    if (line.kind === 'add') {
      added++;
      changeIndices.push(i);
    } else if (line.kind === 'delete') {
      removed++;
      changeIndices.push(i);
    }
  }

  const clusters: Cluster[] = [];
  if (changeIndices.length === 0) {
    return { clusters, changedCount: 0, addedCount: added, removedCount: removed };
  }

  const mergeGap = 2 * contextLines;
  let groupStart = changeIndices[0]!;
  let groupEnd = changeIndices[0]!;
  for (let i = 1; i < changeIndices.length; i++) {
    const idx = changeIndices[i]!;
    if (idx - groupEnd <= mergeGap) {
      groupEnd = idx;
    } else {
      clusters.push({
        start: Math.max(0, groupStart - contextLines),
        end: Math.min(diffLines.length - 1, groupEnd + contextLines),
      });
      groupStart = idx;
      groupEnd = idx;
    }
  }
  clusters.push({
    start: Math.max(0, groupStart - contextLines),
    end: Math.min(diffLines.length - 1, groupEnd + contextLines),
  });

  return {
    clusters,
    changedCount: changeIndices.length,
    addedCount: added,
    removedCount: removed,
  };
}

function formatDiffRow(line: DiffLine, s: DiffStyles): string {
  const gutter = s.gutter(String(line.lineNum).padStart(4) + ' ');
  if (line.kind === 'add') return gutter + s.add('+ ' + line.code);
  if (line.kind === 'delete') return gutter + s.del('- ' + line.code);
  return gutter + '  ' + line.code;
}

export interface ClusteredDiff {
  readonly lines: string[];
  readonly hiddenHint: string | undefined;
}

export function renderDiffLinesClustered(
  oldText: string,
  newText: string,
  path: string,
  opts: ClusteredDiffOptions = {},
): string[] {
  const { lines, hiddenHint } = renderClusteredDiff(oldText, newText, path, opts);
  return hiddenHint === undefined ? lines : [...lines, hiddenHint];
}

export function renderClusteredDiff(
  oldText: string,
  newText: string,
  path: string,
  opts: ClusteredDiffOptions = {},
): ClusteredDiff {
  const s = makeDiffStyles();
  const contextLines = opts.contextLines ?? 3;
  const maxLines = opts.maxLines;
  const diffLines = computeDiffLines(
    oldText,
    newText,
    opts.oldStart ?? 1,
    opts.newStart ?? 1,
    opts.isIncomplete ?? false,
  );
  const { clusters, changedCount, addedCount, removedCount } = buildClusters(
    diffLines,
    contextLines,
  );

  const output: string[] = [];
  let header = '';
  if (addedCount > 0) header += s.addBold(`+${String(addedCount)} `);
  if (removedCount > 0) header += s.delBold(`-${String(removedCount)} `);
  header += path;
  output.push(header);

  if (clusters.length === 0) return { lines: output, hiddenHint: undefined };

  const cap = maxLines !== undefined && maxLines >= 0 ? maxLines : Number.POSITIVE_INFINITY;
  let body = 0;
  let prevEnd = -1;
  let truncated = false;
  let shownChanges = 0;

  outer: for (const cluster of clusters) {
    if (body >= cap) {
      truncated = true;
      break;
    }
    if (prevEnd >= 0) {
      const gap = cluster.start - prevEnd - 1;
      if (gap > 0) {
        if (body + 1 > cap) {
          truncated = true;
          break;
        }
        output.push(
          s.meta(
            t({
              en: `     … ${String(gap)} unchanged line${gap > 1 ? 's' : ''} …`,
              zh: `     … ${String(gap)} 行未改动 …`,
            }),
          ),
        );
        body++;
      }
    }
    for (let i = cluster.start; i <= cluster.end; i++) {
      if (body >= cap) {
        truncated = true;
        break outer;
      }
      const line = diffLines[i]!;
      output.push(formatDiffRow(line, s));
      body++;
      if (line.kind !== 'context') shownChanges++;
      prevEnd = i;
    }
  }

  const hidden = truncated ? changedCount - shownChanges : 0;
  if (hidden <= 0) return { lines: output, hiddenHint: undefined };
  const hint = opts.expandKeyHint ?? t({ en: 'ctrl+o', zh: 'ctrl+o 展开' });
  return {
    lines: output,
    hiddenHint: s.meta(
      t({
        en: `     … ${String(hidden)} more change${hidden > 1 ? 's' : ''} hidden (${hint} to expand)`,
        zh: `     … 还有 ${String(hidden)} 行改动（${hint}）`,
      }),
    ),
  };
}

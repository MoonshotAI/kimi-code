
import type { DiffViewLine } from './types';

const MAX_DIFF_CELLS = 1_000_000;

const MAX_DIFF_ROWS = 5000;
export const MAX_TURN_DIFF_CHARS = 1024 * 1024;
const MAX_WHOLE_FILE_DIFF_MS = 200;

export type WholeFileDiffUnavailable =
  | { reason: 'line_limit'; oldLines: number; newLines: number; maxLines: number }
  | { reason: 'timeout'; oldLines: number; newLines: number; timeoutMs: number };

export function splitLines(s: string): string[] {
  if (s === '') return [];
  return s.endsWith('\n') ? s.slice(0, -1).split('\n') : s.split('\n');
}

const EMPTY_INT32 = new Int32Array(0);
const MAX_SMALL_SIDE_DP = 32;
const MAX_SMALL_SIDE_DP_CELLS = 1_048_576;
const MAX_ASYMMETRIC_DP_CELLS = 4_194_304;
const MAX_UINT8_LCS = 255;
const MAX_UINT16_LCS = 65_535;
const DP_TIMEOUT_CELL_STRIDE = 65_536;

interface MiddleSnake {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

interface FilteredCore {
  oldIds: Int32Array;
  oldIdx: Int32Array;
  oldLen: number;
  newIds: Int32Array;
  newIdx: Int32Array;
  newLen: number;
}

function shouldUseTypedDp(n: number, m: number): boolean {
  const minSide = n < m ? n : m;
  const cells = (n + 1) * (m + 1);
  if (minSide <= MAX_SMALL_SIDE_DP && cells <= MAX_SMALL_SIDE_DP_CELLS) return true;
  if (minSide > MAX_UINT16_LCS || cells > MAX_ASYMMETRIC_DP_CELLS) return false;
  const diffLen = n > m ? n - m : m - n;
  return n * m * 4 <= diffLen * diffLen;
}

function collectDpMatches(
  a: Int32Array,
  aStart: number,
  aEnd: number,
  b: Int32Array,
  bStart: number,
  bEnd: number,
  deadline: number,
  matchA: number[],
  matchB: number[],
): boolean {
  if (deadline !== Infinity && performance.now() > deadline) {
    return false;
  }
  const n = aEnd - aStart;
  const m = bEnd - bStart;
  const cols = m + 1;
  const minSide = n < m ? n : m;
  const totalCells = (n + 1) * cols;
  const dp = minSide <= MAX_UINT8_LCS ? new Uint8Array(totalCells) : new Uint16Array(totalCells);
  const checkStride = Math.max(1, (DP_TIMEOUT_CELL_STRIDE / cols) | 0);
  let nextCheck = checkStride;

  for (let i = 1; i <= n; i++) {
    if (deadline !== Infinity && --nextCheck === 0) {
      if (performance.now() > deadline) return false;
      nextCheck = checkStride;
    }
    const ai = a[aStart + i - 1]!;
    const rowOff = i * cols;
    const prevOff = rowOff - cols;
    for (let j = 1; j <= m; j++) {
      if (ai === b[bStart + j - 1]) {
        dp[rowOff + j] = dp[prevOff + j - 1]! + 1;
      } else {
        const up = dp[prevOff + j]!;
        const left = dp[rowOff + j - 1]!;
        dp[rowOff + j] = up >= left ? up : left;
      }
    }
  }

  const revA: number[] = [];
  const revB: number[] = [];
  let i = n;
  let j = m;
  while (i > 0 && j > 0) {
    if (a[aStart + i - 1] === b[bStart + j - 1]) {
      revA.push(aStart + i - 1);
      revB.push(bStart + j - 1);
      i--;
      j--;
    } else if (dp[i * cols + j - 1]! >= dp[(i - 1) * cols + j]!) {
      j--;
    } else {
      i--;
    }
  }

  for (let p = revA.length - 1; p >= 0; p--) {
    matchA.push(revA[p]!);
    matchB.push(revB[p]!);
  }
  return true;
}

function indexPresence(lines: readonly string[], start: number, end: number): Map<string, number> {
  const ids = new Map<string, number>();
  for (let i = start; i < end; i++) {
    const line = lines[i]!;
    if (!ids.has(line)) ids.set(line, -1);
  }
  return ids;
}

function collectPresentAndAssignIds(
  lines: readonly string[],
  start: number,
  end: number,
  ids: Map<string, number>,
): { seq: Int32Array; idx: Int32Array; len: number } {
  let seq: Int32Array | null = null;
  let idx: Int32Array | null = null;
  let len = 0;
  let nextId = 0;
  for (let i = start; i < end; i++) {
    const line = lines[i]!;
    let id = ids.get(line);
    if (id === undefined) continue;
    if (id === -1) {
      id = nextId++;
      ids.set(line, id);
    }
    if (seq === null) {
      seq = new Int32Array(end - i);
      idx = new Int32Array(end - i);
    }
    seq[len] = id;
    idx![len] = i;
    len++;
  }
  if (seq === null) {
    return { seq: EMPTY_INT32, idx: EMPTY_INT32, len: 0 };
  }
  return { seq, idx: idx!, len };
}

function collectAssignedIds(
  lines: readonly string[],
  start: number,
  end: number,
  ids: Map<string, number>,
): { seq: Int32Array; idx: Int32Array; len: number } {
  const seq = new Int32Array(end - start);
  const idx = new Int32Array(end - start);
  let len = 0;
  for (let i = start; i < end; i++) {
    const id = ids.get(lines[i]!)!;
    if (id >= 0) {
      seq[len] = id;
      idx[len] = i;
      len++;
    }
  }
  return { seq, idx, len };
}

function filterAndIntern(
  oldLines: readonly string[],
  oldStart: number,
  oldEnd: number,
  newLines: readonly string[],
  newStart: number,
  newEnd: number,
): FilteredCore | null {
  let filteredOld: { seq: Int32Array; idx: Int32Array; len: number };
  let filteredNew: { seq: Int32Array; idx: Int32Array; len: number };
  if (oldEnd - oldStart <= newEnd - newStart) {
    const ids = indexPresence(oldLines, oldStart, oldEnd);
    filteredNew = collectPresentAndAssignIds(newLines, newStart, newEnd, ids);
    if (filteredNew.len === 0) return null;
    filteredOld = collectAssignedIds(oldLines, oldStart, oldEnd, ids);
  } else {
    const ids = indexPresence(newLines, newStart, newEnd);
    filteredOld = collectPresentAndAssignIds(oldLines, oldStart, oldEnd, ids);
    if (filteredOld.len === 0) return null;
    filteredNew = collectAssignedIds(newLines, newStart, newEnd, ids);
  }
  return {
    oldIds: filteredOld.seq,
    oldIdx: filteredOld.idx,
    oldLen: filteredOld.len,
    newIds: filteredNew.seq,
    newIdx: filteredNew.idx,
    newLen: filteredNew.len,
  };
}

function findIndexInRange<T>(items: ArrayLike<T>, start: number, end: number, target: T): number {
  for (let i = start; i < end; i++) {
    if (items[i] === target) return i;
  }
  return -1;
}

function pickMyersAdvance(
  v: Int32Array,
  offset: number,
  diag: number,
  d: number,
  n: number,
  m: number,
): number {
  const prevDel = diag > -d && diag - 1 >= -m ? v[offset + diag - 1]! : -1;
  const prevAdd = diag < d && diag + 1 <= n ? v[offset + diag + 1]! : -1;
  const canDel = prevDel >= 0 && prevDel < n;
  const canAdd = prevAdd >= 0 && prevAdd - diag <= m;
  if (canDel && canAdd) return prevDel < prevAdd ? prevAdd : prevDel + 1;
  if (canAdd) return prevAdd;
  if (canDel) return prevDel + 1;
  return -1;
}

function findMiddleSnake(
  a: Int32Array,
  aStart: number,
  aEnd: number,
  b: Int32Array,
  bStart: number,
  bEnd: number,
  vf: Int32Array,
  vb: Int32Array,
  offset: number,
  deadline: number,
  out: MiddleSnake,
): boolean {
  const n = aEnd - aStart;
  const m = bEnd - bStart;
  const delta = n - m;
  const odd = (delta & 1) !== 0;
  const maxD = (n + m + 1) >> 1;

  vf[offset] = 0;
  vb[offset] = 0;

  for (let d = 1; d <= maxD; d++) {
    if (deadline !== Infinity && (d & 63) === 0 && performance.now() > deadline) {
      return false;
    }

    const kMin = d <= m ? -d : -m + ((d - m) & 1);
    const kMax = d <= n ? d : n - ((d - n) & 1);

    for (let k = kMin; k <= kMax; k += 2) {
      let x = pickMyersAdvance(vf, offset, k, d, n, m);
      if (x < 0) {
        vf[offset + k] = -1;
        continue;
      }
      const x0 = x;
      let y = x - k;
      const y0 = y;
      while (x < n && y < m && a[aStart + x] === b[bStart + y]) {
        x++;
        y++;
      }
      vf[offset + k] = x;

      if (odd) {
        const c = delta - k;
        if (c >= -(d - 1) && c <= d - 1) {
          const u = vb[offset + c]!;
          if (u >= 0 && x + u >= n) {
            out.x0 = x0;
            out.y0 = y0;
            out.x1 = x;
            out.y1 = y;
            return true;
          }
        }
      }
    }

    for (let c = kMin; c <= kMax; c += 2) {
      let u = pickMyersAdvance(vb, offset, c, d, n, m);
      if (u < 0) {
        vb[offset + c] = -1;
        continue;
      }
      const u0 = u;
      let v = u - c;
      const v0 = v;
      while (u < n && v < m && a[aEnd - 1 - u] === b[bEnd - 1 - v]) {
        u++;
        v++;
      }
      vb[offset + c] = u;

      if (!odd) {
        const k = delta - c;
        if (k >= -d && k <= d) {
          const x = vf[offset + k]!;
          if (x >= 0 && x + u >= n) {
            out.x0 = n - u;
            out.y0 = m - v;
            out.x1 = n - u0;
            out.y1 = m - v0;
            return true;
          }
        }
      }
    }
  }

  return false;
}

function collectMyersMatches(
  a: Int32Array,
  aStart: number,
  aEnd: number,
  b: Int32Array,
  bStart: number,
  bEnd: number,
  vf: Int32Array,
  vb: Int32Array,
  offset: number,
  deadline: number,
  snake: MiddleSnake,
  matchA: number[],
  matchB: number[],
): boolean {
  if (deadline !== Infinity && performance.now() > deadline) {
    return false;
  }
  let a0 = aStart;
  let a1 = aEnd;
  let b0 = bStart;
  let b1 = bEnd;

  while (a0 < a1 && b0 < b1 && a[a0] === b[b0]) {
    matchA.push(a0);
    matchB.push(b0);
    a0++;
    b0++;
  }

  let suffix = 0;
  while (a0 < a1 - suffix && b0 < b1 - suffix && a[a1 - 1 - suffix] === b[b1 - 1 - suffix]) {
    suffix++;
  }
  a1 -= suffix;
  b1 -= suffix;

  const n = a1 - a0;
  const m = b1 - b0;

  if (n > 0 && m > 0) {
    if (n === 1) {
      const matchJ = findIndexInRange(b, b0 + 1, b1 - 1, a[a0]!);
      if (matchJ !== -1) {
        matchA.push(a0);
        matchB.push(matchJ);
      }
    } else if (m === 1) {
      const matchI = findIndexInRange(a, a0 + 1, a1 - 1, b[b0]!);
      if (matchI !== -1) {
        matchA.push(matchI);
        matchB.push(b0);
      }
    } else if (shouldUseTypedDp(n, m)) {
      if (!collectDpMatches(a, a0, a1, b, b0, b1, deadline, matchA, matchB)) {
        return false;
      }
    } else {
      if (!findMiddleSnake(a, a0, a1, b, b0, b1, vf, vb, offset, deadline, snake)) {
        return false;
      }
      const x0 = snake.x0;
      const y0 = snake.y0;
      const x1 = snake.x1;
      const y1 = snake.y1;

      if (!collectMyersMatches(a, a0, a0 + x0, b, b0, b0 + y0, vf, vb, offset, deadline, snake, matchA, matchB)) {
        return false;
      }
      for (let t = 0; t < x1 - x0; t++) {
        matchA.push(a0 + x0 + t);
        matchB.push(b0 + y0 + t);
      }
      if (!collectMyersMatches(a, a0 + x1, a1, b, b0 + y1, b1, vf, vb, offset, deadline, snake, matchA, matchB)) {
        return false;
      }
    }
  }

  for (let t = 0; t < suffix; t++) {
    matchA.push(a1 + t);
    matchB.push(b1 + t);
  }
  return true;
}

function computeDiffRows(
  oldLines: readonly string[],
  newLines: readonly string[],
  matchOldEnd: number,
  matchNewEnd: number,
  matchLastPair: boolean,
  timeoutMs: number | undefined,
): DiffViewLine[] | null {
  const n = oldLines.length;
  const m = newLines.length;
  if (n === 0 && m === 0) return [];

  let prefix = 0;
  const minMatchLen = matchOldEnd < matchNewEnd ? matchOldEnd : matchNewEnd;
  while (prefix < minMatchLen && oldLines[prefix] === newLines[prefix]) {
    prefix++;
  }

  let suffix = 0;
  const maxSuffix = minMatchLen - prefix;
  while (
    suffix < maxSuffix &&
    oldLines[matchOldEnd - 1 - suffix] === newLines[matchNewEnd - 1 - suffix]
  ) {
    suffix++;
  }

  const oldCoreStart = prefix;
  const oldCoreEnd = matchOldEnd - suffix;
  const newCoreStart = prefix;
  const newCoreEnd = matchNewEnd - suffix;
  const oldCoreLen = oldCoreEnd - oldCoreStart;
  const newCoreLen = newCoreEnd - newCoreStart;

  const rows: DiffViewLine[] = [];
  for (let i = 0; i < prefix; i++) {
    rows.push({ type: 'context', text: oldLines[i]!, oldNo: i + 1, newNo: i + 1 });
  }

  let oi = oldCoreStart;
  let ni = newCoreStart;

  const emitMatch = (mo: number, mn: number): void => {
    while (oi < mo) {
      rows.push({ type: 'del', text: oldLines[oi]!, oldNo: oi + 1 });
      oi++;
    }
    while (ni < mn) {
      rows.push({ type: 'add', text: newLines[ni]!, newNo: ni + 1 });
      ni++;
    }
    rows.push({ type: 'context', text: oldLines[oi]!, oldNo: oi + 1, newNo: ni + 1 });
    oi++;
    ni++;
  };

  if (oldCoreLen === 1 && newCoreLen > 1) {
    const matchJ = findIndexInRange(newLines, newCoreStart + 1, newCoreEnd - 1, oldLines[oldCoreStart]!);
    if (matchJ !== -1) emitMatch(oldCoreStart, matchJ);
  } else if (newCoreLen === 1 && oldCoreLen > 1) {
    const matchI = findIndexInRange(oldLines, oldCoreStart + 1, oldCoreEnd - 1, newLines[newCoreStart]!);
    if (matchI !== -1) emitMatch(matchI, newCoreStart);
  } else if (oldCoreLen >= 2 && newCoreLen >= 2) {
    const core = filterAndIntern(oldLines, oldCoreStart, oldCoreEnd, newLines, newCoreStart, newCoreEnd);
    if (core !== null) {
      let fPrefix = 0;
      const fMin = core.oldLen < core.newLen ? core.oldLen : core.newLen;
      while (fPrefix < fMin && core.oldIds[fPrefix] === core.newIds[fPrefix]) {
        fPrefix++;
      }
      let fSuffix = 0;
      const fMaxSuffix = fMin - fPrefix;
      while (
        fSuffix < fMaxSuffix &&
        core.oldIds[core.oldLen - 1 - fSuffix] === core.newIds[core.newLen - 1 - fSuffix]
      ) {
        fSuffix++;
      }

      const subOldStart = fPrefix;
      const subOldEnd = core.oldLen - fSuffix;
      const subNewStart = fPrefix;
      const subNewEnd = core.newLen - fSuffix;
      const subOldLen = subOldEnd - subOldStart;
      const subNewLen = subNewEnd - subNewStart;

      let matchA: number[] | null = null;
      let matchB: number[] | null = null;

      if (subOldLen === 1 && subNewLen > 1) {
        const matchJ = findIndexInRange(core.newIds, subNewStart + 1, subNewEnd - 1, core.oldIds[subOldStart]!);
        if (matchJ !== -1) {
          matchA = [subOldStart];
          matchB = [matchJ];
        }
      } else if (subNewLen === 1 && subOldLen > 1) {
        const matchI = findIndexInRange(core.oldIds, subOldStart + 1, subOldEnd - 1, core.newIds[subNewStart]!);
        if (matchI !== -1) {
          matchA = [matchI];
          matchB = [subNewStart];
        }
      } else if (subOldLen >= 2 && subNewLen >= 2) {
        const deadline = timeoutMs !== undefined ? performance.now() + timeoutMs : Infinity;
        matchA = [];
        matchB = [];
        let ok: boolean;
        if (shouldUseTypedDp(subOldLen, subNewLen)) {
          ok = collectDpMatches(
            core.oldIds,
            subOldStart,
            subOldEnd,
            core.newIds,
            subNewStart,
            subNewEnd,
            deadline,
            matchA,
            matchB,
          );
        } else {
          const maxD = (subOldLen + subNewLen + 1) >> 1;
          const offset = maxD + 1;
          const vf = new Int32Array(2 * maxD + 3);
          const vb = new Int32Array(2 * maxD + 3);
          const snake: MiddleSnake = { x0: 0, y0: 0, x1: 0, y1: 0 };
          ok = collectMyersMatches(
            core.oldIds,
            subOldStart,
            subOldEnd,
            core.newIds,
            subNewStart,
            subNewEnd,
            vf,
            vb,
            offset,
            deadline,
            snake,
            matchA,
            matchB,
          );
        }
        if (!ok) return null;
      }

      for (let t = 0; t < fPrefix; t++) {
        emitMatch(core.oldIdx[t]!, core.newIdx[t]!);
      }
      if (matchA !== null && matchB !== null) {
        for (let p = 0; p < matchA.length; p++) {
          emitMatch(core.oldIdx[matchA[p]!]!, core.newIdx[matchB[p]!]!);
        }
      }
      for (let t = 0; t < fSuffix; t++) {
        emitMatch(core.oldIdx[subOldEnd + t]!, core.newIdx[subNewEnd + t]!);
      }
    }
  }

  const tailOldEnd = matchLastPair ? n - 1 : n;
  const tailNewEnd = matchLastPair ? m - 1 : m;

  if (suffix > 0) {
    while (oi < oldCoreEnd) {
      rows.push({ type: 'del', text: oldLines[oi]!, oldNo: oi + 1 });
      oi++;
    }
    while (ni < newCoreEnd) {
      rows.push({ type: 'add', text: newLines[ni]!, newNo: ni + 1 });
      ni++;
    }
    for (let k = 0; k < suffix; k++) {
      rows.push({
        type: 'context',
        text: oldLines[oldCoreEnd + k]!,
        oldNo: oldCoreEnd + k + 1,
        newNo: newCoreEnd + k + 1,
      });
    }
    oi = matchOldEnd;
    ni = matchNewEnd;
  }

  while (oi < tailOldEnd) {
    rows.push({ type: 'del', text: oldLines[oi]!, oldNo: oi + 1 });
    oi++;
  }
  while (ni < tailNewEnd) {
    rows.push({ type: 'add', text: newLines[ni]!, newNo: ni + 1 });
    ni++;
  }
  if (matchLastPair) {
    rows.push({ type: 'context', text: oldLines[n - 1]!, oldNo: n, newNo: m });
  }

  return rows;
}

export function buildWholeFileDiffLines(
  before: string,
  after: string,
  onUnavailable?: (detail: WholeFileDiffUnavailable) => void,
  maxLines = MAX_DIFF_ROWS,
): DiffViewLine[] | null {
  const oldLines = splitLines(before);
  const newLines = splitLines(after);
  const n = oldLines.length;
  const m = newLines.length;
  if (n > maxLines || m > maxLines) {
    onUnavailable?.({ reason: 'line_limit', oldLines: n, newLines: m, maxLines });
    return null;
  }

  const oldNoEol = before !== '' && !before.endsWith('\n');
  const newNoEol = after !== '' && !after.endsWith('\n');
  const matchLastPair = oldNoEol && newNoEol && oldLines[n - 1] === newLines[m - 1];
  const matchOldEnd = oldNoEol ? n - 1 : n;
  const matchNewEnd = newNoEol ? m - 1 : m;

  const rows = computeDiffRows(oldLines, newLines, matchOldEnd, matchNewEnd, matchLastPair, MAX_WHOLE_FILE_DIFF_MS);
  if (rows === null) {
    onUnavailable?.({
      reason: 'timeout',
      oldLines: n,
      newLines: m,
      timeoutMs: MAX_WHOLE_FILE_DIFF_MS,
    });
    return null;
  }
  return rows;
}

export interface DiffStats {
  added: number;
  removed: number;
}

export function buildDiffLines(before: string, after: string): DiffViewLine[] | null {
  const oldLines = splitLines(before);
  const newLines = splitLines(after);
  const n = oldLines.length;
  const m = newLines.length;
  if (n === 0 && m === 0) return [];
  if (n > MAX_DIFF_ROWS || m > MAX_DIFF_ROWS) return null;
  if ((n + 1) * (m + 1) > MAX_DIFF_CELLS) return null;
  return computeDiffRows(oldLines, newLines, n, m, false, undefined);
}

const MAX_VERBATIM_SIDE_ROWS = 500;

export function buildVerbatimDiffLines(before: string, after: string): DiffViewLine[] {
  const result: DiffViewLine[] = [];
  const oldLines = splitLines(before);
  const newLines = splitLines(after);
  const oldKept = Math.min(oldLines.length, MAX_VERBATIM_SIDE_ROWS);
  const newKept = Math.min(newLines.length, MAX_VERBATIM_SIDE_ROWS);
  for (let no = 1; no <= oldKept; no++) {
    result.push({ type: 'del', text: oldLines[no - 1]!, oldNo: no });
  }
  if (oldLines.length > oldKept) {
    result.push({ type: 'context', text: `… ${oldLines.length - oldKept} more lines …` });
  }
  for (let no = 1; no <= newKept; no++) {
    result.push({ type: 'add', text: newLines[no - 1]!, newNo: no });
  }
  if (newLines.length > newKept) {
    result.push({ type: 'context', text: `… ${newLines.length - newKept} more lines …` });
  }
  return result;
}

export function diffStats(lines: DiffViewLine[]): DiffStats {
  let added = 0;
  let removed = 0;
  for (const l of lines) {
    if (l.type === 'add') added++;
    else if (l.type === 'del') removed++;
  }
  return { added, removed };
}

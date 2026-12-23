const ANCHOR_ROWS = 6;
const MIN_ANCHOR_ROWS = 2;
const CUT_SHORT = '…';
const FULLSCREEN_DEFAULT_NOTICE = 'Kimi Code now starts in fullscreen by default.';
const HOOK_BLOCK = ' ● UserPromptSubmit hook blocked';
const HOOK_STOP = '   Turn stopped: prompt hook blocked the request.';
const SELECT_POINTER = '❯';
const WORKTREE_PANEL_HINT = '↑↓ navigate · Enter open · Ctrl+N new · Ctrl+X delete · Esc cancel';
const WORKTREE_PANEL_ROW = /^ {2,3}([❯ ]) (\S+)(?: {2,}.*)?$/;
const WORKTREE_PANEL_RULE = /^─+$/;
const WORKTREE_PANEL_EMPTY = 'No worktrees yet.';
const WORKTREE_DELETE_TITLE = /^Delete worktree .+\?$/;
const WORKTREE_SESSION_FIELD = /│\s*Session\s/;
const DIALOG_BOTTOM = /^╰─+╯$/;

export const TURN_STOPPED = 'Interrupted by user';
export const WORKTREE_FORM_TITLE = 'New worktree';
export const WORKTREE_FORM_HINT = 'Enter create · Esc cancel';

export interface WorktreeRow {
  readonly name: string;
  readonly selected: boolean;
}

export interface WorktreePanel {
  readonly rows: readonly WorktreeRow[];
  readonly notice: string | undefined;
}

export interface WorktreeForm {
  readonly sessionField: boolean;
}

export type WorktreeLayer = 'panel' | 'form' | 'confirmation';

export function squash(text: string): string {
  return text.replaceAll(/\s+/g, '');
}

export function rowsSince(before: readonly string[], now: readonly string[]): readonly string[] {
  const end = before.findLastIndex((row) => row.trim() !== '') + 1;
  for (let dropped = 0; dropped < end; dropped += 1) {
    const anchorEnd = end - dropped;
    const start = Math.max(0, anchorEnd - ANCHOR_ROWS);
    const anchor = before.slice(start, anchorEnd);
    if (anchor.filter((row) => row.trim() !== '').length < MIN_ANCHOR_ROWS) continue;
    const at = bestOccurrence(before, start, anchor, now);
    if (at !== undefined) return withoutKept(before.slice(anchorEnd, end), now.slice(at + anchor.length));
  }
  const earlier = before.slice(0, end);
  const fresh = withoutKept(earlier, now);
  const stayed = nonBlank(now) - nonBlank(fresh);
  if (stayed >= MIN_ANCHOR_ROWS && stayed * 2 >= nonBlank(earlier)) return fresh;
  for (let overlap = Math.min(end, now.length); overlap > 0; overlap -= 1) {
    if (before.slice(end - overlap, end).every((row, index) => row === now[index])) return now.slice(overlap);
  }
  return now;
}

function nonBlank(rows: readonly string[]): number {
  return rows.filter((row) => row.trim() !== '').length;
}

function bestOccurrence(before: readonly string[], start: number, anchor: readonly string[], now: readonly string[]): number | undefined {
  let best: { readonly at: number; readonly reach: number } | undefined;
  for (let at = 0; at + anchor.length <= now.length; at += 1) {
    if (!anchor.every((row, index) => now[at + index] === row)) continue;
    let reach = 0;
    while (reach < start && reach < at && before[start - 1 - reach] === now[at - 1 - reach]) reach += 1;
    const closer = best !== undefined && reach === best.reach && Math.abs(at - start) < Math.abs(best.at - start);
    if (best === undefined || reach > best.reach || closer) best = { at, reach };
  }
  return best?.at;
}

function withoutKept(kept: readonly string[], after: readonly string[]): readonly string[] {
  const common = Array.from({ length: kept.length + 1 }, () => Array.from({ length: after.length + 1 }, () => 0));
  for (let i = kept.length - 1; i >= 0; i -= 1) {
    for (let j = after.length - 1; j >= 0; j -= 1) {
      common[i]![j] = kept[i] === after[j] ? common[i + 1]![j + 1]! + 1 : Math.max(common[i + 1]![j]!, common[i]![j + 1]!);
    }
  }
  const fresh: string[] = [];
  let i = 0;
  for (let j = 0; j < after.length; ) {
    if (i < kept.length && kept[i] === after[j]) {
      i += 1;
      j += 1;
    } else if (i < kept.length && common[i + 1]![j]! >= common[i]![j + 1]!) {
      i += 1;
    } else {
      fresh.push(after[j] ?? '');
      j += 1;
    }
  }
  return fresh;
}

export function mayRead(shown: string, text: string): boolean {
  const visible = shown.trimEnd();
  const whole = squash(text);
  if (!visible.endsWith(CUT_SHORT)) return squash(visible).startsWith(whole);
  const start = squash(visible.slice(0, -CUT_SHORT.length));
  return start !== '' && whole.startsWith(start);
}

export function pinnedProvesSent(pinned: string | undefined, latest: string | undefined, text: string): boolean {
  return pinned !== undefined && mayRead(pinned, text) && (latest === undefined || !mayRead(latest, text));
}

export function promptBlockedSince(before: readonly string[], now: readonly string[]): boolean {
  const transcript = withoutFullscreenNotice(now);
  if (transcript.findLast((row) => row.trim() !== '')?.trimEnd() !== HOOK_STOP) return false;
  const earlier = withoutFullscreenNotice(before).map((row) => row.trimEnd());
  const fresh = rowsSince(earlier, transcript.map((row) => row.trimEnd())).filter((row) => row !== '');
  if (fresh.at(-1) !== HOOK_STOP || fresh.some((row) => row.startsWith(' ❯ '))) return false;
  const heading = fresh.findLastIndex((row) => row.startsWith(' ● '));
  return fresh[heading] === HOOK_BLOCK && fresh.length - heading >= 3;
}

export function lastEntryStopsTheTurn(transcript: readonly string[]): boolean {
  return withoutFullscreenNotice(transcript).findLast((row) => row.trim() !== '')?.trimStart().startsWith(TURN_STOPPED) === true;
}

function withoutFullscreenNotice(rows: readonly string[]): readonly string[] {
  const title = rows.findLastIndex((row) => row.trim() === FULLSCREEN_DEFAULT_NOTICE);
  if (title < 0) return rows;
  const end = rows.findIndex((row, index) => index > title && row.trim() === '');
  return [...rows.slice(0, title), ...(end < 0 ? [] : rows.slice(end))];
}

export function worktreePanel(viewport: readonly string[]): WorktreePanel | undefined {
  const lines = viewport.map(withoutDialogBorder);
  const hint = lines.findLastIndex((line) => line.includes(WORKTREE_PANEL_HINT));
  if (hint < 0) return undefined;
  const bottom = lines.findIndex((line, index) => index > hint && WORKTREE_PANEL_RULE.test(line.trim()));
  if (bottom < 0) return undefined;
  const body = lines.slice(hint + 1, bottom);
  const rows = body.flatMap((line) => {
    const row = WORKTREE_PANEL_ROW.exec(line);
    return row === null ? [] : [{ name: row[2]!, selected: row[1] === SELECT_POINTER }];
  });
  const empty = rows.length === 0 && body.some((line) => line.trim() === WORKTREE_PANEL_EMPTY);
  if (!empty && rows.filter((row) => row.selected).length !== 1) return undefined;
  const notice = lines[hint + 1]?.trim();
  return { rows, notice: notice === '' ? undefined : notice };
}

export function worktreeForm(viewport: readonly string[]): WorktreeForm | undefined {
  const lines = viewport.map((line) => line.trim());
  const title = lines.findLastIndex((line) => line.includes(`─ ${WORKTREE_FORM_TITLE} `));
  if (title < 0) return undefined;
  const bottom = lines.findIndex((line, index) => index > title && DIALOG_BOTTOM.test(line) && lines[index + 1]?.includes(WORKTREE_FORM_HINT) === true);
  if (bottom < 0) return undefined;
  return { sessionField: lines.slice(title + 1, bottom).some((line) => WORKTREE_SESSION_FIELD.test(line)) };
}

export function worktreeLayer(viewport: readonly string[]): WorktreeLayer | undefined {
  const lines = viewport.map((line) => withoutDialogBorder(line).trim());
  if (lines.some((line) => WORKTREE_DELETE_TITLE.test(line))) return 'confirmation';
  if (viewport.some((line) => line.includes(`─ ${WORKTREE_FORM_TITLE} `))) return 'form';
  return lines.some((line) => line.includes(WORKTREE_PANEL_HINT)) ? 'panel' : undefined;
}

function withoutDialogBorder(line: string): string {
  return line.replace(/^│/, '').replace(/│\s*$/, '').trimEnd();
}

export function taskDetails(rows: readonly string[]) {
  const details = rows.map((line) => line.split('││')[1]?.replace(/│\s*$/, '').trim() ?? '');
  const start = details.findLastIndex((line) => line.startsWith('Task ID:'));
  const field = (offset: number, name: string): string | undefined => {
    const line = start < 0 ? undefined : details[start + offset];
    return line?.startsWith(`${name}:`) ? line.slice(name.length + 1).trim() || undefined : undefined;
  };
  return { id: field(0, 'Task ID'), status: field(1, 'Status'), description: field(2, 'Description') };
}

export function hasTaskAbove(rows: readonly string[]): boolean {
  const selected = rows.findIndex(line => line.trimStart().startsWith('│❯ '));
  return selected > 0 && rows.slice(0, selected).some(line => /^\s*│ {2}[^\s│]/.test(line));
}

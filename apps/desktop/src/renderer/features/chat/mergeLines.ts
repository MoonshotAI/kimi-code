import type { ToolCall } from '../../core/client/types';
import { projectToolResult } from './projectTools';
import { parseArgRecord, str } from './tool-calls/toolArgs';

export type MergeReason =
  | 'dirty' | 'dirtyFiles' | 'notCommitted' | 'otherBranch' | 'pullRequest' | 'working' | 'unfinished'
  | 'uncommitted' | 'conflict' | 'undecided' | 'newMessage' | 'nothing' | 'failed';

export type MergeLineKind = 'merging' | 'merged' | 'solving' | 'notYet' | 'cancelling' | 'cancelled' | 'notWaiting';

export interface MergeEntry {
  readonly id: string;
  readonly title?: string;
  readonly reason?: MergeReason;
  readonly files?: number;
}

export interface MergeLine {
  readonly kind: MergeLineKind;
  readonly branch?: string;
  readonly entries: readonly MergeEntry[];
}

export interface MergeLines {
  readonly lines: readonly MergeLine[];
  readonly committedFiles: readonly string[];
  readonly commitsFirst: boolean;
}

type Item = Record<string, unknown>;

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

const REFUSALS: readonly (readonly [RegExp, MergeReason])[] = [
  [/wrote nothing in this turn/, 'undecided'],
  [/own changes are only committed/, 'undecided'],
  [/has just written something/, 'newMessage'],
  [/is not finished/, 'unfinished'],
];

function reasonOf(item: Item, commitsFirst: boolean): Pick<MergeEntry, 'reason' | 'files'> {
  const text = str(item.reason) ?? '';
  if (item.result === 'conflict') return { reason: 'conflict' };
  if (item.result !== 'blocked') return { reason: /no (?:worktree|commit) to merge/.test(text) ? 'nothing' : 'failed' };
  switch (item.blocked_by) {
    case 'main_dirty': {
      const files = strings(item.user_files_in_the_way).length;
      if (commitsFirst && files > 0) return { reason: 'notCommitted' };
      if (files > 0) return { reason: 'dirtyFiles', files };
      return { reason: text.startsWith('The main folder is') ? 'otherBranch' : 'dirty' };
    }
    case 'pull_request': return { reason: 'pullRequest' };
    case 'working': return { reason: 'working' };
    case 'uncommitted': return { reason: 'uncommitted' };
    case 'conflict': return { reason: 'conflict' };
    default: return { reason: 'failed' };
  }
}

function lineKindOf(result: unknown): MergeLineKind {
  if (result === 'merged') return 'merged';
  return result === 'conflict_being_solved' ? 'solving' : 'notYet';
}

export function mergeLines(tool: ToolCall): MergeLines {
  const args = parseArgRecord(tool.arg) ?? {};
  const asked = [...new Set(strings(args.thread_ids).map((id) => id.trim()))].map((id): MergeEntry => ({ id }));
  const commitsFirst = str(args.commit_user_changes) !== undefined;
  const only = (kind: MergeLineKind, entries: readonly MergeEntry[] = asked): MergeLines => ({ lines: [{ kind, entries }], committedFiles: [], commitsFirst });
  if (tool.status === 'running') return only(args.cancel === true ? 'cancelling' : 'merging');
  if (tool.status === 'error') {
    const text = tool.resultText ?? tool.output?.join('\n') ?? '';
    const reason = REFUSALS.find(([pattern]) => pattern.test(text))?.[1];
    return only('notYet', asked.map((entry) => ({ ...entry, reason })));
  }
  const result = projectToolResult(tool);
  if (args.cancel === true) {
    const groups = [['cancelled', strings(result.cancelled)], ['notWaiting', strings(result.not_waiting)]] as const;
    return { lines: groups.flatMap(([kind, ids]) => (ids.length === 0 ? [] : [{ kind, entries: ids.map((id) => ({ id })) }])), committedFiles: [], commitsFirst };
  }
  const items = Array.isArray(result.results) ? result.results.filter((item): item is Item => item !== null && typeof item === 'object') : [];
  const lines = new Map<string, { kind: MergeLineKind; branch?: string; entries: MergeEntry[] }>();
  for (const item of items) {
    const kind = lineKindOf(item.result);
    const branch = str(item.branch);
    const key = `${kind} ${branch ?? ''}`;
    const line = lines.get(key) ?? { kind, branch, entries: [] };
    line.entries.push({ id: str(item.thread_id) ?? '', title: str(item.title), ...(kind === 'notYet' ? reasonOf(item, commitsFirst) : {}) });
    lines.set(key, line);
  }
  const order: readonly MergeLineKind[] = ['merged', 'solving', 'notYet'];
  return {
    lines: [...lines.values()].toSorted((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind)),
    committedFiles: [...new Set(items.flatMap((item) => strings(item.user_files_committed)))],
    commitsFirst,
  };
}

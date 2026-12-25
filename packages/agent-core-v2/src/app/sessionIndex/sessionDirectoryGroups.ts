import { normalizeDir } from '#/_base/utils/workdir-slug';
import { isProjectChat, isVisibleToClient } from '#/app/clientKind/clientKind';
import type {
  GroupCursor,
  GroupPageRow,
  QueryFilter,
} from '#/persistence/interface/queryStore';

import {
  PARENT_SESSION_ID_KEY,
  type SessionDirectoryGroup,
  type SessionDirectoryPage,
  type SessionDirectoryQuery,
  type SessionSummary,
} from './sessionIndex';
import { PROJECT_CHAT_FILTER } from './sessionIndexModel';

const WIN_GROUP_KEY = /^[A-Za-z]:\//;

export function directoryOf(summary: SessionSummary): string {
  const cwd = summary.cwd === undefined ? '' : normalizeDir(summary.cwd);
  return cwd.length > 0 ? cwd : summary.projectId;
}

export function directoryGroupKey(dir: string): string {
  return WIN_GROUP_KEY.test(dir) || dir.startsWith('//') ? dir.toLowerCase() : dir;
}

export function directoryQueryFilter(
  query: SessionDirectoryQuery,
  excludeIds?: readonly string[],
): QueryFilter {
  const filter: Record<string, unknown> = {
    clientKind: query.clientKinds.length === 1 ? query.clientKinds[0] : { $in: [...query.clientKinds] },
    visibility: { $notVisibleTo: query.target },
    lastPrompt: { $exists: true, $ne: '' },
    [`custom.${PARENT_SESSION_ID_KEY}`]: { $exists: false },
    $nor: [PROJECT_CHAT_FILTER],
  };
  if (!query.includeArchived) filter['archived'] = false;
  const sessionId = query.sessionId?.trim();
  if (sessionId !== undefined && sessionId.length > 0) {
    filter['id'] = sessionId;
  } else {
    const text = query.text?.trim();
    if (text !== undefined && text.length > 0) {
      filter['$or'] = [
        { title: { $like: text } },
        { cwd: { $like: text } },
        { id: { $like: text } },
      ];
    }
  }
  if (excludeIds !== undefined && excludeIds.length > 0) {
    filter['$and'] = [{ id: { $nin: [...excludeIds] } }];
  }
  return filter;
}

export function matchesDirectorySummary(
  summary: SessionSummary,
  query: SessionDirectoryQuery,
): boolean {
  if (!query.includeArchived && summary.archived) return false;
  if (summary.clientKind === undefined || !query.clientKinds.includes(summary.clientKind)) return false;
  if (isProjectChat(summary) || isVisibleToClient(summary.visibility, query.target)) return false;
  if ((summary.lastPrompt ?? '').length === 0) return false;
  if (summary.custom?.[PARENT_SESSION_ID_KEY] !== undefined) return false;
  const sessionId = query.sessionId?.trim();
  if (sessionId !== undefined && sessionId.length > 0) return summary.id === sessionId;
  const text = query.text?.trim().toLowerCase();
  if (text === undefined || text.length === 0) return true;
  return (
    summary.title?.toLowerCase().includes(text) === true ||
    summary.cwd?.toLowerCase().includes(text) === true ||
    summary.id.toLowerCase().includes(text)
  );
}

export function compareGroupCursor(a: GroupCursor, b: GroupCursor): number {
  if (a.groupLatestAt !== b.groupLatestAt) return b.groupLatestAt - a.groupLatestAt;
  if (a.groupKey !== b.groupKey) return a.groupKey < b.groupKey ? -1 : 1;
  if (a.updatedAt !== b.updatedAt) return b.updatedAt - a.updatedAt;
  if (a.id !== b.id) return a.id < b.id ? -1 : 1;
  return 0;
}

export function foldDirectoryGroups(
  rows: readonly GroupPageRow<SessionSummary>[],
  total: number,
  cursor?: string,
): SessionDirectoryPage {
  const groups: {
    key: string;
    cwd?: string;
    projectId: string;
    total: number;
    items: SessionSummary[];
  }[] = [];
  for (const row of rows) {
    const last = groups.at(-1);
    if (last !== undefined && last.key === row.groupKey) {
      last.items.push(row.value);
      continue;
    }
    const dir = directoryOf(row.value);
    groups.push({
      key: row.groupKey,
      cwd: row.value.cwd === undefined || row.value.cwd.length === 0 ? undefined : dir,
      projectId: row.value.projectId,
      total: row.groupTotal,
      items: [row.value],
    });
  }
  const out: SessionDirectoryGroup[] = groups;
  return cursor === undefined ? { groups: out, total } : { groups: out, total, nextCursor: cursor };
}

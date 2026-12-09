import type { Space, WorkingStateEntry } from '../core/model';

export const SPACE_CONTEXT_SOFT_LIMIT = 4_000;
export const WORKING_STATE_RENDER_LIMIT = 2_000;

export interface CompactSpaceContextResult {
  readonly text: string;
  readonly trimmedLines: number;
}

export function spaceContextNeedsTidy(
  context: string | undefined,
  softLimit: number = SPACE_CONTEXT_SOFT_LIMIT,
): boolean {
  return context !== undefined && context.trim().length > softLimit;
}

export function compactSpaceContext(
  context: string,
  maxChars: number = SPACE_CONTEXT_SOFT_LIMIT,
): CompactSpaceContextResult {
  const trimmed = context.trim();
  if (trimmed.length <= maxChars) {
    return { text: trimmed, trimmedLines: 0 };
  }
  const lines = trimmed.split(/\r?\n/);
  if (lines.length <= 2) {
    const marker = '\n[... truncated ...]';
    const budget = Math.max(0, maxChars - marker.length);
    return { text: `${trimmed.slice(0, budget).trimEnd()}${marker}`, trimmedLines: 0 };
  }

  const head = lines[0] ?? '';
  const tailLines: string[] = [];
  let tailLength = 0;
  let keptTail = 0;
  const reservedHead = Math.min(head.length + 1, Math.floor(maxChars * 0.25));
  const noticeTemplate = (dropped: number) => `[... ${String(dropped)} earlier line(s) archived ...]`;
  const maxBody = Math.max(0, maxChars - reservedHead - 48);

  for (let i = lines.length - 1; i >= 1; i -= 1) {
    const line = lines[i] ?? '';
    const extra = tailLines.length === 0 ? line.length : line.length + 1;
    if (tailLength + extra > maxBody && keptTail > 0) break;
    tailLines.push(line);
    tailLength += extra;
    keptTail += 1;
  }

  const dropped = lines.length - 1 - keptTail;
  if (dropped <= 0) {
    return { text: trimmed.slice(0, maxChars).trimEnd(), trimmedLines: 0 };
  }
  const assembled = [head.slice(0, reservedHead).trimEnd(), noticeTemplate(dropped), ...tailLines.toReversed()];
  const text = assembled.join('\n');
  return {
    text: text.length <= maxChars ? text : text.slice(0, maxChars).trimEnd(),
    trimmedLines: dropped,
  };
}

export function renderBoundedSpaceContext(
  space: Space | undefined,
  maxChars: number = SPACE_CONTEXT_SOFT_LIMIT,
): string | undefined {
  if (space === undefined) return undefined;
  const compactContext =
    space.context === undefined
      ? undefined
      : compactSpaceContext(space.context, maxChars).text;
  return [
    `space: ${space.name}`,
    ...(space.goal === undefined ? [] : [`space goal: ${space.goal}`]),
    ...(compactContext === undefined ? [] : [`space context: ${compactContext}`]),
  ].join('\n');
}

function workingStateScopePriority(entry: WorkingStateEntry): number {
  switch (entry.scope.kind) {
    case 'ticket':
      return 3;
    case 'space':
      return 2;
    case 'thread':
      return 1;
    case 'global':
      return 0;
  }
}

function workingStateKindPriority(entry: WorkingStateEntry): number {
  if (entry.kind === 'constraint') return 2;
  if (entry.kind === 'correction') return 1;
  return 0;
}

export function renderBoundedWorkingState(
  entries: readonly WorkingStateEntry[],
  maxChars: number = WORKING_STATE_RENDER_LIMIT,
): string | undefined {
  if (entries.length === 0) return undefined;
  const prioritized = entries.toSorted(
    (left, right) =>
      workingStateScopePriority(right) - workingStateScopePriority(left) ||
      workingStateKindPriority(right) - workingStateKindPriority(left) ||
      right.createdAt - left.createdAt ||
      right.id.localeCompare(left.id),
  );
  const selected: WorkingStateEntry[] = [];
  let used = 0;
  for (const entry of prioritized) {
    const line = `- [${entry.kind}] ${entry.text}`;
    if (used + line.length + 1 > maxChars) continue;
    selected.push(entry);
    used += line.length + 1;
  }
  if (selected.length === 0) return undefined;
  const chronological = selected.toSorted(
    (left, right) => left.createdAt - right.createdAt || left.id.localeCompare(right.id),
  );
  const lines = ['<working-state>', ...chronological.map((entry) => `- [${entry.kind}] ${entry.text}`), '</working-state>'];
  return lines.join('\n');
}

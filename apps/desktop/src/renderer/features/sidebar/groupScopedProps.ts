export interface SessionGroupLike {
  readonly workspace: { readonly id: string };
  readonly sessions: readonly { readonly id: string }[];
}

export const ACTIVE_SESSION_IN_OTHER_GROUP = '#active-session-in-other-group';

export function workspaceIdsContainingSession(
  groups: readonly SessionGroupLike[],
  sessionId: string,
): ReadonlySet<string> {
  const ids = new Set<string>();
  if (!sessionId) return ids;
  for (const group of groups) {
    if (group.sessions.some((session) => session.id === sessionId)) ids.add(group.workspace.id);
  }
  return ids;
}

export function scopedActiveSessionId(activeSessionId: string, groupContainsActive: boolean): string {
  if (!activeSessionId || groupContainsActive) return activeSessionId;
  return ACTIVE_SESSION_IN_OTHER_GROUP;
}

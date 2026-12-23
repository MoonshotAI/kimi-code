import type { AppSession, AppVisibilityClientKind } from '../api/types';

export function isVisibleToClient(
  visibility: readonly AppVisibilityClientKind[] | undefined,
  clientKind: AppVisibilityClientKind | undefined,
): boolean {
  if (visibility === undefined || clientKind === undefined) return true;
  return visibility.includes(clientKind);
}

export function filterListedSessions(
  sessions: readonly AppSession[],
  clientKind: AppVisibilityClientKind | undefined,
): readonly AppSession[] {
  if (clientKind === undefined) return sessions;
  return sessions.filter((s) => isVisibleToClient(s.visibility, clientKind));
}

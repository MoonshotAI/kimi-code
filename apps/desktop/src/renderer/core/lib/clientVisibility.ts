import type { AppSession, AppVisibilityClientKind } from '../api/types';

export function isVisibleToClient(
  visibility: readonly AppVisibilityClientKind[] | undefined,
  clientKind: AppVisibilityClientKind | undefined,
): boolean {
  if (visibility === undefined) return true;
  if (visibility.length === 0) return false;
  if (clientKind === undefined) return true;
  return visibility.includes(clientKind);
}

export function filterListedSessions(
  sessions: readonly AppSession[],
  clientKind: AppVisibilityClientKind | undefined,
): readonly AppSession[] {
  return sessions.filter((s) => isVisibleToClient(s.visibility, clientKind));
}

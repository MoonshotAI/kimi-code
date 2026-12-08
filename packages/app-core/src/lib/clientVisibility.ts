import type { AppSession, AppVisibilityClientKind } from '../api/types';

export function isVisibleToClient(
  visibility: readonly AppVisibilityClientKind[] | undefined,
  clientKind: AppVisibilityClientKind | undefined,
): boolean {
  if (visibility === undefined || clientKind === undefined) return true;
  return visibility.includes(clientKind);
}

export function isListedToClient(
  entry: { readonly deviceId?: string; readonly visibility?: readonly AppVisibilityClientKind[] },
  clientKind: AppVisibilityClientKind | undefined,
): boolean {
  return entry.deviceId !== undefined || isVisibleToClient(entry.visibility, clientKind);
}

export function filterListedSessions(
  sessions: readonly AppSession[],
  clientKind: AppVisibilityClientKind | undefined,
): readonly AppSession[] {
  if (clientKind === undefined) return sessions;
  return sessions.filter((s) => isListedToClient(s, clientKind));
}

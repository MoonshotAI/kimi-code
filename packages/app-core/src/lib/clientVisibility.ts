import type { AppVisibilityClientKind } from '../api/types';

export function isVisibleToClient(
  visibility: readonly AppVisibilityClientKind[] | undefined,
  clientKind: AppVisibilityClientKind | undefined,
): boolean {
  if (visibility === undefined || clientKind === undefined) return true;
  return visibility.includes(clientKind);
}

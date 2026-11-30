import type { AppClientKind } from '../api/types';

export function isVisibleToClient(
  visibility: readonly AppClientKind[] | undefined,
  clientKind: AppClientKind | undefined,
): boolean {
  if (visibility === undefined || clientKind === undefined) return true;
  return visibility.includes(clientKind);
}

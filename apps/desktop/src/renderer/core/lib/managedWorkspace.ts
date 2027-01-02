import type { ManagedWorkspace } from '../api/types';

export function managedWorkspaceDisplayName(
  workspace: Pick<ManagedWorkspace, 'kind' | 'name'>,
  t: (key: string) => string,
): string {
  if (workspace.kind === 'business' && workspace.name.trim().length === 0) {
    return t('account.unnamedWorkspace');
  }
  return workspace.name;
}

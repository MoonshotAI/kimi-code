import type { AppWorkspace } from '@moonshot-ai/app-core/api';
import { workspacesStore } from '../stores/workspaces';
import { appWorkspace } from './worktreeFixtures';

export function showOnlyWorkspace(id: string | null, overrides: Partial<AppWorkspace> = {}): void {
  const store = workspacesStore();
  store.workspaces = id === null ? [] : [appWorkspace(id, overrides)];
  store.storedActiveWorkspaceId = id;
}

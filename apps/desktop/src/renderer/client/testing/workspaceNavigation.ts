import type { WorkspaceNavigation } from '../composables/useWorkspaceNavigation';

export function createWorkspaceNavigationStub(overrides: Partial<WorkspaceNavigation> = {}): WorkspaceNavigation {
  return {
    selectSession: async () => {},
    openDraft: () => {},
    leaveToDraft: () => {},
    ...overrides,
  };
}

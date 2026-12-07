import type { WorkspaceNavigation } from '../composables/useWorkspaceNavigation';
import { sessionsStore } from '../stores/sessions';

export function createWorkspaceNavigationStub(overrides: Partial<WorkspaceNavigation> = {}): WorkspaceNavigation {
  return {
    selectSession: async () => {},
    writeSessionUrl: () => {},
    setMainView: () => {},
    setSessionLoading: () => {},
    setActiveSessionId: (id) => sessionsStore().setActiveSessionId(id),
    ...overrides,
  };
}

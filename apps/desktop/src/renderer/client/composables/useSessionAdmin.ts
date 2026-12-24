import { watch } from 'vue';
import { createSessionAdmin } from '../client/useSessionAdmin';
import { sessionListStore } from '../stores/sessionList';
import { sessionShellStore } from '../stores/sessionShell';
import { useSessionRoute } from './useSessionSelection';
import { useWarningActions } from './useWarningActions';

function createSharedSessionAdmin() {
  const { pushOperationFailure } = useWarningActions();
  const sessionAdmin = createSessionAdmin({
    pushOperationFailure,
    applySessionsArchivedLocally: sessionListStore().applySessionsArchivedLocally,
  });

  function observeSessionAdminSeeding(): () => void {
    return watch(
      () => sessionShellStore().mainView,
      (view) => {
        if (view === 'sessionAdmin') sessionAdmin.ensureSeeded();
      },
    );
  }

  function openSessionAdmin(workspaceId?: string): void {
    if (workspaceId !== undefined) {
      sessionAdmin.applyFilters({
        workspaceIds: [workspaceId],
        status: 'all',
        updatedFrom: '',
        updatedTo: '',
      });
    }
    useSessionRoute().openSessionAdmin();
  }

  return { ...sessionAdmin, openSessionAdmin, observeSessionAdminSeeding };
}

let sharedSessionAdmin: ReturnType<typeof createSharedSessionAdmin> | undefined;

export function useSessionAdmin() {
  sharedSessionAdmin ??= createSharedSessionAdmin();
  return sharedSessionAdmin;
}

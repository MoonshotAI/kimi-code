import { watch } from 'vue';
import { createSessionAdmin } from '../client/useSessionAdmin';
import { sessionListStore } from '../stores/sessionList';
import { sessionShellStore } from '../stores/sessionShell';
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

  return { ...sessionAdmin, observeSessionAdminSeeding };
}

let sharedSessionAdmin: ReturnType<typeof createSharedSessionAdmin> | undefined;

export function useSessionAdmin() {
  sharedSessionAdmin ??= createSharedSessionAdmin();
  return sharedSessionAdmin;
}

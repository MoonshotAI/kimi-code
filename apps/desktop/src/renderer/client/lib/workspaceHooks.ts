import { setModeHooks, type ModeHooks } from '../stores/mode';
import { setPermissionsHooks } from '../stores/permissions';
import { notifySwarmModeEnabled } from './modeNotifications';

export function configureWorkspaceHooks(persistSessionProfile: ModeHooks['persistSessionProfile']): () => void {
  setModeHooks({
    persistSessionProfile,
    notifySwarmEnabled: notifySwarmModeEnabled,
  });
  setPermissionsHooks({ persistSessionProfile });
  return () => {
    setModeHooks(null);
    setPermissionsHooks(null);
  };
}

import { computed } from 'vue';
import type { PermissionMode } from '../../core/client/types';
import type { PersistSessionProfilePatch } from '../client/useModelProviderState';
import { permissionsStore } from '../stores/permissions';
import { sessionsStore } from '../stores/sessions';
import { useSessionProfile } from './useSessionProfile';

export interface SessionPermissionDeps {
  persistSessionProfile: (patch: PersistSessionProfilePatch, sessionId?: string) => Promise<boolean>;
}

export function createSessionPermission({ persistSessionProfile }: SessionPermissionDeps) {
  const activePermission = computed<PermissionMode | undefined>(() => {
    const sid = sessionsStore().activeSessionId;
    return sid === undefined ? permissionsStore().forDraft() : permissionsStore().forSession(sid);
  });

  function setPermission(mode: PermissionMode): void {
    const sid = sessionsStore().activeSessionId;
    if (sid === undefined) {
      permissionsStore().pickInDraft(mode);
      return;
    }
    permissionsStore().pickInSession(sid, mode);
    void persistSessionProfile({ permissionMode: mode });
  }

  return { activePermission, setPermission };
}

let sharedSessionPermission: ReturnType<typeof createSessionPermission> | undefined;

export function useSessionPermission() {
  sharedSessionPermission ??= createSessionPermission(useSessionProfile());
  return sharedSessionPermission;
}

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createSessionPermission, useSessionPermission } from '../../../src/renderer/client/composables/useSessionPermission';
import { permissionsStore } from '../../../src/renderer/client/stores/permissions';
import { sessionsStore } from '../../../src/renderer/client/stores/sessions';

const persist = vi.fn<(patch: object, sessionId?: string) => Promise<boolean>>();
const { activePermission, setPermission } = createSessionPermission({ persistSessionProfile: persist });

beforeEach(() => {
  persist.mockReset().mockResolvedValue(true);
  sessionsStore().setActiveSessionId(undefined);
  permissionsStore().clearSession('s1');
  permissionsStore().enterDraft();
  permissionsStore().$reset();
});

describe('activePermission', () => {
  it('reads the draft in draft-land and the session entry in a session', () => {
    sessionsStore().setActiveSessionId(undefined);
    expect(activePermission.value).toBe('manual');
    permissionsStore().pickInSession('s1', 'yolo');
    sessionsStore().setActiveSessionId('s1');
    expect(activePermission.value).toBe('yolo');
    sessionsStore().setActiveSessionId('s2');
    expect(activePermission.value).toBeUndefined();
  });
});

describe('setPermission', () => {
  it('stages the draft pick without a profile write when no session is active', () => {
    setPermission('auto');
    expect(permissionsStore().draftPick).toBe('auto');
    expect(persist).not.toHaveBeenCalled();
  });

  it('picks the mode in the open session and writes the profile', () => {
    sessionsStore().setActiveSessionId('s1');
    setPermission('yolo');
    expect(permissionsStore().explicit['s1']).toBe('yolo');
    expect(permissionsStore().draftPick).toBeUndefined();
    expect(persist.mock.calls).toEqual([[{ permissionMode: 'yolo' }]]);
  });
});

describe('useSessionPermission', () => {
  it('returns one shared instance', () => {
    expect(useSessionPermission()).toBe(useSessionPermission());
  });
});

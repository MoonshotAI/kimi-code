import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AppApprovalRequest } from '../../../src/renderer/core/api';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import { useKimiEvents } from '../../../src/renderer/client/composables/useKimiEvents';
import { approvalsStore } from '../../../src/renderer/client/stores/approvals';
import { authStore } from '../../../src/renderer/client/stores/auth';
import { connectionStore, type SessionWorkBaselineRun } from '../../../src/renderer/client/stores/connection';
import { hostsStore } from '../../../src/renderer/client/stores/hosts';
import { notificationsStore } from '../../../src/renderer/client/stores/notifications';
import { sessionsStore } from '../../../src/renderer/client/stores/sessions';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';
import { appSession } from '../../../src/renderer/client/testing/worktreeFixtures';

const SID = 's1';

function approval(approvalId: string): AppApprovalRequest {
  return { approvalId, sessionId: SID, agentId: 'main', toolCallId: `call-${approvalId}`, toolName: 'Bash', action: 'run', display: null } as AppApprovalRequest;
}

beforeEach(() => {
  initClientApi(createFakeKimiWebApi());
  sessionsStore().setSessions([appSession({ id: SID })]);
});

afterEach(() => {
  connectionStore().clearSessionWorkBaseline();
  approvalsStore().$resetSession(SID);
  sessionsStore().setSessions([]);
  resetClientApi();
  vi.restoreAllMocks();
});

describe('useKimiEvents', () => {
  it('returns one shared instance', () => {
    expect(useKimiEvents()).toBe(useKimiEvents());
  });

  it('records an approval request and notifies about it once', () => {
    const notify = vi.spyOn(notificationsStore(), 'maybeNotifyApproval').mockImplementation(() => undefined);
    const { createOnEventHandler } = useKimiEvents();
    const onEvent = createOnEventHandler();

    onEvent({ type: 'approvalRequested', sessionId: SID, approval: approval('a1') }, { sessionId: SID });
    onEvent({ type: 'approvalRequested', sessionId: SID, approval: approval('a1') }, { sessionId: SID });

    expect(approvalsStore().approvalsBySession[SID]?.map((request) => request.approvalId)).toEqual(['a1']);
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it('marks sessions that report work while a reconnect baseline is loading', () => {
    const run: SessionWorkBaselineRun = { workEventSessions: new Set(), titleEventSessions: new Set(), pendingEventSourceBySession: new Map() };
    connectionStore().beginSessionWorkBaseline(run);
    const { createOnEventHandler } = useKimiEvents();

    createOnEventHandler()({ type: 'sessionWorkChanged', sessionId: SID, busy: false, mainTurnActive: false }, { sessionId: SID });

    expect(run.workEventSessions.has(SID)).toBe(true);
    expect(run.pendingEventSourceBySession.get(SID)).toBe('work');
  });

  it('treats a model catalog change from an SSH host as a host account update', () => {
    const loadAccount = vi.spyOn(hostsStore(), 'loadAccount').mockResolvedValue(undefined as never);
    const checkAuth = vi.spyOn(authStore(), 'checkAuth').mockResolvedValue(undefined as never);
    const { createOnEventHandler } = useKimiEvents();

    createOnEventHandler()({ type: 'modelCatalogChanged', changed: [], unchanged: [], failed: [] }, { sessionId: '', hostId: 'h1' });

    expect(loadAccount).toHaveBeenCalledWith('h1');
    expect(checkAuth).not.toHaveBeenCalled();
  });
});

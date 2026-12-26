import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { AppApprovalRequest } from '../../../src/renderer/core/api';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import { useInteractionNotifications } from '../../../src/renderer/client/composables/useInteractionNotifications';
import { useSessionCleanup } from '../../../src/renderer/client/composables/useSessionCleanup';
import { approvalsStore } from '../../../src/renderer/client/stores/approvals';
import { modeStore } from '../../../src/renderer/client/stores/mode';
import { projectsStore } from '../../../src/renderer/client/stores/projects';
import { promptStore } from '../../../src/renderer/client/stores/prompt';
import { sessionsStore } from '../../../src/renderer/client/stores/sessions';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';
import { appSession } from '../../../src/renderer/client/testing/worktreeFixtures';
import { projectActions } from '../../../src/renderer/client/composables/projectActions';

function approval(sessionId: string): AppApprovalRequest {
  return { approvalId: `a-${sessionId}`, sessionId, toolName: 'Bash' } as AppApprovalRequest;
}

beforeEach(() => {
  initClientApi(createFakeKimiWebApi());
  sessionsStore().setSessions([appSession({ id: 's1' }), appSession({ id: 's2' })]);
});

afterEach(() => {
  const { forgetSession } = useSessionCleanup();
  forgetSession('s2');
  sessionsStore().setSessions([]);
  resetClientApi();
});

describe('useSessionCleanup', () => {
  it('drops a forgotten session and its per-session state without touching other sessions', () => {
    const { markInteractionNotified } = useInteractionNotifications();
    approvalsStore().setSessionApprovals('s1', [approval('s1')]);
    approvalsStore().setSessionApprovals('s2', [approval('s2')]);
    promptStore().setInFlight('s1', true);
    modeStore().planModeBySession['s1'] = true;
    markInteractionNotified('s1', 'a-s1');
    projectActions().setSessionThreads('s1', []);
    projectActions().setSessionThreads('s2', []);
    const { forgetSession } = useSessionCleanup();

    forgetSession('s1');

    expect(sessionsStore().sessions.map((session) => session.id)).toEqual(['s2']);
    expect(approvalsStore().approvalsBySession['s1']).toBeUndefined();
    expect(approvalsStore().approvalsBySession['s2']).toHaveLength(1);
    expect(promptStore().inFlightBySession['s1']).toBeUndefined();
    expect(modeStore().planModeBySession['s1']).toBeUndefined();
    expect(markInteractionNotified('s1', 'a-s1')).toBe(true);
    expect(Object.keys(projectsStore().threadsBySession)).toEqual(['s2']);
  });
});

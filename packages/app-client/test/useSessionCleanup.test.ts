import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { AppApprovalRequest } from '@moonshot-ai/app-core/api';
import { initClientApi, resetClientApi } from '../src/client/api';
import { useInteractionNotifications } from '../src/composables/useInteractionNotifications';
import { useSessionCleanup } from '../src/composables/useSessionCleanup';
import { approvalsStore } from '../src/stores/approvals';
import { modeStore } from '../src/stores/mode';
import { projectsStore } from '../src/stores/projects';
import { promptStore } from '../src/stores/prompt';
import { sessionsStore } from '../src/stores/sessions';
import { createFakeKimiWebApi } from '../src/testing/fakeKimiWebApi';
import { appSession } from '../src/testing/worktreeFixtures';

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
    projectsStore().setSessionThreads('s1', []);
    projectsStore().setSessionThreads('s2', []);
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

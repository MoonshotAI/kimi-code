import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { nextTick } from 'vue';

import type { AppApprovalRequest, AppMessage, AppQuestionRequest, AppSession } from '../../../src/renderer/core/api';
import type { ConversationTurn } from '../../../src/renderer/core/conversation';
import { setConversationHooks, useConversations } from '../../../src/renderer/client/composables/useConversations';
import { useSessionActivity } from '../../../src/renderer/client/composables/useSessionActivity';
import { approvalsStore } from '../../../src/renderer/client/stores/approvals';
import { promptStore } from '../../../src/renderer/client/stores/prompt';
import { sessionsStore } from '../../../src/renderer/client/stores/sessions';

const perf = vi.hoisted(() => ({ open: vi.fn(), close: vi.fn() }));

vi.mock('../../../src/renderer/client/lib/perfTracking', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/renderer/client/lib/perfTracking')>();
  return { ...actual, openSessionBusyWindow: perf.open, closeSessionBusyWindow: perf.close };
});

const AT = '2026-01-01T00:00:00.000Z';
const SID = 's1';

function endedTurn(): ConversationTurn {
  return {
    turn_id: 't0',
    ordinal: 0,
    turn_number: 1,
    kind: 'agent',
    status: 'ended',
    outcome: 'interrupted',
    end_reason: 'user_cancelled',
    started_at: AT,
    steps: [],
    items: [],
  };
}

function pendingBubble(): AppMessage {
  return {
    id: 'opt-1',
    sessionId: SID,
    role: 'user',
    content: [{ type: 'text', text: 'hi' }],
    createdAt: AT,
    metadata: { 'kimiWeb.promptId': 'p1' },
  } as AppMessage;
}

afterEach(() => {
  useConversations().mainConversations.forget(SID);
  approvalsStore().setSessionApprovals(SID, []);
  approvalsStore().setSessionQuestions(SID, []);
  promptStore().setInFlight(SID, false);
  promptStore().settleContinueTurnStart(SID);
  promptStore().clearOptimisticMessages(SID);
  sessionsStore().setActiveSessionId(undefined);
  setConversationHooks(null);
  perf.open.mockReset();
  perf.close.mockReset();
});

describe('useSessionActivity', () => {
  it('ranks approvals over questions over work over idle for the open session', () => {
    const { activity, working } = useSessionActivity();
    expect(activity.value).toBe('idle');

    sessionsStore().setActiveSessionId(SID);
    promptStore().setInFlight(SID, true);
    expect(working.value).toBe(true);
    expect(activity.value).toBe('running');

    approvalsStore().setSessionQuestions(SID, [{ questionId: 'q1' } as AppQuestionRequest]);
    expect(activity.value).toBe('awaiting-question');

    approvalsStore().setSessionApprovals(SID, [{ approvalId: 'a1' } as AppApprovalRequest]);
    expect(activity.value).toBe('awaiting-approval');
  });

  it("leaves the project chat idle while only its threads wait on the user", () => {
    sessionsStore().setSessions([{ id: SID, projectId: 'p1' } as AppSession]);
    onTestFinished(() => { sessionsStore().setSessions([]); });
    sessionsStore().setActiveSessionId(SID);
    const { activity } = useSessionActivity();

    approvalsStore().setSessionQuestions(SID, [{ questionId: 'q1', agentId: 't1' } as AppQuestionRequest]);
    approvalsStore().setSessionApprovals(SID, [{ approvalId: 'a1', agentId: 'helper-of-t1' } as AppApprovalRequest]);
    expect(activity.value).toBe('idle');

    approvalsStore().setSessionQuestions(SID, [{ questionId: 'q2', agentId: 'main' } as AppQuestionRequest]);
    expect(activity.value).toBe('awaiting-question');
  });

  it('counts an unechoed prompt and a starting continue turn as work', () => {
    const { working } = useSessionActivity();
    sessionsStore().setActiveSessionId(SID);
    expect(working.value).toBe(false);

    promptStore().setOptimisticMessages(SID, [pendingBubble()]);
    expect(working.value).toBe(true);

    promptStore().clearOptimisticMessages(SID);
    promptStore().beginContinueTurnStart(SID);
    expect(working.value).toBe(true);
  });

  it('reads how the last main turn of the open session ended', () => {
    setConversationHooks({ connection: () => null });
    sessionsStore().setActiveSessionId(SID);
    const { mainConversations } = useConversations();
    mainConversations.activate(SID, 'main');
    mainConversations.handleFrame(SID, 'main', { type: 'turns', turns: [endedTurn()], has_more: false });
    const { activeTurnEnd, turnActive } = useSessionActivity();

    expect(turnActive.value).toBe(false);
    expect(activeTurnEnd.value).toMatchObject({ outcome: 'interrupted', end_reason: 'user_cancelled' });
  });

  it('opens the busy window while the open session works and closes it when it stops', async () => {
    const { observeSessionBusyWindow } = useSessionActivity();
    const stop = observeSessionBusyWindow();
    sessionsStore().setActiveSessionId(SID);
    promptStore().setInFlight(SID, true);
    await nextTick();
    expect(perf.open).toHaveBeenCalledWith(SID);

    promptStore().setInFlight(SID, false);
    await nextTick();
    stop();
    expect(perf.close).toHaveBeenCalled();
  });
});

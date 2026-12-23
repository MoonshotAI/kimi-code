import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { AppApprovalRequest, AppQuestionRequest } from '../../../src/renderer/core/api';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import { setConversationHooks } from '../../../src/renderer/client/composables/useConversations';
import { useSideChat } from '../../../src/renderer/client/composables/useSideChat';
import { approvalsStore } from '../../../src/renderer/client/stores/approvals';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';

const SID = 's1';

beforeEach(() => {
  initClientApi(createFakeKimiWebApi({}));
  setConversationHooks({ connection: () => null });
});

afterEach(() => {
  useSideChat().clearSideChatForSession(SID);
  approvalsStore().setSessionApprovals(SID, []);
  approvalsStore().setSessionQuestions(SID, []);
  setConversationHooks(null);
  resetClientApi();
});

describe('useSideChat', () => {
  it('shares one side chat state and drops the interactions of a side chat agent once it ends', () => {
    const { restoreSideChatTarget, handleAgentEnded, sideChatTargetsOfSession } = useSideChat();
    expect(useSideChat()).toBe(useSideChat());
    restoreSideChatTarget(SID, { agentId: 'agent-btw', seq: 1 });
    approvalsStore().setSessionApprovals(SID, [
      { approvalId: 'a-main', agentId: 'main' } as AppApprovalRequest,
      { approvalId: 'a-btw', agentId: 'agent-btw' } as AppApprovalRequest,
    ]);
    approvalsStore().setSessionQuestions(SID, [{ questionId: 'q-btw', agentId: 'agent-btw' } as AppQuestionRequest]);

    handleAgentEnded(SID, 'agent-btw');

    expect(sideChatTargetsOfSession(SID)).toEqual([]);
    expect(approvalsStore().approvalsBySession[SID]?.map((approval) => approval.approvalId)).toEqual(['a-main']);
    expect(approvalsStore().questionsBySession[SID]).toEqual([]);
  });
});

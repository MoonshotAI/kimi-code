import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ConversationTurn } from '../../../src/renderer/core/conversation';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import { setConversationHooks, useConversations } from '../../../src/renderer/client/composables/useConversations';
import { useSessionActions } from '../../../src/renderer/client/composables/useSessionActions';
import { sessionsStore } from '../../../src/renderer/client/stores/sessions';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';
import { showOnlyWorkspace } from '../../../src/renderer/client/testing/workspaceViews';
import { appSession } from '../../../src/renderer/client/testing/worktreeFixtures';

const AT = '2026-01-01T00:00:00.000Z';
const SID = 's1';

function userTurn(ordinal: number, text: string): ConversationTurn {
  return {
    turn_id: `t${ordinal}`,
    ordinal,
    turn_number: ordinal + 1,
    kind: 'agent',
    status: 'ended',
    outcome: 'completed',
    started_at: AT,
    steps: [],
    items: [
      {
        type: 'user_message',
        item_id: `u${ordinal}`,
        status: 'ended',
        outcome: 'completed',
        created_at: AT,
        placement: 'opener',
        prompt_ids: [`p${ordinal}`],
        origin: { kind: 'user' },
        text,
        attachments: [],
        skills: [],
      },
    ],
  };
}

const api = {
  undoSession: vi.fn(async () => undefined),
  getSession: vi.fn(async () => appSession({ id: SID, workspaceId: 'ws' })),
};

beforeEach(() => {
  initClientApi(createFakeKimiWebApi(api as never));
  setConversationHooks({ connection: () => null });
});

afterEach(() => {
  useConversations().mainConversations.forget(SID);
  sessionsStore().setSessions([]);
  sessionsStore().setActiveSessionId(undefined);
  showOnlyWorkspace(null);
  setConversationHooks(null);
  resetClientApi();
  vi.clearAllMocks();
});

describe('useSessionActions', () => {
  it('undoes the latest user turn of the open session main transcript', async () => {
    showOnlyWorkspace('ws');
    sessionsStore().setSessions([appSession({ id: SID, workspaceId: 'ws' })]);
    sessionsStore().setActiveSessionId(SID);
    const { mainConversations } = useConversations();
    mainConversations.activate(SID, 'main');
    mainConversations.handleFrame(SID, 'main', { type: 'turns', turns: [userTurn(0, 'first'), userTurn(1, 'second')], has_more: false });
    const { undo } = useSessionActions();

    await expect(undo()).resolves.toEqual({ text: 'second' });
    expect(api.undoSession).toHaveBeenCalledWith(SID, 't1');
    expect(useSessionActions()).toBe(useSessionActions());
  });
});

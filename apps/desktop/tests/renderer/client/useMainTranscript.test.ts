import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { AppMessage } from '../../../src/renderer/core/api';
import type { ConversationTurn } from '../../../src/renderer/core/conversation';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import { setConversationHooks, useConversations } from '../../../src/renderer/client/composables/useConversations';
import { useMainTranscript } from '../../../src/renderer/client/composables/useMainTranscript';
import { promptStore } from '../../../src/renderer/client/stores/prompt';
import { sessionsStore } from '../../../src/renderer/client/stores/sessions';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';

const AT = '2026-01-01T00:00:00.000Z';
const SID = 's1';

function bubble(id: string, promptId: string): AppMessage {
  return {
    id,
    sessionId: SID,
    role: 'user',
    content: [{ type: 'text', text: id }],
    createdAt: AT,
    metadata: { 'kimiWeb.promptId': promptId },
  } as AppMessage;
}

function endedTurn(promptId: string): ConversationTurn {
  return {
    turn_id: `turn-${promptId}`,
    ordinal: 0,
    turn_number: 1,
    kind: 'agent',
    status: 'ended',
    outcome: 'completed',
    started_at: AT,
    steps: [],
    items: [
      {
        type: 'user_message',
        item_id: `item-${promptId}`,
        status: 'ended',
        outcome: 'completed',
        created_at: AT,
        placement: 'opener',
        prompt_ids: [promptId],
        origin: { kind: 'user' },
        text: promptId,
        attachments: [],
        skills: [],
      },
    ],
  };
}

beforeEach(() => {
  initClientApi(createFakeKimiWebApi({}));
});

afterEach(() => {
  useConversations().mainConversations.forget(SID);
  promptStore().clearOptimisticMessages(SID);
  promptStore().releaseHeldFirstPrompt(SID);
  sessionsStore().setActiveSessionId(undefined);
  setConversationHooks(null);
  resetClientApi();
});

describe('useMainTranscript', () => {
  it('shows nothing until the open session has a loaded conversation', () => {
    const { turns } = useMainTranscript();
    expect(turns.value).toEqual([]);

    sessionsStore().setActiveSessionId(SID);
    expect(turns.value).toEqual([]);
  });

  it('appends the held first prompt and unechoed prompts after the projected transcript', () => {
    setConversationHooks({ connection: () => null });
    sessionsStore().setActiveSessionId(SID);
    const { mainConversations } = useConversations();
    mainConversations.activate(SID, 'main');
    mainConversations.handleFrame(SID, 'main', { type: 'turns', turns: [endedTurn('p1')], has_more: false });
    promptStore().holdFirstPrompt(SID, bubble('held', 'p0'));
    promptStore().setOptimisticMessages(SID, [bubble('echoed', 'p1'), bubble('pending', 'p2')]);
    const { turns } = useMainTranscript();

    const ids = turns.value.map((turn) => turn.id);
    const pending = turns.value.slice(-2);

    expect(ids).not.toContain('echoed');
    expect(pending.map((turn) => [turn.id, turn.role])).toEqual([['held', 'user'], ['pending', 'user']]);
    expect(pending[1]!.no).toBe(pending[0]!.no + 1);
    expect(useMainTranscript().turns).toBe(turns);
  });
});

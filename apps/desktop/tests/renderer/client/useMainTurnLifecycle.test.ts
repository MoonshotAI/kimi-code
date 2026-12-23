import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ref } from 'vue';

import type { CompactionItem, ConversationTurn } from '../../../src/renderer/core/conversation';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import type { ConversationEntry } from '../../../src/renderer/client/composables/useConversations';
import { useMainTurnLifecycle } from '../../../src/renderer/client/composables/useMainTurnLifecycle';
import { promptStore } from '../../../src/renderer/client/stores/prompt';
import { sessionsStore } from '../../../src/renderer/client/stores/sessions';
import { sessionViewsStore } from '../../../src/renderer/client/stores/sessionViews';
import { warningsStore } from '../../../src/renderer/client/stores/warnings';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';
import { appSession } from '../../../src/renderer/client/testing/worktreeFixtures';

const SID = 's1';
const AT = '2026-01-01T00:00:00.000Z';

function agentTurn(ordinal: number, status: 'running' | 'ended', items: ConversationTurn['items'] = []): ConversationTurn {
  return {
    turn_id: `t${ordinal}`,
    ordinal,
    kind: 'agent',
    status,
    ...(status === 'ended' ? { outcome: 'completed' as const, ended_at: AT } : {}),
    started_at: AT,
    steps: [],
    items,
  };
}

function failedCompaction(itemId: string): CompactionItem {
  return {
    item_id: itemId,
    type: 'system',
    kind: 'compaction',
    trigger: 'manual',
    status: 'ended',
    error: { code: 'compaction_failed', message: 'boom' },
  } as unknown as CompactionItem;
}

function mainEntry(turns: ConversationTurn[]): { entry: ConversationEntry; view: { turns: ConversationTurn[] } } {
  const view = { turns, hasMore: false };
  return { entry: { sessionId: SID, agentId: 'main', version: ref(0), loaded: true, view } as unknown as ConversationEntry, view };
}

beforeEach(() => {
  initClientApi(createFakeKimiWebApi());
  sessionsStore().setSessions([appSession({ id: SID, title: 'Background work' })]);
});

afterEach(() => {
  const { forgetMainTurnState } = useMainTurnLifecycle();
  forgetMainTurnState(SID);
  promptStore().noteCompactionSettled(SID);
  warningsStore().setWarnings([]);
  sessionViewsStore().clearUnread(SID);
  sessionsStore().setSessions([]);
  resetClientApi();
});

describe('useMainTurnLifecycle', () => {
  it('returns one shared instance', () => {
    expect(useMainTurnLifecycle()).toBe(useMainTurnLifecycle());
  });

  it('reports the error after a failed compaction as a compaction failure instead of a cancellation note', () => {
    const { mainConversationHooks } = useMainTurnLifecycle();
    const { entry, view } = mainEntry([agentTurn(0, 'ended')]);
    mainConversationHooks.onPage?.(entry, [], true);
    promptStore().noteCompactionStarted(SID);

    const item = failedCompaction('c1');
    view.turns = [agentTurn(0, 'ended', [item])];
    mainConversationHooks.onItem?.(entry, item);
    expect(promptStore().hasUnsettledCompaction(SID)).toBe(false);

    mainConversationHooks.onNotice?.(entry, { level: 'warning', code: 'compaction.cancelled', title: 'cancelled' });
    expect(warningsStore().warnings).toHaveLength(0);

    mainConversationHooks.onNotice?.(entry, { level: 'error', code: 'provider.error', title: 'boom' });
    expect(warningsStore().warnings).toEqual([expect.objectContaining({ title: 'warnings.agentError.compactionFailed' })]);
  });

  it('forgets a pending compaction failure with the rest of the session state', () => {
    const { mainConversationHooks, forgetMainTurnState } = useMainTurnLifecycle();
    const item = failedCompaction('c2');
    const { entry, view } = mainEntry([agentTurn(0, 'ended')]);
    mainConversationHooks.onPage?.(entry, [], true);
    view.turns = [agentTurn(0, 'ended', [item])];
    mainConversationHooks.onItem?.(entry, item);

    forgetMainTurnState(SID);
    mainConversationHooks.onNotice?.(entry, { level: 'warning', code: 'compaction.cancelled', title: 'cancelled' });

    expect(warningsStore().warnings).toEqual([expect.objectContaining({ title: 'warnings.noteLabel', message: 'cancelled' })]);
  });

  it('settles a turn that ended after it was seen running and marks the background session unread', () => {
    const { mainConversationHooks } = useMainTurnLifecycle();
    const { entry } = mainEntry([]);

    mainConversationHooks.onTurnStarted?.(entry, agentTurn(0, 'running'));
    mainConversationHooks.onTurnEnded?.(entry, agentTurn(0, 'ended'));

    expect(sessionViewsStore().unreadBySession[SID]).toBe(true);
  });
});

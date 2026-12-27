import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ref } from 'vue';

import type { CompactionItem, ConversationOrigin, ConversationTurn, UserMessageItem } from '../../../src/renderer/core/conversation';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import type { ConversationEntry } from '../../../src/renderer/client/composables/useConversations';
import { useMainTurnLifecycle } from '../../../src/renderer/client/composables/useMainTurnLifecycle';
import { authStore } from '../../../src/renderer/client/stores/auth';
import { modelsStore } from '../../../src/renderer/client/stores/models';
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

  it.each([
    { origin: { kind: 'user' }, clears: true },
    { origin: { kind: 'skill', name: 'commit' }, clears: true },
    { origin: { kind: 'plugin_command', plugin_id: 'demo', command: 'deploy' }, clears: true },
    { origin: { kind: 'cron', job_id: 'j1', schedule: '* * * * *', recurring: true, coalesced_count: 1, stale: false }, clears: false },
    { origin: { kind: 'goal' }, clears: false },
    { origin: { kind: 'retry' }, clears: false },
  ] as const)('clears unread on a $origin.kind user message: $clears', ({ origin, clears }) => {
    const { mainConversationHooks } = useMainTurnLifecycle();
    const { entry } = mainEntry([]);
    sessionViewsStore().markUnread(SID);
    sessionViewsStore().markManualUnread(SID);
    const item = {
      item_id: 'u1',
      type: 'user_message',
      prompt_ids: ['p1'],
      placement: 'opener',
      origin: origin as ConversationOrigin,
      text: 'hello',
      attachments: [],
      skills: [],
      status: 'completed',
      created_at: AT,
    } as unknown as UserMessageItem;

    mainConversationHooks.onItem?.(entry, item);

    expect(sessionViewsStore().unreadBySession[SID] ?? false).toBe(!clears);
  });

  it('keeps manual unread when an automated cron turn finishes or is cancelled in the background', () => {
    const { mainConversationHooks } = useMainTurnLifecycle();
    const { entry } = mainEntry([]);
    sessionViewsStore().markManualUnread(SID);

    mainConversationHooks.onTurnStarted?.(entry, agentTurn(0, 'running'));
    mainConversationHooks.onTurnEnded?.(entry, { ...agentTurn(0, 'ended'), outcome: 'interrupted' });

    expect(sessionViewsStore().unreadBySession[SID]).toBe(true);
  });
});

describe('a reply refused because the company seat is gone', () => {
  const REMOVED = 'REASON_BUSINESS_MEMBER_REMOVED';
  const noticeOf = (detail?: string) => ({
    level: 'error' as const, code: 'compaction.unable', title: 'Refused', ...(detail === undefined ? {} : { detail }),
  });
  const detailOf = (providerErrorCode: unknown) => JSON.stringify({ details: { providerErrorCode } });
  const failedTurn = (code: string) => ({ ...agentTurn(0, 'ended'), outcome: 'failed', error: { code: 'provider.error', message: 'Refused', provider_error_code: code } }) as ConversationTurn;
  const logout = vi.fn(async () => ({ loggedOut: true }));

  function startSession(over: { hostId?: string; model?: string }): ConversationEntry {
    logout.mockClear();
    initClientApi(createFakeKimiWebApi({
      getAuth: async () => ({ modelsReady: true, providersCount: 1, managedProvider: null }),
      logout,
    } as never));
    authStore().managedProviderStatus = 'authenticated';
    modelsStore().setModels([
      { id: 'kimi/k3', provider: 'managed:kimi-code', model: 'k3', displayName: 'K3', maxContextSize: 1000 },
      { id: 'own/m1', provider: 'own', model: 'm1', displayName: 'M1', maxContextSize: 1000 },
    ] as never);
    sessionsStore().setSessions([{ ...appSession({ id: SID, title: 'Work' }), model: 'kimi/k3', ...over }]);
    return mainEntry([]).entry;
  }

  afterEach(() => {
    authStore().resetAuth();
    modelsStore().setModels([]);
  });

  it.each([
    { name: 'the main reply', act: (entry: ConversationEntry) => {
      const { mainConversationHooks } = useMainTurnLifecycle();
      mainConversationHooks.onTurnStarted?.(entry, agentTurn(0, 'running'));
      mainConversationHooks.onTurnEnded?.(entry, failedTurn('REASON_BUSINESS_MEMBER_DISABLED'));
    } },
    { name: 'a notice in the session', act: (entry: ConversationEntry) => useMainTurnLifecycle().mainConversationHooks.onNotice?.(entry, noticeOf(detailOf(REMOVED))) },
    { name: 'a side chat reply', act: (entry: ConversationEntry) => useMainTurnLifecycle().auxiliaryConversationHooks.onTurnEnded?.(entry, failedTurn(REMOVED)) },
    { name: 'a side chat notice', act: (entry: ConversationEntry) => useMainTurnLifecycle().auxiliaryConversationHooks.onNotice?.(entry, noticeOf(detailOf(REMOVED))) },
  ])('signs the account out when $name reports it', async ({ act }) => {
    const entry = startSession({});
    act(entry);
    expect(authStore().businessMembershipRevokedOpen).toBe(true);
    expect(authStore().signedIn).toBe(false);
    await vi.waitFor(() => expect(logout.mock.calls).toEqual([[{ reason: 'revoked' }]]));
    expect(warningsStore().warnings.map((warning) => warning.message)).not.toContain('Refused');
  });

  it.each([
    { name: 'a session on another machine', over: { hostId: 'dev' }, detail: detailOf(REMOVED) },
    { name: 'a model of the user\'s own provider', over: { model: 'own/m1' }, detail: detailOf(REMOVED) },
    { name: 'another reason', over: {}, detail: detailOf('REASON_QUOTA') },
    { name: 'a reason that is no text', over: {}, detail: detailOf(7) },
    { name: 'details without a reason', over: {}, detail: JSON.stringify({ details: null }) },
    { name: 'details that are no object', over: {}, detail: '3' },
    { name: 'damaged details', over: {}, detail: '{"details":' },
    { name: 'no details', over: {}, detail: undefined },
  ])('keeps the account signed in and shows the error for $name', ({ over, detail }) => {
    const entry = startSession(over);
    const { mainConversationHooks, auxiliaryConversationHooks } = useMainTurnLifecycle();
    auxiliaryConversationHooks.onNotice?.(entry, noticeOf(detail));
    auxiliaryConversationHooks.onTurnEnded?.(entry, failedTurn(over.hostId === undefined && over.model === undefined ? 'REASON_QUOTA' : REMOVED));
    mainConversationHooks.onNotice?.(entry, noticeOf(detail));
    expect(authStore().signedIn).toBe(true);
    expect(authStore().businessMembershipRevokedOpen).toBe(false);
    expect(logout).not.toHaveBeenCalled();
    expect(warningsStore().warnings).toEqual([expect.objectContaining({ severity: 'error', message: 'Refused' })]);
  });
});

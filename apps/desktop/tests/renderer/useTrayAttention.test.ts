import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { computed, effectScope, nextTick, ref } from 'vue';

import {
  buildTrayAttention,
  createTrayAttentionReporter,
  createTrayLocaleSync,
  createTraySessionSelector,
  runWhenInitialized,
  useTrayAttention,
  type TrayAttentionCounts,
} from '../../src/renderer/composables/useTrayAttention';
import { initClientApi, resetClientApi } from '../../src/renderer/client/client';
import { approvalsStore, sessionsStore, sessionViewsStore } from '../../src/renderer/client/stores';
import { createFakeKimiWebApi } from '../../src/renderer/client/testing';
import { showOnlyWorkspace } from '../../src/renderer/client/testing/workspaceViews';
import { appSession } from '../../src/renderer/client/testing/worktreeFixtures';
import {
  sessionStatusEntry,
  type SessionDisplayStatusInput,
  type SessionPendingCounts,
} from '../../src/renderer/core/lib';
import { i18n } from '../../src/renderer/locale';

const ALL_VISIBLE = (...ids: string[]): ReadonlySet<string> => new Set(ids);

function row(
  id: string,
  title: string,
  over: Partial<Omit<SessionDisplayStatusInput, 'approvalCount' | 'questionCount'>> & {
    pending?: SessionPendingCounts;
    updatedAt?: string;
    archived?: boolean;
    projectId?: string;
  } = {},
) {
  const { pending, updatedAt, archived, projectId, ...statusInput } = over;
  return {
    id,
    title,
    ...sessionStatusEntry({ busy: false, unread: false, ...statusInput }, pending),
    ...(updatedAt === undefined ? {} : { updatedAt }),
    ...(archived === undefined ? {} : { archived }),
    ...(projectId === undefined ? {} : { projectId }),
  };
}

describe('buildTrayAttention', () => {
  it('returns zeros and no items for empty inputs', () => {
    expect(buildTrayAttention([], ALL_VISIBLE())).toEqual({
      unread: 0,
      approvals: 0,
      questions: 0,
      items: [],
      recentItems: [],
    });
  });

  it('lists each visible attention session once under its highest-priority status', () => {
    const result = buildTrayAttention(
      [
        row('s1', '正常运行中', { busy: true }),
        row('s2', '跑完了没看', { unread: true }),
        row('s3', '等着审批', { pending: { approvals: 2, questions: 0 } }),
        row('s4', '又未读又待回答', { unread: true, pending: { approvals: 0, questions: 1 } }),
      ],
      ALL_VISIBLE('s1', 's2', 's3', 's4'),
    );
    expect(result.items).toEqual([
      { sessionId: 's2', title: '跑完了没看', unread: true, approvals: 0, questions: 0 },
      { sessionId: 's3', title: '等着审批', unread: false, approvals: 2, questions: 0 },
      { sessionId: 's4', title: '又未读又待回答', unread: false, approvals: 0, questions: 1 },
    ]);
    expect(result.unread).toBe(1);
    expect(result.approvals).toBe(2);
    expect(result.questions).toBe(1);
  });

  it('ignores stale unread while a session is running, failed, or waiting for approval', () => {
    const result = buildTrayAttention(
      [
        row('running', '运行中带旧未读', { busy: true, unread: true }),
        row('running-approval', '运行中且待审批', {
          busy: true,
          unread: true,
          pending: { approvals: 1, questions: 0 },
        }),
        row('failed', '失败带旧未读', { lastTurnReason: 'failed', unread: true }),
        row('cancelled', '取消但手动未读', { lastTurnReason: 'cancelled', unread: true }),
      ],
      ALL_VISIBLE('running', 'running-approval', 'failed', 'cancelled'),
    );
    expect(result.unread).toBe(1);
    expect(result.approvals).toBe(1);
    expect(result.questions).toBe(0);
    expect(result.items).toEqual([
      {
        sessionId: 'running-approval',
        title: '运行中且待审批',
        unread: false,
        approvals: 1,
        questions: 0,
      },
      { sessionId: 'cancelled', title: '取消但手动未读', unread: true, approvals: 0, questions: 0 },
    ]);
    expect(result.recentItems.map((item) => item.sessionId)).toEqual(['running', 'failed']);
  });

  it('excludes sessions outside the visible set (removed workspace, side-chat children)', () => {
    const result = buildTrayAttention(
      [
        row('s1', '可见未读', { unread: true }),
        row('s2', '已移除工作区的未读会话', { unread: true }),
        row('s3', '已移除工作区的待审批会话', { pending: { approvals: 3, questions: 0 } }),
      ],
      ALL_VISIBLE('s1'),
    );
    expect(result.items.map((item) => item.sessionId)).toEqual(['s1']);
    expect(result.unread).toBe(1);
    expect(result.approvals).toBe(0);
  });

  it('falls back to the list-level pendingInteraction when details are not loaded', () => {
    const result = buildTrayAttention(
      [
        row('s1', '待审批(未加载详情)', { pendingInteraction: 'approval' }),
        row('s2', '待回答(未加载详情)', { pendingInteraction: 'question' }),
        row('s3', '无待办', { pendingInteraction: 'none' }),
        row('s4', '详情已加载', { pendingInteraction: 'question', pending: { approvals: 3, questions: 0 } }),
      ],
      ALL_VISIBLE('s1', 's2', 's3', 's4'),
    );
    expect(result.items).toEqual([
      { sessionId: 's1', title: '待审批(未加载详情)', unread: false, approvals: 1, questions: 0 },
      { sessionId: 's2', title: '待回答(未加载详情)', unread: false, approvals: 0, questions: 1 },
      { sessionId: 's4', title: '详情已加载', unread: false, approvals: 3, questions: 0 },
    ]);
    expect(result.approvals).toBe(4);
    expect(result.questions).toBe(1);
  });

  it('takes the 5 most recent non-archived visible sessions, excluding attention items', () => {
    const sessions = [7, 1, 6, 2, 5, 3, 4, 0].map((i) =>
      row(`s${i}`, `会话 ${i}`, { updatedAt: new Date(Date.UTC(2026, 11, 1 + i)).toISOString() }),
    );
    const allIds = sessions.map((s) => s.id);
    const result = buildTrayAttention(
      [
        { ...sessions[0]!, status: 'unread' as const },
        ...sessions.slice(1),
        { ...sessions[2]!, status: 'awaiting-approval' as const, approvals: 1 },
        row('archived', '已归档', { archived: true, updatedAt: new Date(Date.UTC(2026, 11, 20)).toISOString() }),
        row('hidden', '不可见', { updatedAt: new Date(Date.UTC(2026, 11, 21)).toISOString() }),
      ],
      new Set([...allIds, 'archived']),
      new Map(allIds.map((id) => [id, `项目-${id}`])),
    );
    expect(result.recentItems).toEqual([5, 4, 3, 2, 1].map((i) => ({
      sessionId: `s${i}`,
      title: `会话 ${i}`,
      workspaceName: `项目-s${i}`,
      updatedAt: new Date(Date.UTC(2026, 11, 1 + i)).toISOString(),
    })));
  });
  it('keeps Tower Project chats out of the recents but still counts and lists them when they wait on the user', () => {
    const at = (day: number) => new Date(Date.UTC(2026, 11, day)).toISOString();
    const result = buildTrayAttention(
      [
        row('tower-idle', 'Atlas extra chat', { projectId: 'atlas-reader', updatedAt: at(9) }),
        { ...row('tower-asks', 'Atlas question', { projectId: 'atlas-reader', updatedAt: at(8) }), status: 'awaiting-question' as const, questions: 1 },
        row('plain', 'Reading list cleanup', { updatedAt: at(7) }),
      ],
      ALL_VISIBLE('tower-idle', 'tower-asks', 'plain'),
    );
    expect(result.recentItems.map((item) => item.sessionId)).toEqual(['plain']);
    expect(result.items.map((item) => item.sessionId)).toEqual(['tower-asks']);
    expect(result.questions).toBe(1);
  });
});

describe('createTrayAttentionReporter', () => {
  it('is a no-op without the bridge (web fallback)', async () => {
    const unread = ref(false);
    const stop = createTrayAttentionReporter(
      undefined,
      computed(() => buildTrayAttention([row('s1', '会话一', { unread: unread.value })], ALL_VISIBLE('s1'))),
    );
    unread.value = true;
    await nextTick();
    expect(() => stop()).not.toThrow();
  });

  it('pushes the current totals immediately, then on every change', async () => {
    const sessions = ref([row('s1', '会话一', { unread: true })]);
    const bridge = { setTrayAttention: vi.fn() };
    createTrayAttentionReporter(
      bridge,
      computed(() => buildTrayAttention(sessions.value, ALL_VISIBLE('s1'))),
    );

    expect(bridge.setTrayAttention).toHaveBeenCalledTimes(1);
    expect(bridge.setTrayAttention).toHaveBeenLastCalledWith({
      unread: 1,
      approvals: 0,
      questions: 0,
      items: [{ sessionId: 's1', title: '会话一', unread: true, approvals: 0, questions: 0 }],
      recentItems: [],
    });

    sessions.value = [row('s1', '会话一', { unread: true, busy: true })];
    await nextTick();
    expect(bridge.setTrayAttention).toHaveBeenLastCalledWith({
      unread: 0,
      approvals: 0,
      questions: 0,
      items: [],
      recentItems: [{ sessionId: 's1', title: '会话一', workspaceName: '', updatedAt: '' }],
    });
  });

  it('stops pushing after the stop handle runs', async () => {
    const unread = ref(false);
    const bridge = { setTrayAttention: vi.fn() };
    const stop = createTrayAttentionReporter(
      bridge,
      computed(() => buildTrayAttention([row('s1', '会话一', { unread: unread.value })], ALL_VISIBLE('s1'))),
    );
    expect(bridge.setTrayAttention).toHaveBeenCalledTimes(1);

    stop();
    unread.value = true;
    await nextTick();
    expect(bridge.setTrayAttention).toHaveBeenCalledTimes(1);
  });

  it('does not re-push when a relative-time tick leaves raw session timestamps unchanged', async () => {
    const tick = ref(0);
    const bridge = { setTrayAttention: vi.fn() };
    createTrayAttentionReporter(
      bridge,
      computed(() => {
        const relativeLabel = tick.value === 0 ? '刚刚' : '1m';
        void relativeLabel;
        return buildTrayAttention(
          [
            row('s1', '未读会话', { unread: true, updatedAt: '2026-12-13T10:00:00.000Z' }),
            row('s2', '最近会话', { updatedAt: '2026-12-13T09:00:00.000Z' }),
          ],
          ALL_VISIBLE('s1', 's2'),
        );
      }),
    );
    expect(bridge.setTrayAttention).toHaveBeenCalledTimes(1);

    tick.value += 1;
    await nextTick();
    expect(bridge.setTrayAttention).toHaveBeenCalledTimes(1);
  });

  it('never pushes null (client state not loaded): last-known tray state survives boot', async () => {
    const ready = ref(false);
    const bridge = { setTrayAttention: vi.fn() };
    createTrayAttentionReporter(
      bridge,
      computed<TrayAttentionCounts | null>(() =>
        ready.value
          ? buildTrayAttention([row('s1', '会话一', { unread: true })], ALL_VISIBLE('s1'))
          : null,
      ),
    );
    expect(bridge.setTrayAttention).not.toHaveBeenCalled();

    ready.value = true;
    await nextTick();
    expect(bridge.setTrayAttention).toHaveBeenCalledTimes(1);
    expect(bridge.setTrayAttention).toHaveBeenLastCalledWith(
      expect.objectContaining({ unread: 1 }),
    );
  });
});

describe('runWhenInitialized', () => {
  it('runs immediately when the client is already initialized', () => {
    const fn = vi.fn();
    runWhenInitialized(ref(true), fn);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('defers until the first load settles, then runs exactly once', async () => {
    const initialized = ref(false);
    const first = vi.fn();
    const second = vi.fn();
    runWhenInitialized(initialized, first);

    await nextTick();
    expect(first).not.toHaveBeenCalled();

    initialized.value = true;
    await nextTick();
    expect(first).toHaveBeenCalledTimes(1);

    initialized.value = false;
    runWhenInitialized(initialized, second);
    initialized.value = true;
    await nextTick();
    expect(second).toHaveBeenCalledTimes(1);
    expect(first).toHaveBeenCalledTimes(1);
  });

  it('cancels a deferred callback when the returned stop handle is called', async () => {
    const initialized = ref(false);
    const fn = vi.fn();
    const stop = runWhenInitialized(initialized, fn);
    stop();

    initialized.value = true;
    await nextTick();
    expect(fn).not.toHaveBeenCalled();
  });
});

describe('createTrayLocaleSync', () => {
  it('is a no-op without the bridge (web fallback)', () => {
    const stop = createTrayLocaleSync(undefined, ref('zh'));
    expect(() => stop()).not.toThrow();
  });

  it('pushes the mapped locale immediately and on change', async () => {
    const locale = ref('zh');
    const bridge = { setLocale: vi.fn() };
    const stop = createTrayLocaleSync(bridge, locale);
    expect(bridge.setLocale).toHaveBeenCalledTimes(1);
    expect(bridge.setLocale).toHaveBeenLastCalledWith('zh');

    locale.value = 'en';
    await nextTick();
    expect(bridge.setLocale).toHaveBeenLastCalledWith('en');

    locale.value = 'fr';
    await nextTick();
    expect(bridge.setLocale).toHaveBeenLastCalledWith('en');

    stop();
    locale.value = 'zh';
    await nextTick();
    expect(bridge.setLocale).toHaveBeenCalledTimes(3);
  });
});

describe('createTraySessionSelector', () => {
  it('is a no-op without the bridge (web fallback)', () => {
    const open = vi.fn();
    const stop = createTraySessionSelector(undefined, open);
    expect(() => stop()).not.toThrow();
    expect(open).not.toHaveBeenCalled();
  });

  it('routes tray clicks to the session opener until unsubscribed', () => {
    const listeners = new Set<(sessionId: string) => void>();
    const bridge = {
      onTraySelectSession: vi.fn((cb: (sessionId: string) => void) => {
        listeners.add(cb);
        return () => listeners.delete(cb);
      }),
    };
    const open = vi.fn();
    const stop = createTraySessionSelector(bridge, open);
    expect(bridge.onTraySelectSession).toHaveBeenCalledOnce();

    listeners.forEach((cb) => cb('s1'));
    expect(open).toHaveBeenCalledWith('s1');

    stop();
    listeners.forEach((cb) => cb('s2'));
    expect(open).toHaveBeenCalledTimes(1);
  });
});

describe('tray menu of the desktop app', () => {
  let scope = effectScope();

  beforeEach(() => {
    scope = effectScope();
  });

  afterEach(() => {
    scope.stop();
    sessionViewsStore().clearUnread('unread');
    sessionViewsStore().clearUnread('side');
    sessionsStore().setSessions([]);
    showOnlyWorkspace(null);
    resetClientApi();
    i18n.global.locale.value = 'en';
    vi.unstubAllGlobals();
  });

  it('lists what needs attention once the sessions are loaded, and opens the picked session', async () => {
    let pick!: (sessionId: string) => void;
    const setTrayAttention = vi.fn();
    const setLocale = vi.fn();
    vi.stubGlobal('window', { kimiDesktop: { setTrayAttention, setLocale, onTraySelectSession: (run: typeof pick) => { pick = run; return () => {}; } } });
    initClientApi(createFakeKimiWebApi());
    showOnlyWorkspace('ws', { name: 'acme-app' });
    sessionsStore().setSessions([
      appSession({ id: 'read', title: 'Read', workspaceId: 'ws' }),
      appSession({ id: 'unread', title: 'Unread', workspaceId: 'ws' }),
      appSession({ id: 'side', title: 'Side question', workspaceId: 'ws', parentSessionId: 'read' }),
    ]);
    sessionViewsStore().markUnread('unread');
    sessionViewsStore().markUnread('side');
    const initialized = ref(false);
    const selectSession = vi.fn().mockRejectedValueOnce(new Error('deleted')).mockResolvedValue(undefined);
    scope.run(() => useTrayAttention({
      initialized,
      selectSession,
    }));
    expect(setTrayAttention).not.toHaveBeenCalled();
    pick('unread');
    expect(selectSession).not.toHaveBeenCalled();

    initialized.value = true;
    await nextTick();
    expect(selectSession).toHaveBeenCalledExactlyOnceWith('unread', { source: 'tray' });
    expect(setTrayAttention).toHaveBeenCalledTimes(1);
    expect(setTrayAttention.mock.calls[0]![0]).toMatchObject({
      unread: 1,
      items: [{ sessionId: 'unread', title: 'Unread', unread: true }],
      recentItems: [{ sessionId: 'read', title: 'Read', workspaceName: 'acme-app' }],
    });
    pick('read');
    expect(selectSession).toHaveBeenLastCalledWith('read', { source: 'tray' });

    i18n.global.locale.value = 'zh';
    await nextTick();
    expect(setLocale.mock.calls).toEqual([['en'], ['zh']]);
  });

  it('drops stale unread from the badge as soon as the session starts running again', async () => {
    const setTrayAttention = vi.fn();
    vi.stubGlobal('window', {
      kimiDesktop: { setTrayAttention, setLocale: vi.fn(), onTraySelectSession: () => () => {} },
    });
    initClientApi(createFakeKimiWebApi());
    showOnlyWorkspace('ws', { name: 'acme-app' });
    sessionsStore().setSessions([appSession({ id: 'live', title: 'Live', workspaceId: 'ws' })]);
    sessionViewsStore().markUnread('live');
    scope.run(() => useTrayAttention({ initialized: ref(true), selectSession: vi.fn() }));
    expect(setTrayAttention).toHaveBeenLastCalledWith(expect.objectContaining({ unread: 1 }));

    sessionsStore().updateSession('live', (s) => ({ ...s, mainTurnActive: true }));
    await nextTick();
    expect(setTrayAttention).toHaveBeenLastCalledWith(
      expect.objectContaining({ unread: 0, approvals: 0, questions: 0, items: [] }),
    );
    sessionViewsStore().clearUnread('live');
  });

  it('ignores leftover unread and approval records for deleted or unknown sessions', async () => {
    const setTrayAttention = vi.fn();
    vi.stubGlobal('window', {
      kimiDesktop: { setTrayAttention, setLocale: vi.fn(), onTraySelectSession: () => () => {} },
    });
    initClientApi(createFakeKimiWebApi());
    showOnlyWorkspace('ws', { name: 'acme-app' });
    sessionsStore().setSessions([
      appSession({ id: 'deleted', title: 'Deleted', workspaceId: 'ws' }),
      appSession({ id: 'alive', title: 'Alive', workspaceId: 'ws' }),
    ]);
    sessionViewsStore().markUnread('deleted');
    sessionViewsStore().markManualUnread('ghost');
    approvalsStore().setSessionApprovals('deleted', [{ approvalId: 'a-del' } as never]);
    approvalsStore().setSessionQuestions('ghost', [{ questionId: 'q-ghost' } as never]);
    scope.run(() => useTrayAttention({ initialized: ref(true), selectSession: vi.fn() }));
    await nextTick();

    sessionsStore().setSessions([appSession({ id: 'alive', title: 'Alive', workspaceId: 'ws' })]);
    await nextTick();

    expect(setTrayAttention).toHaveBeenLastCalledWith(
      expect.objectContaining({
        unread: 0,
        approvals: 0,
        questions: 0,
        items: [],
        recentItems: [
          { sessionId: 'alive', title: 'Alive', workspaceName: 'acme-app', updatedAt: expect.any(String) },
        ],
      }),
    );
    sessionViewsStore().clearUnread('deleted');
    sessionViewsStore().clearUnread('ghost');
    approvalsStore().$resetSession('deleted');
    approvalsStore().$resetSession('ghost');
  });

  it('stays out of the way in a desktop app without a tray', () => {
    const setTrayAttention = vi.fn();
    vi.stubGlobal('window', { kimiDesktop: { setTrayAttention } });
    scope.run(() => useTrayAttention({
      initialized: ref(true), selectSession: vi.fn(),
    }));
    expect(setTrayAttention).not.toHaveBeenCalled();
  });
});

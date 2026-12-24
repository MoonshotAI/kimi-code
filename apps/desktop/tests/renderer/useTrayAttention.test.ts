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
import { sessionsStore, sessionViewsStore } from '../../src/renderer/client/stores';
import { createFakeKimiWebApi } from '../../src/renderer/client/testing';
import { showOnlyWorkspace } from '../../src/renderer/client/testing/workspaceViews';
import { appSession } from '../../src/renderer/client/testing/worktreeFixtures';
import { i18n } from '../../src/renderer/locale';

const ALL_VISIBLE = (...ids: string[]): ReadonlySet<string> => new Set(ids);

describe('buildTrayAttention', () => {
  it('returns zeros and no items for empty inputs', () => {
    expect(buildTrayAttention([], ALL_VISIBLE(), {}, {})).toEqual({
      unread: 0,
      approvals: 0,
      questions: 0,
      items: [],
      recentItems: [],
    });
  });

  it('lists every visible session that is unread OR has pending items, in session order', () => {
    const result = buildTrayAttention(
      [
        { id: 's1', title: '正常运行中' },
        { id: 's2', title: '跑完了没看' },
        { id: 's3', title: '等着审批' },
        { id: 's4', title: '又未读又待回答' },
      ],
      ALL_VISIBLE('s1', 's2', 's3', 's4'),
      { s2: true, s4: true },
      { s3: { approvals: 2, questions: 0 }, s4: { approvals: 0, questions: 1 } },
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

  it('omits unread for busy or failed sessions while keeping pending interactions on busy sessions', () => {
    const result = buildTrayAttention(
      [
        { id: 's1', title: '正在运行但带旧未读', busy: true },
        { id: 's2', title: '正在运行且待批准', busy: true },
        { id: 's3', title: '上一轮失败且带旧未读', lastTurnReason: 'failed' },
        { id: 's4', title: '上一轮取消但手动未读', lastTurnReason: 'cancelled' },
      ],
      ALL_VISIBLE('s1', 's2', 's3', 's4'),
      { s1: true, s2: true, s3: true, s4: true },
      { s2: { approvals: 1, questions: 0 } },
    );
    expect(result.items).toEqual([
      { sessionId: 's2', title: '正在运行且待批准', unread: false, approvals: 1, questions: 0 },
      { sessionId: 's4', title: '上一轮取消但手动未读', unread: true, approvals: 0, questions: 0 },
    ]);
    expect(result.unread).toBe(1);
    expect(result.approvals).toBe(1);
    expect(result.questions).toBe(0);
  });

  it('excludes sessions outside the visible set (removed workspace, side-chat children)', () => {
    const result = buildTrayAttention(
      [
        { id: 's1', title: '可见未读' },
        { id: 's2', title: '已移除工作区的未读会话' },
        { id: 's3', title: '已移除工作区的待审批会话' },
      ],
      ALL_VISIBLE('s1'),
      { s1: true, s2: true },
      { s3: { approvals: 3, questions: 0 } },
    );
    expect(result.items.map((item) => item.sessionId)).toEqual(['s1']);
    expect(result.unread).toBe(1);
    expect(result.approvals).toBe(0);
  });

  it('ignores unread/pending flags for sessions that no longer exist (stale leftovers)', () => {
    const result = buildTrayAttention(
      [{ id: 's1', title: '还在' }],
      ALL_VISIBLE('s1'),
      { ghost: true, s1: false },
      { ghost: { approvals: 2, questions: 1 } },
    );
    expect(result.unread).toBe(0);
    expect(result.approvals).toBe(0);
    expect(result.questions).toBe(0);
    expect(result.items).toEqual([]);
  });

  it('falls back to the list-level pendingInteraction when details are not loaded', () => {
    const result = buildTrayAttention(
      [
        { id: 's1', title: '待审批(未加载详情)', pendingInteraction: 'approval' },
        { id: 's2', title: '待回答(未加载详情)', pendingInteraction: 'question' },
        { id: 's3', title: '无待办', pendingInteraction: 'none' },
        { id: 's4', title: '详情已加载', pendingInteraction: 'approval' },
      ],
      ALL_VISIBLE('s1', 's2', 's3', 's4'),
      {},
      { s4: { approvals: 3, questions: 0 } },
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
    const sessions = [7, 1, 6, 2, 5, 3, 4, 0].map((i) => ({
      id: `s${i}`,
      title: `会话 ${i}`,
      updatedAt: new Date(Date.UTC(2026, 11, 1 + i)).toISOString(),
    }));
    const allIds = sessions.map((s) => s.id);
    const result = buildTrayAttention(
      [
        ...sessions,
        { id: 'archived', title: '已归档', updatedAt: new Date(Date.UTC(2026, 11, 20)).toISOString(), archived: true },
        { id: 'hidden', title: '不可见', updatedAt: new Date(Date.UTC(2026, 11, 21)).toISOString() },
      ],
      new Set([...allIds, 'archived']),
      { s7: true },
      { s6: { approvals: 1, questions: 0 } },
      new Map(allIds.map((id) => [id, `项目-${id}`])),
    );
    expect(result.recentItems).toEqual([5, 4, 3, 2, 1].map((i) => ({
      sessionId: `s${i}`,
      title: `会话 ${i}`,
      workspaceName: `项目-s${i}`,
      updatedAt: new Date(Date.UTC(2026, 11, 1 + i)).toISOString(),
    })));
  });
});

describe('createTrayAttentionReporter', () => {
  it('is a no-op without the bridge (web fallback)', async () => {
    const unread = ref<Record<string, boolean>>({ s1: true });
    const stop = createTrayAttentionReporter(
      undefined,
      computed(() => buildTrayAttention([], ALL_VISIBLE(), unread.value, {})),
    );
    unread.value = { s1: true, s2: true };
    await nextTick();
    expect(() => stop()).not.toThrow();
  });

  it('pushes the current totals immediately, then on every change', async () => {
    const sessions = ref([{ id: 's1', title: '会话一' }]);
    const unread = ref<Record<string, boolean>>({ s1: true });
    const pending = ref<Record<string, { approvals: number; questions: number }>>({});
    const bridge = { setTrayAttention: vi.fn() };
    createTrayAttentionReporter(
      bridge,
      computed(() => buildTrayAttention(sessions.value, ALL_VISIBLE('s1'), unread.value, pending.value)),
    );

    expect(bridge.setTrayAttention).toHaveBeenCalledTimes(1);
    expect(bridge.setTrayAttention).toHaveBeenLastCalledWith({
      unread: 1,
      approvals: 0,
      questions: 0,
      items: [{ sessionId: 's1', title: '会话一', unread: true, approvals: 0, questions: 0 }],
      recentItems: [],
    });

    unread.value = { s1: true, s2: true };
    pending.value = { s3: { approvals: 2, questions: 1 } };
    await nextTick();
    expect(bridge.setTrayAttention).toHaveBeenLastCalledWith({
      unread: 1,
      approvals: 0,
      questions: 0,
      items: [{ sessionId: 's1', title: '会话一', unread: true, approvals: 0, questions: 0 }],
      recentItems: [],
    });

    unread.value = {};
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
    const unread = ref<Record<string, boolean>>({});
    const bridge = { setTrayAttention: vi.fn() };
    const stop = createTrayAttentionReporter(
      bridge,
      computed(() => buildTrayAttention([], ALL_VISIBLE(), unread.value, {})),
    );
    expect(bridge.setTrayAttention).toHaveBeenCalledTimes(1);

    stop();
    unread.value = { s1: true };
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
            { id: 's1', title: '未读会话', updatedAt: '2026-12-13T10:00:00.000Z' },
            { id: 's2', title: '最近会话', updatedAt: '2026-12-13T09:00:00.000Z' },
          ],
          ALL_VISIBLE('s1', 's2'),
          { s1: true },
          {},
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
          ? buildTrayAttention([{ id: 's1', title: '会话一' }], ALL_VISIBLE('s1'), { s1: true }, {})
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

  it('stays out of the way in a desktop app without a tray', () => {
    const setTrayAttention = vi.fn();
    vi.stubGlobal('window', { kimiDesktop: { setTrayAttention } });
    scope.run(() => useTrayAttention({
      initialized: ref(true), selectSession: vi.fn(),
    }));
    expect(setTrayAttention).not.toHaveBeenCalled();
  });
});

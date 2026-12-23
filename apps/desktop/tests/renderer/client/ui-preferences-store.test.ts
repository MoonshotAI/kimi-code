// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyUiPreferenceOp, type UiPreferenceOperation } from '@moonshot-ai/kimi-code-product/ui-preferences';
import { DaemonApiError, DaemonNetworkError } from '../../../src/renderer/core/api';
import {
  loadPinnedOrder,
  loadRunningSendMode,
  loadSidebarViewMode,
  loadWorkspaceRecencyFloor,
  savePinnedOrder,
  savePinnedSessions,
  saveRunningSendMode,
  saveWorkspaceRecencyFloor,
  STORAGE_KEYS,
  UI_PREFERENCE_KEYS,
  uiPreferences,
} from '../../../src/renderer/core/lib';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';
import { sessionsStore } from '../../../src/renderer/client/stores/sessions';
import { setUiPreferencesHooks, uiPreferencesStore } from '../../../src/renderer/client/stores/uiPreferences';

const SERVER = 'http://127.0.0.1:58627';
const PINNED = UI_PREFERENCE_KEYS.sidebarPinnedSessions;

function fakeServer(initial: Record<string, unknown> = {}) {
  const state = { revision: 0, values: { ...initial } };
  const api = {
    getUiPreferences: vi.fn(async () => ({ revision: state.revision, values: { ...state.values } })),
    importUiPreferences: vi.fn(async (incoming: Record<string, unknown>) => {
      for (const [key, value] of Object.entries(incoming)) {
        if (!Object.hasOwn(state.values, key)) state.values[key] = value;
      }
      state.revision += 1;
      return { revision: state.revision, imported: Object.keys(incoming), skipped: [] };
    }),
    patchUiPreferences: vi.fn(async (ops: readonly UiPreferenceOperation[]) => {
      if (ops.length > 200) {
        throw new DaemonApiError({
          code: 40001,
          msg: 'ops: Too big: expected array to have <=200 items',
          requestId: 'req-ops-limit',
        });
      }
      const changed: Record<string, unknown> = {};
      for (const op of ops) {
        const applied = applyUiPreferenceOp(state.values[op.key], op);
        if (!applied.ok) continue;
        if (applied.value === undefined) {
          delete state.values[op.key];
          changed[op.key] = null;
        } else {
          state.values[op.key] = applied.value;
          changed[op.key] = applied.value;
        }
      }
      state.revision += 1;
      return { revision: state.revision, changed };
    }),
  };
  initClientApi(createFakeKimiWebApi(api as never));
  return { api, state };
}

const unreachable = (): DaemonNetworkError =>
  new DaemonNetworkError({
    message: 'offline',
    cause: null,
    method: 'PATCH',
    path: '/ui-preferences',
    url: `${SERVER}/api/v1/ui-preferences`,
    requestId: 'r',
    phase: 'fetch',
    timeoutMs: 0,
  });

beforeEach(() => {
  localStorage.clear();
  uiPreferences.bind(SERVER);
});

afterEach(() => {
  setUiPreferencesHooks(null);
  vi.useRealTimers();
  resetClientApi();
});

describe('UI preferences store', () => {
  it('imports what this browser kept locally once and then shows the server values', async () => {
    localStorage.setItem(STORAGE_KEYS.pinnedSessions, JSON.stringify(['s1']));
    localStorage.setItem(STORAGE_KEYS.sidebarViewMode, 'flat');
    const { api } = fakeServer({ [PINNED]: ['from-desktop'] });
    const sessions = sessionsStore();

    await uiPreferencesStore().refresh();
    await uiPreferencesStore().refresh();

    expect(api.importUiPreferences).toHaveBeenCalledTimes(1);
    expect(api.importUiPreferences.mock.calls[0]?.[0]).toEqual({ [PINNED]: ['s1'], 'sidebar.view_mode': 'flat' });
    expect(uiPreferencesStore().mode).toBe('server');
    expect(sessions.pinnedSessionIds).toEqual(['from-desktop']);
    expect(loadSidebarViewMode()).toBe('flat');
  });

  it('updates pinned sessions when another client pins one', async () => {
    fakeServer({ [PINNED]: ['s1'] });
    const sessions = sessionsStore();
    await uiPreferencesStore().refresh();

    uiPreferencesStore().applyServerEvent(5, { [PINNED]: ['s1', 's2'] });

    expect(sessions.pinnedSessionIds).toEqual(['s1', 's2']);
  });

  it('sends the edits of one tick as one request without waiting for a timer', async () => {
    const { api } = fakeServer({ [PINNED]: ['s1'] });
    await uiPreferencesStore().refresh();

    savePinnedSessions(['s1', 'a']);
    savePinnedSessions(['s1', 'a', 'b']);
    await vi.waitFor(() => expect(uiPreferences.hasQueued()).toBe(false));

    expect(api.patchUiPreferences).toHaveBeenCalledTimes(1);
    expect(api.patchUiPreferences.mock.calls[0]?.[0]).toEqual([
      { op: 'add', key: PINNED, value: 'a' },
      { op: 'add', key: PINNED, value: 'b' },
    ]);
  });

  it('keeps using local storage against a server without UI preferences', async () => {
    localStorage.setItem(STORAGE_KEYS.pinnedSessions, JSON.stringify(['s1']));
    const { api } = fakeServer();
    api.getUiPreferences.mockRejectedValue(new DaemonApiError({ code: 404, msg: 'Not Found', requestId: 'r' }));

    await uiPreferencesStore().refresh();
    savePinnedSessions(['s1', 's2']);

    expect(uiPreferencesStore().mode).toBe('local');
    expect(api.importUiPreferences).not.toHaveBeenCalled();
    expect(localStorage.getItem(STORAGE_KEYS.pinnedSessions)).toBe('["s1","s2"]');
  });

  it('resends an edit made while the server was unreachable after reconnecting', async () => {
    const { api, state } = fakeServer({ [PINNED]: [] });
    await uiPreferencesStore().refresh();
    api.patchUiPreferences.mockRejectedValueOnce(unreachable());

    savePinnedSessions(['offline']);
    await vi.waitFor(() => expect(uiPreferences.hasQueued()).toBe(true));

    await uiPreferencesStore().refresh();
    await vi.waitFor(() => expect(api.patchUiPreferences).toHaveBeenCalledTimes(2));

    expect(state.values[PINNED]).toEqual(['offline']);
  });

  it('resends an edit the page closed before the server confirmed it', async () => {
    const { api, state } = fakeServer({ [PINNED]: [] });
    await uiPreferencesStore().refresh();
    api.patchUiPreferences.mockImplementationOnce(() => new Promise(() => {}));
    savePinnedSessions(['closing']);
    await vi.waitFor(() => expect(api.patchUiPreferences).toHaveBeenCalledTimes(1));

    uiPreferencesStore().$dispose();
    uiPreferences.bind(SERVER);
    expect(sessionsStore().pinnedSessionIds).toEqual(['closing']);
    await uiPreferencesStore().refresh();
    await vi.waitFor(() => expect(api.patchUiPreferences).toHaveBeenCalledTimes(2));

    expect(api.patchUiPreferences.mock.calls[1]?.[0]).toEqual([{ op: 'add', key: PINNED, value: 'closing' }]);
    expect(state.values[PINNED]).toEqual(['closing']);
  });

  it('applies a change that arrives while the snapshot is still loading', async () => {
    const { api } = fakeServer({ [PINNED]: ['s1'] });
    let release: () => void = () => {};
    api.getUiPreferences.mockImplementationOnce(
      () => new Promise((resolve) => {
        release = () => resolve({ revision: 2, values: { [PINNED]: ['s1'] } });
      }),
    );

    const loading = uiPreferencesStore().refresh();
    uiPreferencesStore().applyServerEvent(3, { [PINNED]: ['s1', 'late'] });
    release();
    await loading;

    expect(sessionsStore().pinnedSessionIds).toEqual(['s1', 'late']);
  });

  it('loads the preferences again when the server started over with a lower revision', async () => {
    const { api, state } = fakeServer({ [PINNED]: ['s1'] });
    state.revision = 12;
    await uiPreferencesStore().refresh();
    state.revision = 1;
    state.values = { [PINNED]: ['restored'] };

    uiPreferencesStore().applyServerEvent(1, { [PINNED]: ['restored'] });

    await vi.waitFor(() => expect(sessionsStore().pinnedSessionIds).toEqual(['restored']));
    expect(api.getUiPreferences).toHaveBeenCalledTimes(2);
  });

  it('imports again when the server comes back without any preferences', async () => {
    localStorage.setItem(STORAGE_KEYS.pinnedSessions, JSON.stringify(['s1']));
    const { api, state } = fakeServer();
    await uiPreferencesStore().refresh();
    state.revision = 0;
    state.values = {};

    await uiPreferencesStore().refresh();

    expect(api.importUiPreferences).toHaveBeenCalledTimes(2);
    expect(state.values).toEqual({ [PINNED]: ['s1'] });
    expect(sessionsStore().pinnedSessionIds).toEqual(['s1']);
  });

  it('migrates newly added local keys once when upgrading a profile that already imported earlier preferences', async () => {
    const serverKey = 'desktop-embedded';
    uiPreferences.bind(serverKey);
    localStorage.setItem(`kimi-web.ui-preferences-imported:${serverKey}`, '1');
    localStorage.setItem(STORAGE_KEYS.sidebarViewMode, 'flat');
    localStorage.setItem(STORAGE_KEYS.recentEmojis, JSON.stringify(['🐛', '🚀']));
    localStorage.setItem(STORAGE_KEYS.recentModels, JSON.stringify(['provider/a']));
    localStorage.setItem(STORAGE_KEYS.runningSendMode, 'queue');
    localStorage.setItem(STORAGE_KEYS.runningSendSteerTipSeen, '1');
    uiPreferences.bind(serverKey);

    const { api, state } = fakeServer({ [PINNED]: ['from-desktop'] });
    state.revision = 5;

    await uiPreferencesStore().refresh();
    await uiPreferencesStore().refresh();

    expect(api.importUiPreferences).toHaveBeenCalledTimes(1);
    expect(api.importUiPreferences.mock.calls[0]?.[0]).toEqual({
      [UI_PREFERENCE_KEYS.sidebarRecentEmojis]: ['🐛', '🚀'],
      [UI_PREFERENCE_KEYS.modelsRecentIds]: ['provider/a'],
      [UI_PREFERENCE_KEYS.composerRunningSendMode]: 'queue',
      [UI_PREFERENCE_KEYS.runningSendSteerTipDismissed]: true,
    });
    expect(localStorage.getItem(`kimi-web.ui-preferences-imported:${serverKey}`)).toBe('2');
    expect(state.values[UI_PREFERENCE_KEYS.sidebarRecentEmojis]).toEqual(['🐛', '🚀']);
    expect(state.values[UI_PREFERENCE_KEYS.runningSendSteerTipDismissed]).toBe(true);
  });

  it('reimports all legacy keys when upgrading a v1 profile against a reset server', async () => {
    const serverKey = 'desktop-embedded-reset';
    uiPreferences.bind(serverKey);
    localStorage.setItem(`kimi-web.ui-preferences-imported:${serverKey}`, '1');
    localStorage.setItem(STORAGE_KEYS.pinnedSessions, JSON.stringify(['s1']));
    localStorage.setItem(STORAGE_KEYS.recentEmojis, JSON.stringify(['🐛']));
    uiPreferences.bind(serverKey);

    const { api, state } = fakeServer();
    await uiPreferencesStore().refresh();

    expect(api.importUiPreferences).toHaveBeenCalledTimes(1);
    expect(api.importUiPreferences.mock.calls[0]?.[0]).toEqual({
      [PINNED]: ['s1'],
      [UI_PREFERENCE_KEYS.sidebarRecentEmojis]: ['🐛'],
    });
    expect(state.values[PINNED]).toEqual(['s1']);
    expect(sessionsStore().pinnedSessionIds).toEqual(['s1']);
  });

  it('keeps an explicit edit made before the first snapshot when the server holds a different value', async () => {
    const serverKey = 'http://127.0.0.1:59995';
    uiPreferences.bind(serverKey);
    let release!: () => void;
    const { api, state } = fakeServer({ [UI_PREFERENCE_KEYS.composerRunningSendMode]: 'steer' });
    state.revision = 3;
    api.getUiPreferences.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => resolve({ revision: state.revision, values: { ...state.values } });
        }),
    );

    const loading = uiPreferencesStore().refresh();
    saveRunningSendMode('queue');
    release();
    await loading;
    await vi.waitFor(() => expect(uiPreferences.hasQueued()).toBe(false));

    expect(loadRunningSendMode()).toBe('queue');
    expect(state.values[UI_PREFERENCE_KEYS.composerRunningSendMode]).toBe('queue');
  });

  it('splits 206 queued operations from stale pin cleanup into 200-item batches without failing', async () => {
    const pushOperationFailure = vi.fn();
    setUiPreferencesHooks({ pushOperationFailure });
    const staleIds = Array.from({ length: 205 }, (_, i) => `stale-${i}`);
    const initialOrder = staleIds.map((id) => `session:${id}`);
    const { api, state } = fakeServer({
      [PINNED]: staleIds,
      [UI_PREFERENCE_KEYS.sidebarPinnedOrder]: initialOrder,
    });
    state.revision = 1;
    await uiPreferencesStore().refresh();

    let releaseSnapshot!: () => void;
    api.getUiPreferences.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          releaseSnapshot = () => resolve({ revision: state.revision, values: { ...state.values } });
        }),
    );
    const pendingRefresh = uiPreferencesStore().refresh();
    for (let i = 0; i < staleIds.length; i++) {
      const remaining = staleIds.slice(i + 1);
      savePinnedOrder(remaining.map((id) => `session:${id}`));
      savePinnedSessions(remaining);
    }
    releaseSnapshot();
    await pendingRefresh;
    await vi.waitFor(() => expect(uiPreferences.hasQueued()).toBe(false));

    expect(pushOperationFailure).not.toHaveBeenCalled();
    expect(api.patchUiPreferences).toHaveBeenCalledTimes(2);
    expect(api.patchUiPreferences.mock.calls[0]?.[0]).toHaveLength(200);
    expect(api.patchUiPreferences.mock.calls[1]?.[0]).toHaveLength(6);
    expect(state.values[PINNED]).toEqual([]);
    expect(state.values[UI_PREFERENCE_KEYS.sidebarPinnedOrder]).toEqual([]);
    expect(loadPinnedOrder()).toEqual([]);
  });

  it('flushes 450 distinct incremental operations across three sequential batches and survives mid-flight disconnect', async () => {
    const pushOperationFailure = vi.fn();
    setUiPreferencesHooks({ pushOperationFailure });
    const { api, state } = fakeServer({ [PINNED]: [], [UI_PREFERENCE_KEYS.sidebarWorkspaceRecencyFloor]: {} });
    state.revision = 1;
    await uiPreferencesStore().refresh();

    let callCount = 0;
    const baseImpl = api.patchUiPreferences.getMockImplementation()!;
    api.patchUiPreferences.mockImplementation(async (ops) => {
      callCount += 1;
      if (callCount === 2) throw unreachable();
      return baseImpl(ops);
    });

    const pinned: string[] = [];
    for (let i = 0; i < 225; i++) {
      pinned.push(`pin-${i}`);
      savePinnedSessions(pinned);
    }
    const floor: Record<string, number> = {};
    for (let i = 0; i < 225; i++) {
      floor[`ws-${i}`] = i + 1;
      saveWorkspaceRecencyFloor(floor);
    }

    await vi.waitFor(() => expect(api.patchUiPreferences).toHaveBeenCalledTimes(2));
    expect(pushOperationFailure).not.toHaveBeenCalled();
    expect(uiPreferences.hasQueued()).toBe(true);
    expect((state.values[PINNED] as string[]).length).toBe(200);

    await uiPreferencesStore().refresh();
    await vi.waitFor(() => expect(uiPreferences.hasQueued()).toBe(false));

    expect(pushOperationFailure).not.toHaveBeenCalled();
    expect(api.patchUiPreferences).toHaveBeenCalledTimes(4);
    expect(api.patchUiPreferences.mock.calls.map((call) => call[0].length)).toEqual([200, 200, 200, 50]);
    expect(state.values[PINNED]).toEqual(pinned);
    expect(loadWorkspaceRecencyFloor()).toEqual(floor);
  });

  it('compacts repeated workspace_recency_floor set_field and unset_field churn across 50+ workspaces without hitting ops: Invalid input', async () => {
    const pushOperationFailure = vi.fn();
    setUiPreferencesHooks({ pushOperationFailure });
    const initialFloor = Object.fromEntries(Array.from({ length: 55 }, (_, i) => [`ws-${i}`, 1000 + i]));
    const { api, state } = fakeServer({
      [UI_PREFERENCE_KEYS.sidebarWorkspaceRecencyFloor]: initialFloor,
    });
    state.revision = 1;
    await uiPreferencesStore().refresh();

    const baseImpl = api.patchUiPreferences.getMockImplementation()!;
    api.patchUiPreferences.mockImplementation(async (ops) => {
      if (ops.length > 200) {
        throw new DaemonApiError({
          code: 40001,
          msg: 'ops: Invalid input',
          details: [{ path: 'ops', message: 'Invalid input' }],
          requestId: 'req-2110-ops-invalid-input',
        });
      }
      return baseImpl(ops);
    });

    const floor: Record<string, number> = { ...initialFloor };
    for (let wave = 0; wave < 6; wave++) {
      const start = (wave * 15) % 55;
      for (let offset = 0; offset < 40; offset++) {
        const wsId = `ws-${(start + offset) % 55}`;
        floor[wsId] = 2000 + wave * 100 + offset;
      }
      if (wave === 5) {
        delete floor['ws-0'];
        delete floor['ws-1'];
      }
      saveWorkspaceRecencyFloor({ ...floor });
    }

    await vi.waitFor(() => expect(uiPreferences.hasQueued()).toBe(false));

    expect(pushOperationFailure).not.toHaveBeenCalled();
    expect(api.patchUiPreferences).toHaveBeenCalledOnce();
    expect(api.patchUiPreferences.mock.calls[0]?.[0]).toHaveLength(55);
    expect(state.values[UI_PREFERENCE_KEYS.sidebarWorkspaceRecencyFloor]).toEqual(floor);
    expect(loadWorkspaceRecencyFloor()).toEqual(floor);
  });
});

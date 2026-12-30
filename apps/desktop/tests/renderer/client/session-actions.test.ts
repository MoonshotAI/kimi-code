import { deferred } from '@moonshot-ai/testkit/fixtures';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AppSession } from '../../../src/renderer/core/api';
import { DaemonApiError, SESSION_BUSY_CODE } from '../../../src/renderer/core/api';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';
import { resetKimiClientDeps, setKimiClientDeps } from '../../../src/renderer/client/client/deps';
import { setSessionLifecycleHandlers } from '../../../src/renderer/client/client/sessionLifecycle';
import { createSessionActions } from '../../../src/renderer/client/client/sessionActions';
import { appSession } from '../../../src/renderer/client/testing/worktreeFixtures';
import { useConversations } from '../../../src/renderer/client/composables/useConversations';
import { useSessionSelection } from '../../../src/renderer/client/composables/useSessionSelection';
import { sessionShellStore } from '../../../src/renderer/client/stores/sessionShell';
import { useConfirmDialog } from '../../../src/renderer/client/composables/useConfirmDialog';
import { noopProductTracker, setProductTracker } from '../../../src/renderer/client/contracts';
import { promptStore } from '../../../src/renderer/client/stores/prompt';
import { sessionRuntimeStore } from '../../../src/renderer/client/stores/sessionRuntime';
import { sessionsStore } from '../../../src/renderer/client/stores/sessions';
import { warningsStore } from '../../../src/renderer/client/stores/warnings';

const trackMock = vi.fn();

vi.mock('../../../src/renderer/client/lib/trace', () => ({
  traceKeyEvent: vi.fn(),
  sessionExportTraceToJsonl: vi.fn(() => ''),
}));

const apiMock = {
  forkSession: vi.fn(async () => appSession({ id: 'fork-1', title: 'Fork: Original' })),
  reloadSession: vi.fn(async () => ({ id: 's1', cwd: '/workspace' } as AppSession)),
  undoSession: vi.fn(async () => ({})),
  getSession: vi.fn(async () => ({ id: 's1', lastTurnReason: 'complete' })),
  compactSession: vi.fn(async () => ({ acceptedAs: 'compact' as const, promptId: 'p_compact_1' })),
  exportSession: vi.fn(async () => ({ blob: new Blob(['x']), fileName: 's1.jsonl' })),
  getSessionWarnings: vi.fn(async () => []),
};

const deps = {
  mainUndoTarget: vi.fn((_sid: string, turnId?: string) => ({ turnId: turnId ?? 't_last', text: 'last prompt' })),
  updateSession: vi.fn(),
  selectSession: vi.fn(async () => {}),
  upsertSessionSorted: vi.fn(),
  promptBacklog: vi.fn((): 'busy' | 'lined-up' | 'clear' => 'clear'),
  isCompactionRunning: vi.fn(() => false),
};

function occupiedError(): DaemonApiError {
  return new DaemonApiError({
    code: 40931,
    msg: 'session occupied',
    requestId: 'req-1',
    details: { holder: { pid: 1234, clientIdentity: 'cli' } },
  });
}

function staleError(): DaemonApiError {
  return new DaemonApiError({ code: 40932, msg: 'session stale', requestId: 'req-2' });
}

beforeEach(() => {
  for (const mock of Object.values(apiMock)) mock.mockClear();
  for (const mock of Object.values(deps)) mock.mockClear();
  trackMock.mockClear();
  setProductTracker({ track: trackMock });
  useConfirmDialog().settle(false);
  deps.isCompactionRunning.mockReturnValue(false);
  deps.promptBacklog.mockReturnValue('clear');
  sessionsStore().setSessions([{ id: 's1', cwd: '/workspace' } as AppSession]);
  sessionsStore().setActiveSessionId('s1');
  warningsStore().resetWarnings();
  promptStore().queuedBySession = {};
  promptStore().pendingCompactionBySession = {};
  initClientApi(createFakeKimiWebApi(apiMock as never));
  setKimiClientDeps({ t: (key) => key });
});

afterEach(() => {
  setProductTracker(noopProductTracker);
  setSessionLifecycleHandlers(null);
  resetClientApi();
  resetKimiClientDeps();
});

describe('sessionActions undo', () => {
  it('undoes the turn it is given, or the last undoable turn, and returns its text', async () => {
    sessionRuntimeStore().lastTurnReasonChangeBySession = { s1: 7 };

    const actions = createSessionActions(deps);
    await actions.undo();
    expect(apiMock.undoSession).toHaveBeenLastCalledWith('s1', 't_last');
    const result = await actions.undo('t_2');

    expect(apiMock.undoSession).toHaveBeenLastCalledWith('s1', 't_2');
    expect(result).toEqual({ text: 'last prompt' });
    await vi.waitFor(() =>
      expect(deps.updateSession).toHaveBeenCalledWith('s1', expect.any(Function)),
    );
  });

  it('returns null and reports when the undo fails', async () => {
    apiMock.undoSession.mockRejectedValueOnce(new Error('boom'));

    const actions = createSessionActions(deps);
    const result = await actions.undo();

    expect(result).toBeNull();
    expect(warningsStore().warnings).toHaveLength(1);
  });

  it('is a no-op without an active session', async () => {
    sessionsStore().setActiveSessionId(undefined);

    const actions = createSessionActions(deps);
    const result = await actions.undo();

    expect(result).toBeNull();
    expect(apiMock.undoSession).not.toHaveBeenCalled();
  });
});

describe('sessionActions compact', () => {
  it('sends the compact instruction for the active session when idle', async () => {
    const result = createSessionActions(deps).compact('shorter');
    expect(result).toBe('sent');
    await vi.waitFor(() =>
      expect(apiMock.compactSession).toHaveBeenCalledWith('s1', 'shorter'),
    );
    expect(promptStore().pendingCompactionBySession['s1']).toBeUndefined();
  });

  it('retries compact in place with the original instruction after the occupied dialog is confirmed', async () => {
    apiMock.compactSession.mockRejectedValueOnce(occupiedError());

    createSessionActions(deps).compact('shorter');
    await vi.waitFor(() => expect(useConfirmDialog().current.value).not.toBeNull());
    useConfirmDialog().settle(true);

    await vi.waitFor(() => expect(apiMock.compactSession).toHaveBeenCalledTimes(2));
    expect(apiMock.compactSession).toHaveBeenLastCalledWith('s1', 'shorter');
  });

  it('reports the rejection to hooks without a warning when the occupied dialog is cancelled', async () => {
    apiMock.compactSession.mockRejectedValueOnce(occupiedError());

    const onRequestRejected = vi.fn();
    createSessionActions(deps).compact('shorter', { onRequestRejected });
    await vi.waitFor(() => expect(useConfirmDialog().current.value).not.toBeNull());
    useConfirmDialog().settle(false);

    await vi.waitFor(() => expect(onRequestRejected).toHaveBeenCalledTimes(1));
    expect(apiMock.compactSession).toHaveBeenCalledTimes(1);
    expect(warningsStore().warnings).toHaveLength(0);
  });

  it('schedules /compact on the server while busy, dedupes bare repeats, and updates the instruction', async () => {
    deps.promptBacklog.mockReturnValue('busy');
    apiMock.compactSession.mockResolvedValue({ acceptedAs: 'queue', promptId: 'p_q1' });
    const actions = createSessionActions(deps);
    expect(actions.compact('shorter')).toBe('queued');
    await vi.waitFor(() => expect(promptStore().pendingCompactionBySession['s1']).toEqual({ promptId: 'p_q1', instruction: 'shorter' }));
    expect(apiMock.compactSession).toHaveBeenNthCalledWith(1, 's1', 'shorter');
    expect(promptStore().queuedBySession['s1'] ?? []).toHaveLength(0);
    expect(warningsStore().warnings).toEqual([]);

    expect(actions.compact()).toBe('duplicate');
    expect(apiMock.compactSession).toHaveBeenCalledTimes(1);

    expect(actions.compact('focus on tools')).toBe('queued');
    await vi.waitFor(() => expect(promptStore().pendingCompactionBySession['s1']).toEqual({ promptId: 'p_q1', instruction: 'focus on tools' }));
    expect(apiMock.compactSession).toHaveBeenNthCalledWith(2, 's1', 'focus on tools');
    expect(warningsStore().warnings).toEqual([]);
  });

  it('returns compacting without sending while a compaction is already running', () => {
    deps.isCompactionRunning.mockReturnValue(true);
    expect(createSessionActions(deps).compact()).toBe('compacting');
    expect(apiMock.compactSession).not.toHaveBeenCalled();
  });

  it('shows the busy warning when the server reports 40910', async () => {
    apiMock.compactSession.mockRejectedValueOnce(new DaemonApiError({ code: 40910, msg: 'busy', requestId: 'r' }));
    expect(createSessionActions(deps).compact()).toBe('sent');
    await vi.waitFor(() => expect(warningsStore().warnings).toHaveLength(1));
    expect(warningsStore().warnings[0]?.title).toBe('commands.compactQueue.busy');
  });

  it('returns undefined without an active session', () => {
    sessionsStore().setActiveSessionId(undefined);
    expect(createSessionActions(deps).compact()).toBeUndefined();
    expect(apiMock.compactSession).not.toHaveBeenCalled();
  });
});

describe('sessionActions occupancy errors', () => {
  it('resolves undo with the retried result after the occupied dialog is confirmed', async () => {
    apiMock.undoSession.mockRejectedValueOnce(occupiedError());

    let settled = false;
    const pending = createSessionActions(deps).undo('t_2');
    void pending.then(() => { settled = true; });
    await vi.waitFor(() => expect(useConfirmDialog().current.value).not.toBeNull());
    expect(settled).toBe(false);

    useConfirmDialog().settle(true);

    expect(await pending).toEqual({ text: 'last prompt' });
    expect(apiMock.undoSession).toHaveBeenCalledTimes(2);
    expect(apiMock.undoSession).toHaveBeenLastCalledWith('s1', 't_2');
  });

  it('pushes a stale warning on 40932 for undo', async () => {
    apiMock.undoSession.mockRejectedValueOnce(staleError());

    void createSessionActions(deps).undo();

    await vi.waitFor(() => expect(warningsStore().warnings).toEqual([{
      severity: 'warning',
      title: 'warnings.sessionStale.title',
      message: 'warnings.sessionStale.retryMessage',
      position: 'bottom-right',
    }]));
  });
});

describe('sessionActions reloadSession', () => {
  it('reloads, upserts the session, and shows a success notice', async () => {
    const actions = createSessionActions(deps);
    const ok = await actions.reloadSession();

    expect(apiMock.reloadSession).toHaveBeenCalledWith('s1');
    expect(deps.upsertSessionSorted).toHaveBeenCalledWith(
      expect.objectContaining({ id: 's1' }),
    );
    expect(ok).toBe(true);
    expect(warningsStore().warnings.some((w) => w.severity === 'success')).toBe(true);
    expect(trackMock).toHaveBeenCalledWith('session_reload_result', { result: 'success' });
  });

  it('reports the busy message when the session is busy', async () => {
    apiMock.reloadSession.mockRejectedValueOnce(
      new DaemonApiError({ code: SESSION_BUSY_CODE, msg: 'session is busy', requestId: 'r' }),
    );

    const actions = createSessionActions(deps);
    const ok = await actions.reloadSession();

    expect(ok).toBe(false);
    const warnings = warningsStore().warnings;
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatchObject({ severity: 'error', message: 'commands.reload.busy' });
    expect(trackMock).toHaveBeenCalledWith('session_reload_result', { result: 'busy' });
  });

  it('is a no-op without an active session', async () => {
    sessionsStore().setActiveSessionId(undefined);

    const actions = createSessionActions(deps);
    const ok = await actions.reloadSession();

    expect(ok).toBe(false);
    expect(apiMock.reloadSession).not.toHaveBeenCalled();
  });

  it('rejects reloading an archived session with a guard warning', async () => {
    sessionsStore().setSessions([{ id: 's1', cwd: '/workspace', archived: true } as AppSession]);

    const actions = createSessionActions(deps);
    const ok = await actions.reloadSession();

    expect(ok).toBe(false);
    expect(apiMock.reloadSession).not.toHaveBeenCalled();
    expect(deps.upsertSessionSorted).not.toHaveBeenCalled();
    expect(
      warningsStore().warnings.some((w) => w.message === 'commands.reload.archived'),
    ).toBe(true);
    expect(trackMock).toHaveBeenCalledWith('session_reload_result', { result: 'archived' });
  });

  it('preserves the existing pull request badge when the reloaded session lacks it', async () => {
    const pullRequest = { number: 4019, state: 'open', url: 'https://example.com/pr/4019' };
    sessionsStore().setSessions([{ id: 's1', cwd: '/workspace', pullRequest } as AppSession]);

    const actions = createSessionActions(deps);
    const ok = await actions.reloadSession();

    expect(ok).toBe(true);
    expect(deps.upsertSessionSorted).toHaveBeenCalledWith(
      expect.objectContaining({ id: 's1', pullRequest }),
    );
  });

  it('preserves live usage when the reloaded session carries placeholder usage', async () => {
    const usage = {
      inputTokens: 10,
      outputTokens: 20,
      cacheReadTokens: 3,
      cacheCreationTokens: 2,
      totalCostUsd: 0.5,
      contextTokens: 100,
      contextLimit: 1000,
      turnCount: 4,
    };
    sessionsStore().setSessions([{ id: 's1', cwd: '/workspace', usage } as AppSession]);
    apiMock.reloadSession.mockResolvedValueOnce({
      id: 's1',
      cwd: '/workspace',
      usage: {
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheCreationTokens: 0,
        totalCostUsd: 0,
        contextTokens: 0,
        contextLimit: 0,
        turnCount: 0,
      },
    } as AppSession);

    const actions = createSessionActions(deps);
    const ok = await actions.reloadSession();

    expect(ok).toBe(true);
    expect(deps.upsertSessionSorted).toHaveBeenCalledWith(
      expect.objectContaining({ id: 's1', usage }),
    );
  });

  it('refreshes session warnings after a successful reload', async () => {
    const actions = createSessionActions(deps);
    const ok = await actions.reloadSession();

    expect(ok).toBe(true);
    expect(apiMock.getSessionWarnings).toHaveBeenCalledWith('s1');
  });
});

describe('sessionActions exportSession', () => {
  it('reports no-session when there is no active session', async () => {
    sessionsStore().setActiveSessionId(undefined);

    const ok = await createSessionActions(deps).exportSession();

    expect(ok).toBe(false);
    expect(warningsStore().warnings).toHaveLength(1);
  });

  it('downloads the exported bundle', async () => {
    const anchor = { href: '', download: '', click: vi.fn(), remove: vi.fn() };
    const createObjectURL = vi.fn(() => 'blob:export');
    const revokeObjectURL = vi.fn();
    vi.stubGlobal('document', {
      createElement: vi.fn(() => anchor),
      body: { append: vi.fn() },
    });
    vi.stubGlobal('URL', { createObjectURL, revokeObjectURL });

    const ok = await createSessionActions(deps).exportSession();

    expect(ok).toBe(true);
    expect(anchor.click).toHaveBeenCalledOnce();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:export');
  });
});


describe('sessionActions fork', () => {
  const onSessionForked = vi.fn<(source: string, target: string) => Promise<void>>().mockResolvedValue(undefined);

  beforeEach(() => {
    onSessionForked.mockClear();
    setSessionLifecycleHandlers({ onSessionForked });
    sessionsStore().setSessions([appSession({ id: 's1', title: 'Original' })]);
  });

  afterEach(() => {
    useConversations().mainConversations.forget('fork-1');
    sessionShellStore().sessionLoading = false;
  });

  it('prepares forked browser tabs before selecting the new session', async () => {
    const tabs = deferred();
    onSessionForked.mockReturnValueOnce(tabs.promise);
    const pending = createSessionActions(deps).forkSession(undefined, 7);
    try {
      await vi.waitFor(() => expect(onSessionForked).toHaveBeenCalled(), { interval: 1 });
      expect(deps.selectSession).not.toHaveBeenCalled();
      expect(sessionsStore().activeSessionId).toBe('s1');
    } finally {
      tabs.resolve();
      await pending;
    }
    expect(apiMock.forkSession).toHaveBeenCalledExactlyOnceWith('s1', { turnIndex: 7 });
    expect(onSessionForked).toHaveBeenCalledExactlyOnceWith('s1', 'fork-1');
    expect(onSessionForked.mock.invocationCallOrder[0]).toBeLessThan(deps.selectSession.mock.invocationCallOrder[0]!);
    expect(deps.selectSession).toHaveBeenCalledExactlyOnceWith('fork-1', { skipTrack: true });
  });

  it('still selects the created session and reports a tab-copy failure', async () => {
    const selectSession = vi.fn(useSessionSelection().selectSession);
    const actions = createSessionActions({
      ...deps,
      selectSession,
      upsertSessionSorted: sessionsStore().upsertSessionSorted,
    });
    onSessionForked.mockRejectedValueOnce(new Error('tab closed'));

    await actions.forkSession();

    expect(onSessionForked).toHaveBeenCalledExactlyOnceWith('s1', 'fork-1');
    expect(selectSession).toHaveBeenCalledExactlyOnceWith('fork-1', { skipTrack: true });
    expect(sessionsStore().activeSessionId).toBe('fork-1');
    expect(sessionsStore().sessions.map(s => s.id)).toContain('fork-1');
    const notices = warningsStore().warnings;
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({ severity: 'error', message: 'browser.forkTabsFailed' });
    expect(notices[0]?.details).toContainEqual({ label: 'warnings.details.sessionId', value: 'fork-1' });
  });

  it('does not copy tabs when the server fork fails', async () => {
    const actions = createSessionActions(deps);
    apiMock.forkSession.mockRejectedValueOnce(new Error('fork failed'));
    await actions.forkSession();
    expect(apiMock.forkSession).toHaveBeenCalledExactlyOnceWith('s1', { turnIndex: undefined });
    expect(onSessionForked).not.toHaveBeenCalled();
    expect(deps.selectSession).not.toHaveBeenCalled();
    expect(sessionsStore().activeSessionId).toBe('s1');
    expect(sessionsStore().sessions.map(s => s.id)).toEqual(['s1']);

    await actions.forkSession();
    expect(apiMock.forkSession).toHaveBeenCalledTimes(2);
    expect(apiMock.forkSession).toHaveBeenLastCalledWith('s1', { turnIndex: undefined });
    expect(onSessionForked).toHaveBeenCalledExactlyOnceWith('s1', 'fork-1');
    expect(deps.selectSession).toHaveBeenCalledExactlyOnceWith('fork-1', { skipTrack: true });
  });
});

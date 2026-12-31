import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DaemonApiError, type AppTakeoverSessionResponse } from '../../../src/renderer/core/api';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import { resetKimiClientDeps, setKimiClientDeps } from '../../../src/renderer/client/client/deps';
import {
  clearPendingSessionResume,
  handleSessionAccessChanged,
  hasPendingSessionResume,
  markSessionOccupied,
  notifySessionConflict,
  registerPendingSessionResume,
  reloadSessionAccessForSession,
  resetSessionOccupancyState,
  syncSessionAccessFromDetail,
  takeOverReadOnlySession,
} from '../../../src/renderer/client/client/sessionOccupancy';
import { useConfirmDialog } from '../../../src/renderer/client/composables/useConfirmDialog';
import { noopProductTracker, setProductTracker } from '../../../src/renderer/client/contracts';
import { sessionAccessStore } from '../../../src/renderer/client/stores/sessionAccess';
import { sessionsStore } from '../../../src/renderer/client/stores/sessions';
import { warningsStore } from '../../../src/renderer/client/stores/warnings';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';

const holder = {
  pid: 1234,
  hostname: 'host-a',
  clientIdentity: 'kimi_code_cli',
  clientDisplayName: 'Kimi Code CLI',
  startedAt: 1,
};

function occupiedError(): DaemonApiError {
  return new DaemonApiError({
    code: 40931,
    msg: 'session occupied',
    requestId: 'req-1',
    details: { holder },
  });
}

function staleError(): DaemonApiError {
  return new DaemonApiError({ code: 40932, msg: 'session stale', requestId: 'req-2' });
}

function tStub(key: string, params?: Record<string, unknown>): string {
  if (params === undefined) return key;
  return `${key}(${JSON.stringify(params)})`;
}

function setupApi(mock: Record<string, unknown>): void {
  initClientApi(createFakeKimiWebApi(mock as never));
}

describe('session takeover single-lifecycle orchestration', () => {
  beforeEach(() => {
    useConfirmDialog().settle(false);
    resetSessionOccupancyState();
    sessionsStore().setSessions([]);
    sessionsStore().setActiveSessionId('s1');
    warningsStore().resetWarnings();
    setProductTracker(noopProductTracker);
    setKimiClientDeps({ t: tStub });
    setupApi({});
  });

  afterEach(() => {
    useConfirmDialog().settle(false);
    resetSessionOccupancyState();
    warningsStore().resetWarnings();
    resetClientApi();
    resetKimiClientDeps();
  });

  it('enters read-only immediately on 40931 without dialogs and enriches holder activity via inspect', async () => {
    const takeoverSessionLock = vi.fn(async (_sid: string, opts?: { mode?: string }): Promise<AppTakeoverSessionResponse> => {
      expect(opts?.mode).toBe('inspect');
      return {
        takenOver: false,
        status: 'inspected',
        available: true,
        activity: 'awaiting_interaction',
        backgroundTasks: [{ taskId: 't1' }, { taskId: 't2' }],
      };
    });
    setupApi({ takeoverSessionLock });

    markSessionOccupied('s1', occupiedError());

    expect(sessionAccessStore().isReadOnly('s1')).toBe(true);
    expect(sessionAccessStore().readOnlyBySession['s1']).toMatchObject({ reason: 'in-use', holder });
    expect(useConfirmDialog().isConfirmOpen.value).toBe(false);

    await vi.waitFor(() => {
      expect(sessionAccessStore().readOnlyBySession['s1']).toMatchObject({
        activity: 'awaiting_interaction',
        backgroundTaskCount: 2,
      });
    });
    expect(takeoverSessionLock).toHaveBeenCalledExactlyOnceWith('s1', { mode: 'inspect' });
  });

  it('keeps the takeover reason when the new holder lock push and session reads arrive after handoff', async () => {
    setupApi({
      takeoverSessionLock: vi.fn(async () => ({ takenOver: false, status: 'inspected' as const, available: true, activity: 'busy' as const, backgroundTasks: [] })),
    });
    handleSessionAccessChanged({ sessionId: 's1', writable: false, reason: 'takeover', holder });
    expect(sessionAccessStore().readOnlyBySession['s1']).toMatchObject({ reason: 'takeover', holder });

    handleSessionAccessChanged({ sessionId: 's1', writable: false, reason: 'acquired', holder });
    expect(sessionAccessStore().readOnlyBySession['s1']?.reason).toBe('takeover');

    syncSessionAccessFromDetail({ id: 's1', sessionAccess: { writable: false, holder } } as never);
    expect(sessionAccessStore().readOnlyBySession['s1']?.reason).toBe('takeover');

    markSessionOccupied('s1', occupiedError());
    expect(sessionAccessStore().readOnlyBySession['s1']?.reason).toBe('takeover');
  });

  it('routes 40932 with a session into the same read-only banner without an isolated toast', async () => {
    setupApi({
      getSession: vi.fn(async () => ({ id: 's1', sessionAccess: { writable: false, holder } })),
      takeoverSessionLock: vi.fn(async () => ({ takenOver: false, status: 'inspected', available: true, activity: 'idle', backgroundTasks: [] })),
    });

    expect(notifySessionConflict(staleError(), 's1')).toBe(true);
    expect(sessionAccessStore().isReadOnly('s1')).toBe(true);
    expect(warningsStore().warnings).toEqual([]);
    await vi.waitFor(() => expect(sessionAccessStore().readOnlyBySession['s1']?.holder).toEqual(holder));
  });

  it('dedupes pending resume per session and triggers it exactly once after graceful takeover + reload', async () => {
    const order: string[] = [];
    const takeoverSessionLock = vi.fn(async (_sid: string, opts?: { mode?: string }) => {
      if (opts?.mode === 'inspect') return { takenOver: false, status: 'inspected' as const, available: true, activity: 'busy' as const, backgroundTasks: [] };
      order.push('takeover');
      return { takenOver: true, status: 'accepted' as const };
    });
    const reloadSession = vi.fn(async () => {
      order.push('reload');
      return { id: 's1', sessionAccess: { writable: true } };
    });
    setupApi({ takeoverSessionLock, reloadSession });

    const first = vi.fn(() => { order.push('resume-1'); });
    const second = vi.fn(() => { order.push('resume-2'); });
    expect(registerPendingSessionResume('s1', first)).toBe(true);
    expect(registerPendingSessionResume('s1', second)).toBe(false);
    markSessionOccupied('s1', occupiedError());

    await expect(takeOverReadOnlySession('s1')).resolves.toBe(true);
    await vi.waitFor(() => expect(order).toEqual(['takeover', 'reload', 'resume-1']));
    expect(sessionAccessStore().isReadOnly('s1')).toBe(false);
    expect(hasPendingSessionResume('s1')).toBe(false);
    expect(second).not.toHaveBeenCalled();
    expect(useConfirmDialog().isConfirmOpen.value).toBe(false);

    await expect(takeOverReadOnlySession('s1')).resolves.toBe(true);
    await Promise.resolve();
    expect(first).toHaveBeenCalledTimes(1);
  });

  it('reload clears a pending resume when writable so a later takeover never sends an abandoned draft', async () => {
    const reloadSession = vi.fn(async () => ({ id: 's1', sessionAccess: { writable: true } }));
    const takeoverSessionLock = vi.fn(async () => ({ takenOver: true, status: 'accepted' as const }));
    setupApi({ reloadSession, takeoverSessionLock });
    const resume = vi.fn();
    registerPendingSessionResume('s1', resume);
    sessionAccessStore().setReadOnly('s1', { reason: 'takeover' });

    await expect(reloadSessionAccessForSession('s1')).resolves.toBe(true);
    expect(sessionAccessStore().isReadOnly('s1')).toBe(false);
    expect(hasPendingSessionResume('s1')).toBe(false);
    expect(resume).not.toHaveBeenCalled();

    await expect(takeOverReadOnlySession('s1')).resolves.toBe(true);
    await Promise.resolve();
    expect(resume).not.toHaveBeenCalled();
  });

  it('handles WS acquired/takeover/released transitions in one state machine', async () => {
    const reloadSession = vi.fn(async () => ({ id: 's1', sessionAccess: { writable: true } }));
    const takeoverSessionLock = vi.fn(async () => ({
      takenOver: false,
      status: 'inspected' as const,
      available: true,
      activity: 'busy' as const,
      backgroundTasks: [{ taskId: 'b1' }],
    }));
    setupApi({ reloadSession, takeoverSessionLock });
    const resume = vi.fn();
    registerPendingSessionResume('s1', resume);

    handleSessionAccessChanged({ sessionId: 's1', writable: false, reason: 'acquired', holder });
    expect(sessionAccessStore().readOnlyBySession['s1']?.reason).toBe('in-use');
    expect(warningsStore().warnings).toEqual([]);
    await vi.waitFor(() => expect(sessionAccessStore().readOnlyBySession['s1']?.backgroundTaskCount).toBe(1));

    sessionsStore().setActiveSessionId('s2');
    handleSessionAccessChanged({ sessionId: 's2', writable: false, reason: 'takeover', holder });
    expect(sessionAccessStore().readOnlyBySession['s2']?.reason).toBe('takeover');
    expect(warningsStore().warnings).toHaveLength(1);
    expect(warningsStore().warnings[0]?.title).toBe('warnings.sessionOccupied.takenOverTitle');

    handleSessionAccessChanged({ sessionId: 's1', writable: true, reason: 'released' });
    expect(sessionAccessStore().isReadOnly('s1')).toBe(false);
    expect(hasPendingSessionResume('s1')).toBe(false);
    await vi.waitFor(() => expect(reloadSession).toHaveBeenCalledExactlyOnceWith('s1'));
    expect(resume).not.toHaveBeenCalled();
  });

  it('ignores intermediate released frames while a local takeover is in flight', async () => {
    let finishTakeover!: (value: AppTakeoverSessionResponse) => void;
    const takeoverSessionLock = vi.fn((_sid: string, opts?: { mode?: string }) => {
      if (opts?.mode === 'inspect') {
        return Promise.resolve({ takenOver: false, status: 'inspected' as const, available: true, activity: 'busy' as const, backgroundTasks: [] });
      }
      return new Promise<AppTakeoverSessionResponse>((resolve) => { finishTakeover = resolve; });
    });
    setupApi({
      takeoverSessionLock,
      reloadSession: vi.fn(async () => ({ id: 's1', sessionAccess: { writable: true } })),
    });
    const resume = vi.fn();
    registerPendingSessionResume('s1', resume);
    markSessionOccupied('s1', occupiedError());

    const pending = takeOverReadOnlySession('s1');
    await vi.waitFor(() => expect(finishTakeover).toBeTypeOf('function'));
    handleSessionAccessChanged({ sessionId: 's1', writable: true, reason: 'released' });
    expect(hasPendingSessionResume('s1')).toBe(true);

    finishTakeover({ takenOver: true, status: 'accepted' });
    await expect(pending).resolves.toBe(true);
    await vi.waitFor(() => expect(resume).toHaveBeenCalledTimes(1));
    expect(sessionAccessStore().isReadOnly('s1')).toBe(false);
  });

  it('keeps takeover read-only when reload finds the session still occupied by the new holder', async () => {
    setupApi({
      reloadSession: vi.fn(async () => ({ id: 's1', sessionAccess: { writable: false, holder } })),
      takeoverSessionLock: vi.fn(async () => ({ takenOver: false, status: 'inspected' as const, available: false })),
    });
    sessionAccessStore().setReadOnly('s1', { reason: 'takeover' });

    await expect(reloadSessionAccessForSession('s1')).resolves.toBe(false);
    expect(sessionAccessStore().readOnlyBySession['s1']).toMatchObject({ reason: 'takeover', holder });
  });

  it.each([
    { reason: 'busy', titleKey: 'warnings.sessionOccupied.reasons.title', msgKey: 'warnings.sessionOccupied.reasons.busy' },
    { reason: 'compacting', titleKey: 'warnings.sessionOccupied.reasons.title', msgKey: 'warnings.sessionOccupied.reasons.compacting' },
    { reason: 'background_tasks', titleKey: 'warnings.sessionOccupied.reasons.title', msgKey: 'warnings.sessionOccupied.reasons.background_tasks' },
    { reason: 'flush_failed', titleKey: 'warnings.sessionOccupied.reasons.flushFailedTitle', msgKey: 'warnings.sessionOccupied.reasons.flush_failed' },
  ] as const)('pushes legacy daemon declined($reason) warning without dropping pending resume', async ({ reason, titleKey, msgKey }) => {
    setupApi({
      takeoverSessionLock: vi.fn(async (): Promise<AppTakeoverSessionResponse> => ({ takenOver: false, status: 'declined', reason })),
    });
    const resume = vi.fn();
    registerPendingSessionResume('s1', resume);
    sessionAccessStore().setReadOnly('s1', { reason: 'takeover' });

    await expect(takeOverReadOnlySession('s1')).resolves.toBe(false);
    expect(sessionAccessStore().isReadOnly('s1')).toBe(true);
    expect(hasPendingSessionResume('s1')).toBe(true);
    expect(warningsStore().warnings[0]).toMatchObject({ severity: 'warning', title: titleKey });
    expect(warningsStore().warnings[0]?.message).toContain(msgKey);
  });

  it('syncSessionAccessFromDetail syncs store and clears stale pending resume when writable', () => {
    registerPendingSessionResume('s2', vi.fn());
    syncSessionAccessFromDetail({ id: 's2', sessionAccess: { writable: false, holder } } as never);
    expect(sessionAccessStore().isReadOnly('s2')).toBe(true);
    expect(hasPendingSessionResume('s2')).toBe(true);

    syncSessionAccessFromDetail({ id: 's2', sessionAccess: { writable: true } } as never);
    expect(sessionAccessStore().isReadOnly('s2')).toBe(false);
    expect(hasPendingSessionResume('s2')).toBe(false);
    clearPendingSessionResume('s2');
  });
});

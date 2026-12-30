import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DaemonApiError, type AppTakeoverSessionResponse } from '../../../src/renderer/core/api';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import { resetKimiClientDeps, setKimiClientDeps } from '../../../src/renderer/client/client/deps';
import {
  reloadSessionAccessForSession,
  retryWhileOccupied,
  syncSessionAccessFromDetail,
  takeOverReadOnlySession,
} from '../../../src/renderer/client/client/sessionOccupancy';
import { useConfirmDialog } from '../../../src/renderer/client/composables/useConfirmDialog';
import { noopProductTracker, setProductTracker } from '../../../src/renderer/client/contracts';
import { sessionAccessStore } from '../../../src/renderer/client/stores/sessionAccess';
import { sessionsStore } from '../../../src/renderer/client/stores/sessions';
import { warningsStore } from '../../../src/renderer/client/stores/warnings';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';

function occupiedError(): DaemonApiError {
  return new DaemonApiError({
    code: 40931,
    msg: 'session occupied',
    requestId: 'req-1',
    details: { holder: { pid: 1234, clientIdentity: 'kimi_code_cli', clientDisplayName: 'Kimi Code CLI' } },
  });
}

function tStub(key: string, params?: Record<string, unknown>): string {
  if (params === undefined) return key;
  return `${key}(${JSON.stringify(params)})`;
}

function setupApi(mock: Record<string, unknown>): void {
  initClientApi(createFakeKimiWebApi(mock as never));
}

describe('session takeover UIUX orchestration', () => {
  beforeEach(() => {
    useConfirmDialog().settle(false);
    sessionAccessStore().reset();
    sessionsStore().setActiveSessionId('s1');
    warningsStore().resetWarnings();
    setProductTracker(noopProductTracker);
    setKimiClientDeps({ t: tStub });
  });

  afterEach(() => {
    useConfirmDialog().settle(false);
    sessionAccessStore().reset();
    warningsStore().resetWarnings();
    resetClientApi();
    resetKimiClientDeps();
  });

  it('reloads before retrying the original operation once takeover is accepted', async () => {
    const order: string[] = [];
    const takeoverSessionLock = vi.fn(async (_sid: string, opts?: { mode?: string }) => {
      if (opts?.mode === 'inspect') {
        return { takenOver: false, status: 'inspected', available: true, activity: 'idle', backgroundTasks: [] };
      }
      order.push('takeover');
      return { takenOver: true, status: 'accepted' };
    });
    const reloadSession = vi.fn(async () => {
      order.push('reload');
      return { id: 's1', sessionAccess: { writable: true } };
    });
    setupApi({ takeoverSessionLock, reloadSession });
    const err = occupiedError();
    const run = vi
      .fn()
      .mockImplementationOnce(async () => {
        order.push('run1');
        throw err;
      })
      .mockImplementationOnce(async () => {
        order.push('run2');
        throw err;
      })
      .mockImplementationOnce(async () => {
        order.push('run3');
        return 'done';
      });

    sessionAccessStore().setReadOnly('s1', { reason: 'takeover' });
    const pending = retryWhileOccupied('s1', run);
    await vi.waitFor(() => expect(useConfirmDialog().current.value?.title).toBe('warnings.sessionOccupied.title'));
    useConfirmDialog().settle(true);

    await vi.waitFor(() => expect(useConfirmDialog().current.value?.title).toBe('warnings.sessionOccupied.stillTitle'));
    expect(useConfirmDialog().current.value).toMatchObject({
      variant: 'danger',
      initialFocus: 'cancel',
    });
    await useConfirmDialog().runAction();

    await expect(pending).resolves.toBe('done');
    expect(order).toEqual(['run1', 'run2', 'takeover', 'reload', 'run3']);
    expect(takeoverSessionLock).toHaveBeenCalledWith('s1', { mode: 'graceful' });
    expect(sessionAccessStore().isReadOnly('s1')).toBe(false);
    expect(useConfirmDialog().isConfirmOpen.value).toBe(false);
  });

  it('shows holder activity and background tasks inline in the single takeover dialog and takes over in one step', async () => {
    const takeoverSessionLock = vi.fn(async (_sid: string, opts?: { mode?: string }): Promise<AppTakeoverSessionResponse> => {
      if (opts?.mode === 'inspect') {
        return {
          takenOver: false,
          status: 'inspected',
          available: true,
          activity: 'awaiting_interaction',
          backgroundTasks: [{ taskId: 't1', toolName: 'Bash', description: 'pnpm dev', startedAt: Date.now() - 65_000 }],
        };
      }
      return { takenOver: true, status: 'accepted' };
    });
    const reloadSession = vi.fn(async () => ({ id: 's1', sessionAccess: { writable: true } }));
    setupApi({ takeoverSessionLock, reloadSession });
    const err = occupiedError();
    const run = vi.fn().mockRejectedValueOnce(err).mockRejectedValueOnce(err).mockResolvedValue('done');

    const pending = retryWhileOccupied('s1', run);
    await vi.waitFor(() => expect(useConfirmDialog().current.value?.title).toBe('warnings.sessionOccupied.title'));
    expect(takeoverSessionLock).toHaveBeenCalledWith('s1', { mode: 'inspect' });
    useConfirmDialog().settle(true);
    await vi.waitFor(() => expect(useConfirmDialog().current.value?.title).toBe('warnings.sessionOccupied.stillTitle'));
    expect(useConfirmDialog().current.value?.blocks).toEqual([
      { type: 'text', text: 'warnings.sessionOccupied.activityAwaitingInteraction' },
      { type: 'text', text: 'warnings.sessionOccupied.bgListTitle({"count":1})' },
      {
        type: 'list',
        items: ['warnings.sessionOccupied.bgTaskLine({"tool":"Bash","label":"pnpm dev","duration":"1m 5s"})'],
      },
      { type: 'text', text: 'warnings.sessionOccupied.takingOverHint' },
    ]);
    await useConfirmDialog().runAction();

    await expect(pending).resolves.toBe('done');
    expect(takeoverSessionLock).toHaveBeenCalledTimes(2);
    expect(takeoverSessionLock).toHaveBeenNthCalledWith(2, 's1', { mode: 'graceful' });
    expect(run).toHaveBeenCalledTimes(3);
    expect(useConfirmDialog().isConfirmOpen.value).toBe(false);
  });

  it('shows a warning instead of a second dialog if an older daemon declines with background_tasks', async () => {
    const takeoverSessionLock = vi.fn(async (): Promise<AppTakeoverSessionResponse> => ({
      takenOver: false,
      status: 'declined',
      reason: 'background_tasks',
      backgroundTasks: [{ taskId: 't1', startedAt: Date.now() }],
    }));
    setupApi({ takeoverSessionLock });
    const err = occupiedError();
    const run = vi.fn().mockRejectedValueOnce(err).mockRejectedValueOnce(err);

    const pending = retryWhileOccupied('s1', run);
    await vi.waitFor(() => expect(useConfirmDialog().current.value?.title).toBe('warnings.sessionOccupied.title'));
    useConfirmDialog().settle(true);
    await vi.waitFor(() => expect(useConfirmDialog().current.value?.title).toBe('warnings.sessionOccupied.stillTitle'));
    await useConfirmDialog().runAction();

    await expect(pending).rejects.toBe(err);
    expect(takeoverSessionLock).toHaveBeenCalledTimes(2);
    expect(takeoverSessionLock).toHaveBeenNthCalledWith(2, 's1', { mode: 'graceful' });
    expect(run).toHaveBeenCalledTimes(2);
    expect(useConfirmDialog().isConfirmOpen.value).toBe(false);
    const lastWarning = warningsStore().warnings.at(-1);
    expect(lastWarning).toMatchObject({
      severity: 'warning',
      title: 'warnings.sessionOccupied.reasons.title',
    });
    expect(lastWarning?.message).toContain('warnings.sessionOccupied.reasons.background_tasks');
  });

  it.each([
    { reason: 'busy', titleKey: 'warnings.sessionOccupied.reasons.title', msgKey: 'warnings.sessionOccupied.reasons.busy' },
    { reason: 'compacting', titleKey: 'warnings.sessionOccupied.reasons.title', msgKey: 'warnings.sessionOccupied.reasons.compacting' },
    { reason: 'awaiting_interaction', titleKey: 'warnings.sessionOccupied.reasons.title', msgKey: 'warnings.sessionOccupied.reasons.awaiting_interaction' },
    { reason: 'flush_failed', titleKey: 'warnings.sessionOccupied.reasons.flushFailedTitle', msgKey: 'warnings.sessionOccupied.reasons.flush_failed' },
    { reason: 'quiescence_timeout', titleKey: 'warnings.sessionOccupied.reasons.title', msgKey: 'warnings.sessionOccupied.reasons.quiescence_timeout' },
  ] as const)('pushes specific warning toast on declined($reason) without retrying run or opening more dialogs', async ({ reason, titleKey, msgKey }) => {
    const takeoverSessionLock = vi.fn(async (): Promise<AppTakeoverSessionResponse> => ({
      takenOver: false,
      status: 'declined',
      reason,
    }));
    setupApi({ takeoverSessionLock });
    const err = occupiedError();
    const run = vi.fn().mockRejectedValueOnce(err).mockRejectedValueOnce(err).mockResolvedValue('done');

    const pending = retryWhileOccupied('s1', run);
    await vi.waitFor(() => expect(useConfirmDialog().current.value?.title).toBe('warnings.sessionOccupied.title'));
    useConfirmDialog().settle(true);
    await vi.waitFor(() => expect(useConfirmDialog().current.value?.title).toBe('warnings.sessionOccupied.stillTitle'));
    await useConfirmDialog().runAction();

    await expect(pending).rejects.toBe(err);
    expect(takeoverSessionLock).toHaveBeenCalledTimes(2);
    expect(run).toHaveBeenCalledTimes(2);
    expect(useConfirmDialog().isConfirmOpen.value).toBe(false);
    expect(warningsStore().warnings).toHaveLength(1);
    expect(warningsStore().warnings[0]).toMatchObject({ severity: 'warning', title: titleKey });
    expect(warningsStore().warnings[0]?.message).toContain(msgKey);
  });

  it('handles timeout with timeout notice and cancelled silently', async () => {
    const takeoverTimeout = vi.fn(async (): Promise<AppTakeoverSessionResponse> => ({ takenOver: false, status: 'timeout' }));
    setupApi({ takeoverSessionLock: takeoverTimeout });
    const err = occupiedError();
    const runTimeout = vi.fn().mockRejectedValueOnce(err).mockRejectedValueOnce(err);

    const pTimeout = retryWhileOccupied('s1', runTimeout);
    await vi.waitFor(() => expect(useConfirmDialog().current.value?.title).toBe('warnings.sessionOccupied.title'));
    useConfirmDialog().settle(true);
    await vi.waitFor(() => expect(useConfirmDialog().current.value?.title).toBe('warnings.sessionOccupied.stillTitle'));
    await useConfirmDialog().runAction();
    await expect(pTimeout).rejects.toBe(err);
    expect(warningsStore().warnings).toHaveLength(1);
    expect(warningsStore().warnings[0]).toMatchObject({ title: 'warnings.sessionOccupied.reasons.timeoutTitle' });

    warningsStore().resetWarnings();
    const takeoverCancel = vi.fn(async (): Promise<AppTakeoverSessionResponse> => ({ takenOver: false, status: 'cancelled' }));
    setupApi({ takeoverSessionLock: takeoverCancel });
    const runCancel = vi.fn().mockRejectedValueOnce(err).mockRejectedValueOnce(err);

    const pCancel = retryWhileOccupied('s1', runCancel);
    await vi.waitFor(() => expect(useConfirmDialog().current.value?.title).toBe('warnings.sessionOccupied.title'));
    useConfirmDialog().settle(true);
    await vi.waitFor(() => expect(useConfirmDialog().current.value?.title).toBe('warnings.sessionOccupied.stillTitle'));
    await useConfirmDialog().runAction();
    await expect(pCancel).rejects.toBe(err);
    expect(warningsStore().warnings).toEqual([]);
  });

  it('reloadSessionAccessForSession keeps read-only when session_access.writable is false and clears when true', async () => {
    const holder = { pid: 99, hostname: 'h', clientIdentity: 'kimi_code_cli', startedAt: 1 };
    const reloadSession = vi
      .fn()
      .mockResolvedValueOnce({ id: 's1', sessionAccess: { writable: false, holder } })
      .mockResolvedValueOnce({ id: 's1', sessionAccess: { writable: true } });
    setupApi({ reloadSession });
    sessionAccessStore().setReadOnly('s1', { reason: 'takeover' });

    expect(await reloadSessionAccessForSession('s1')).toBe(false);
    expect(sessionAccessStore().isReadOnly('s1')).toBe(true);
    expect(sessionAccessStore().readOnlyBySession['s1']?.holder?.pid).toBe(99);

    expect(await reloadSessionAccessForSession('s1')).toBe(true);
    expect(sessionAccessStore().isReadOnly('s1')).toBe(false);
  });

  it('takeOverReadOnlySession uses graceful negotiation and updates read-only state by result', async () => {
    const takeoverSessionLock = vi
      .fn()
      .mockResolvedValueOnce({ takenOver: false, status: 'declined', reason: 'compacting' })
      .mockResolvedValueOnce({ takenOver: true, status: 'accepted' });
    const reloadSession = vi.fn(async () => ({ id: 's1', sessionAccess: { writable: true } }));
    setupApi({ takeoverSessionLock, reloadSession });
    sessionAccessStore().setReadOnly('s1', { reason: 'takeover' });

    expect(await takeOverReadOnlySession('s1')).toBe(false);
    expect(sessionAccessStore().isReadOnly('s1')).toBe(true);
    expect(warningsStore().warnings.at(-1)?.message).toContain('warnings.sessionOccupied.reasons.compacting');

    expect(await takeOverReadOnlySession('s1')).toBe(true);
    expect(sessionAccessStore().isReadOnly('s1')).toBe(false);
    expect(takeoverSessionLock).toHaveBeenLastCalledWith('s1', { mode: 'graceful' });
  });

  it('syncSessionAccessFromDetail syncs store from session_access', () => {
    const holder = { pid: 1, hostname: 'h', clientIdentity: 'kimi_code_desktop', startedAt: 1 };
    syncSessionAccessFromDetail({ id: 's2', sessionAccess: { writable: false, holder } } as never);
    expect(sessionAccessStore().isReadOnly('s2')).toBe(true);
    syncSessionAccessFromDetail({ id: 's2', sessionAccess: { writable: true } } as never);
    expect(sessionAccessStore().isReadOnly('s2')).toBe(false);
  });
});

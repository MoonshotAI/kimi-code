import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DaemonApiError } from '../../../src/renderer/core/api';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';
import { resetKimiClientDeps, setKimiClientDeps } from '../../../src/renderer/client/client/deps';
import { createSendFailureNotifier } from '../../../src/renderer/client/client/sendFailure';
import { notifySessionConflict, resetSessionOccupancyState } from '../../../src/renderer/client/client/sessionOccupancy';
import { submitWithNetworkRetry } from '../../../src/renderer/client/client/submitRetry';
import { useConfirmDialog } from '../../../src/renderer/client/composables/useConfirmDialog';
import { noopProductTracker, setProductTracker } from '../../../src/renderer/client/contracts';
import { sessionAccessStore } from '../../../src/renderer/client/stores/sessionAccess';
import { sessionsStore } from '../../../src/renderer/client/stores/sessions';
import { warningsStore } from '../../../src/renderer/client/stores/warnings';
import { networkError, promptIdConflict } from './daemonErrors';

function occupiedError(identity?: string, displayName?: string): DaemonApiError {
  return new DaemonApiError({
    code: 40931,
    msg: 'session occupied',
    requestId: 'req-1',
    details: { holder: { pid: 1234, clientIdentity: identity, clientDisplayName: displayName } },
  });
}

function staleError(): DaemonApiError {
  return new DaemonApiError({ code: 40932, msg: 'session stale', requestId: 'req-2' });
}

function translateWithClient(key: string, params?: Record<string, unknown>): string {
  const client = params?.['client'];
  return typeof client === 'string' ? `${key}:${client}` : key;
}

describe('session occupancy notices', () => {
  const pushOperationFailure = vi.fn();

  beforeEach(() => {
    pushOperationFailure.mockClear();
    setProductTracker(noopProductTracker);
    useConfirmDialog().settle(false);
    resetSessionOccupancyState();
    sessionsStore().setActiveSessionId('s1');
    warningsStore().resetWarnings();
    initClientApi(createFakeKimiWebApi());
    setKimiClientDeps({ t: (key) => key });
  });

  afterEach(() => {
    resetSessionOccupancyState();
    setProductTracker(noopProductTracker);
    resetClientApi();
    resetKimiClientDeps();
  });

  it('shows the holder display name in fallback occupied warnings when no session is bound', () => {
    setKimiClientDeps({ t: translateWithClient });

    expect(notifySessionConflict(occupiedError('kimi_code_cli', 'Kimi Code Web'))).toBe(true);

    expect(warningsStore().warnings).toEqual([{
      severity: 'warning',
      title: 'warnings.sessionOccupied.title',
      message: 'warnings.sessionOccupied.messageWithClient:Kimi Code Web',
      position: 'bottom-right',
    }]);
  });

  it.each([undefined, ''])('falls back to the generic warning when the display name is %s', (displayName) => {
    setKimiClientDeps({ t: translateWithClient });
    notifySessionConflict(occupiedError('kimi_code_cli', displayName));

    expect(warningsStore().warnings).toEqual([{
      severity: 'warning',
      title: 'warnings.sessionOccupied.title',
      message: 'warnings.sessionOccupied.message',
      position: 'bottom-right',
    }]);
  });

  const otherError = new DaemonApiError({ code: 40999, msg: 'other', requestId: 'req-3' });
  it.each([
    ['40931 occupied conflict', occupiedError('kimi_code_cli', 'Kimi Code CLI'), true],
    ['40932 stale conflict', staleError(), true],
    ['a generic failure', otherError, false],
  ] as const)('routes send failures for %s without dialogs or isolated conflict toasts', (_label, err, isConflict) => {
    const notify = createSendFailureNotifier({ pushOperationFailure });
    notify('sendPrompt', err, 's1');

    expect(useConfirmDialog().current.value).toBeNull();
    expect(sessionAccessStore().isReadOnly('s1')).toBe(isConflict);
    expect(warningsStore().warnings).toEqual([]);
    expect(pushOperationFailure).toHaveBeenCalledTimes(isConflict ? 0 : 1);
  });

  it('explains an oversized prompt with the server size limit', () => {
    setKimiClientDeps({
      t: (key, params) => {
        const limit = params?.['limit'];
        return typeof limit === 'string' ? `${key}:${limit}` : key;
      },
    });
    const err = new DaemonApiError({ code: 41307, msg: 'too large', requestId: 'req-4', details: { limit_bytes: 8 * 1024 * 1024 } });

    createSendFailureNotifier({ pushOperationFailure })('sendPrompt', err, 's1');

    expect(pushOperationFailure).toHaveBeenCalledWith('sendPrompt', err, {
      sessionId: 's1',
      title: 'warnings.sendFailedTitle',
      message: 'warnings.promptTooLargeMessage:8 MB',
    });
  });
});

describe('submitWithNetworkRetry', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('resends the same request after network failures', async () => {
    const send = vi.fn()
      .mockRejectedValueOnce(networkError())
      .mockRejectedValueOnce(networkError())
      .mockResolvedValue('accepted');

    const result = submitWithNetworkRetry(send);
    await vi.advanceTimersByTimeAsync(2_000);

    await expect(result).resolves.toBe('accepted');
    expect(send).toHaveBeenCalledTimes(3);
  });

  it.each([
    ['a prompt id conflict', promptIdConflict()],
    ['a server error', new DaemonApiError({ code: 50001, msg: 'internal', requestId: 'req-internal' })],
    ['a non-daemon error', new TypeError('fetch failed')],
  ])('does not resend after %s', async (_label, err) => {
    const send = vi.fn().mockRejectedValue(err);

    const settled = expect(submitWithNetworkRetry(send)).rejects.toBe(err);
    await vi.advanceTimersByTimeAsync(2_000);

    await settled;
    expect(send).toHaveBeenCalledOnce();
  });
});

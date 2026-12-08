import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DaemonApiError, DaemonNetworkError } from '@moonshot-ai/app-core/api';
import type { KimiWebApi } from '@moonshot-ai/app-core/api';
import { initClientApi, resetClientApi } from '../src/client/api';
import { createFakeKimiWebApi } from '../src/testing/fakeKimiWebApi';
import { resetKimiClientDeps, setKimiClientDeps } from '../src/client/deps';
import { traceKeyEvent } from '../src/lib/trace';
import { useWarningActions } from '../src/composables/useWarningActions';
import { configStore, setConfigHooks } from '../src/stores/config';
import { connectionStore } from '../src/stores/connection';
import { warningsStore, operationFailureNotice, warningDetail } from '../src/stores/warnings';
import { sessionsStore } from '../src/stores/sessions';

vi.mock('../src/lib/trace', () => ({
  traceKeyEvent: vi.fn(),
}));

beforeEach(() => {
  warningsStore().resetWarnings();
  vi.mocked(traceKeyEvent).mockReset();
  setKimiClientDeps({ t: (key) => key });
});

afterEach(() => {
  resetClientApi();
  setConfigHooks(null);
  resetKimiClientDeps();
});

describe('warningsStore config warnings', () => {
  const parseError = {
    severity: 'error' as const,
    message: 'Failed to parse /home/user/.kimi-code/config.toml: bad toml (line 1, column 2)',
  };

  it('does not show toasts for ordinary config warnings', () => {
    const store = warningsStore();

    store.pushConfigWarnings([
      { domain: 'permission', severity: 'warning', message: 'Ignored invalid config section [permission]: rules[0]: bad' },
      { domain: 'managed', severity: 'warning', message: 'Skipping untrusted managed file /etc/kimi/code/policy.toml' },
    ]);

    expect(store.warnings).toEqual([]);
  });

  it('keeps showing legacy config warnings from older hosts that omit severity', () => {
    const store = warningsStore();
    const legacy = { domain: 'managed', message: 'Skipping untrusted managed file /etc/kimi/code/policy.toml' };

    store.pushConfigWarnings([legacy]);
    expect(store.warnings).toEqual([
      {
        severity: 'warning',
        title: 'warnings.configWarningTitle (managed)',
        message: legacy.message,
        persistent: true,
        position: 'top-right',
      },
    ]);

    store.dismissWarning(store.warnings[0]);
    store.pushConfigWarnings([legacy]);
    expect(store.warnings).toEqual([]);
  });

  it('shows config errors, dedupes them across dismissal, and re-notifies after they clear', () => {
    const store = warningsStore();

    store.pushConfigWarnings([parseError]);
    expect(store.warnings).toEqual([
      {
        severity: 'error',
        title: 'warnings.configWarningTitle',
        message: parseError.message,
        persistent: true,
        position: 'top-right',
      },
    ]);

    store.dismissWarning(store.warnings[0]);
    store.pushConfigWarnings([parseError]);
    expect(store.warnings).toEqual([]);

    store.pushConfigWarnings([]);
    store.pushConfigWarnings([parseError]);
    expect(store.warnings).toHaveLength(1);
  });

  it('removes a resolved config error and keeps unrelated notices while ordinary warnings stay hidden', () => {
    const store = warningsStore();
    store.pushWarning({ severity: 'info', title: 'unrelated' });

    store.pushConfigWarnings([parseError]);
    expect(store.warnings.map((notice) => notice.message)).toEqual([undefined, parseError.message]);

    store.pushConfigWarnings([{ severity: 'warning', message: 'Ignored invalid config section [permission]: rules[0]: bad' }]);
    expect(store.warnings.map((notice) => notice.title)).toEqual(['unrelated']);
  });

  it('pushes only error diagnostics returned by GET /config when loadConfig commits', async () => {
    const getConfig = vi.fn<KimiWebApi['getConfig']>().mockResolvedValue({
      providers: {},
      defaultModel: 'org-final-model',
      warnings: [
        { severity: 'warning', message: 'Ignoring unknown keys in managed policy file /etc/kimi/code/policy.toml: models.allowd_models' },
        parseError,
      ],
    });
    initClientApi(createFakeKimiWebApi({ getConfig } as never));
    setConfigHooks({
      pushOperationFailure: warningsStore().pushOperationFailure,
      pushConfigWarnings: warningsStore().pushConfigWarnings,
    });

    expect(await configStore().loadConfig()).toBe('committed');
    expect(await configStore().loadConfig()).toBe('committed');
    expect(warningsStore().warnings).toEqual([
      {
        severity: 'error',
        title: 'warnings.configWarningTitle',
        message: parseError.message,
        persistent: true,
        position: 'top-right',
      },
    ]);
  });
});

describe('useWarningActions refreshSessionWarnings', () => {
  const getSessionWarnings = vi.fn<KimiWebApi['getSessionWarnings']>();

  beforeEach(() => {
    getSessionWarnings.mockReset();
    warningsStore().forgetSessionWarnings('s1');
    sessionsStore().setSessions([{ id: 's1', cwd: '/repo' } as never]);
    initClientApi(createFakeKimiWebApi({ getSessionWarnings } as never));
    setKimiClientDeps({
      t: (key) => key,
    });
  });

  it('skips an already cancelled read', () => {
    const { refreshSessionWarnings } = useWarningActions();
    refreshSessionWarnings('s1', { signal: AbortSignal.abort() });
    expect(getSessionWarnings).not.toHaveBeenCalled();
  });

  it('does not display or mark cancelled warnings as shown', async () => {
    const controller = new AbortController();
    const options = { signal: controller.signal, background: true };
    let resolveFirst!: (list: Awaited<ReturnType<KimiWebApi['getSessionWarnings']>>) => void;
    const list = [{ code: 'warning', message: 'read warning', severity: 'warning' as const }];
    getSessionWarnings
      .mockImplementationOnce(() => new Promise((resolve) => { resolveFirst = resolve; }))
      .mockResolvedValue(list);
    const { refreshSessionWarnings } = useWarningActions();

    refreshSessionWarnings('s1', options);
    expect(getSessionWarnings).toHaveBeenCalledWith('s1', options);
    controller.abort();
    resolveFirst(list);
    await Promise.resolve();
    expect(warningsStore().warnings).toEqual([]);

    refreshSessionWarnings('s1');
    await vi.waitFor(() => expect(warningsStore().warnings).toHaveLength(1));
    expect(getSessionWarnings).toHaveBeenLastCalledWith('s1');
    refreshSessionWarnings('s1');
    await Promise.resolve();
    expect(warningsStore().warnings).toHaveLength(1);
  });

  it('does not turn cancellation into an operation failure', async () => {
    const controller = new AbortController();
    getSessionWarnings.mockRejectedValue(new DOMException('cancelled', 'AbortError'));
    const { refreshSessionWarnings } = useWarningActions();

    refreshSessionWarnings('s1', { signal: controller.signal });
    controller.abort();
    await Promise.resolve();
    await Promise.resolve();

    expect(warningsStore().warnings).toEqual([]);
    expect(traceKeyEvent).not.toHaveBeenCalled();
  });
});

describe('warningsStore list operations', () => {
  it('setWarnings replaces the list and pushWarning appends', () => {
    const store = warningsStore();
    store.setWarnings([{ severity: 'info', title: 'a' }]);
    store.pushWarning({ severity: 'error', title: 'b' });
    expect(store.warnings).toEqual([
      { severity: 'info', title: 'a', position: 'bottom-right' },
      { severity: 'error', title: 'b', position: 'bottom-right' },
    ]);
  });

  it('keeps an explicitly assigned notice position', () => {
    const store = warningsStore();
    store.pushWarning({ severity: 'info', title: 'a', position: 'top-right' });
    expect(store.warnings).toEqual([{ severity: 'info', title: 'a', position: 'top-right' }]);
  });

  it('dismissWarning removes the matching notice instance', () => {
    const store = warningsStore();
    store.setWarnings([
      { severity: 'info', title: 'same', position: 'bottom-right' },
      { severity: 'info', title: 'same', position: 'top-right' },
    ]);
    store.dismissWarning(store.warnings[0]);
    expect(store.warnings).toEqual([{ severity: 'info', title: 'same', position: 'top-right' }]);
  });

  it('dismissWsError removes only the ws connection errors', () => {
    const store = warningsStore();
    store.setWarnings([
      { severity: 'error', title: 'warnings.wsTitle' },
      { severity: 'error', title: 'other' },
    ]);
    store.dismissWsError();
    expect(store.warnings).toEqual([{ severity: 'error', title: 'other', position: 'bottom-right' }]);
  });
});

describe('warningDetail', () => {
  it('returns undefined for empty values and a labelled detail otherwise', () => {
    expect(warningDetail('message', undefined)).toBeUndefined();
    expect(warningDetail('message', '')).toBeUndefined();
    expect(warningDetail('code', 40913)).toEqual({ label: 'warnings.details.code', value: '40913' });
  });
});

describe('operationFailureNotice', () => {
  it('structures a daemon api error with the api title and the error message', () => {
    const err = new DaemonApiError({ code: 40913, msg: 'goal already exists', requestId: 'r1' });
    const notice = operationFailureNotice('createGoal', err);
    expect(notice.severity).toBe('error');
    expect(notice.title).toBe('warnings.daemonApiTitle');
    expect(notice.message).toBe('goal already exists');
    const labels = (notice.details ?? []).map((d) => d.label);
    expect(labels).toContain('warnings.details.operation');
    expect(labels).toContain('warnings.details.code');
    expect(labels).toContain('warnings.details.requestId');
  });

  it.each([
    {
      operation: 'loadConversation',
      code: 40931,
      message: 'warnings.sessionOccupied.message',
    },
    {
      operation: 'compact',
      code: 40932,
      message: 'warnings.sessionStale.retryMessage',
    },
  ])('localizes $code for $operation', ({ operation, code, message }) => {
    const err = new DaemonApiError({ code, msg: 'server error', requestId: 'r1' });
    const notice = operationFailureNotice(operation, err);

    expect(notice.message).toBe(message);
    expect(notice.details).toContainEqual({ label: 'warnings.details.message', value: 'server error' });
  });

  it('keeps the client name when localizing an occupied session', () => {
    const err = new DaemonApiError({
      code: 40931,
      msg: 'server error',
      requestId: 'r1',
      details: { holder: { clientDisplayName: 'Kimi Code Desktop' } },
    });

    expect(operationFailureNotice('load', err).message).toBe('warnings.sessionOccupied.messageWithClient');
  });

  it('uses the timeout title for network timeouts', () => {
    const err = new DaemonNetworkError({
      message: 'timeout',
      cause: { name: 'TimeoutError' },
      url: 'http://x',
      method: 'GET',
      path: '/x',
      timeoutMs: 5000,
      phase: 'fetch',
    } as never);
    const notice = operationFailureNotice('load', err);
    expect(notice.title).toBe('warnings.daemonTimeoutTitle');
    expect(notice.message).toBe('warnings.daemonTimeoutMessage');
  });

  it('falls back to the generic operation-failure shape for plain errors', () => {
    const notice = operationFailureNotice('load', new Error('boom'));
    expect(notice.title).toBe('warnings.operationFailedTitle');
    expect(notice.message).toBe('warnings.operationFailedMessage');
  });

  it('honors explicit title and message overrides', () => {
    const notice = operationFailureNotice('op', new Error('x'), { title: 'T', message: 'M' });
    expect(notice.title).toBe('T');
    expect(notice.message).toBe('M');
  });
});

describe('warningsStore pushOperationFailure', () => {
  it('traces and pushes the structured notice', () => {
    const err = new DaemonApiError({ code: 40913, msg: 'goal already exists', requestId: 'r1' });
    warningsStore().pushOperationFailure('createGoal', err, { sessionId: 's1' });

    expect(traceKeyEvent).toHaveBeenCalledWith(
      'operation:failed',
      expect.objectContaining({ operation: 'createGoal', errorCode: 40913, sessionId: 's1' }),
    );
    expect(warningsStore().warnings).toHaveLength(1);
    expect(warningsStore().warnings[0]).toMatchObject({
      severity: 'error',
      title: 'warnings.daemonApiTitle',
      message: 'goal already exists',
    });
  });
});

describe('useWarningActions pushOperationFailure', () => {
  afterEach(() => {
    sessionsStore().setActiveSessionId(undefined);
    connectionStore().markDisconnected();
  });

  it('attaches the active session and connection state when sessionId is not explicit', () => {
    sessionsStore().setActiveSessionId('s-active');
    connectionStore().markConnected();
    const { pushOperationFailure } = useWarningActions();

    pushOperationFailure('load', new Error('boom'));

    const details = warningsStore().warnings[0]?.details ?? [];
    expect(details).toContainEqual({ label: 'warnings.details.sessionId', value: 's-active' });
    expect(details).toContainEqual({ label: 'warnings.details.connection', value: 'connected' });
  });

  it('prefers an explicit sessionId over the active session', () => {
    sessionsStore().setActiveSessionId('s-active');
    const { pushOperationFailure } = useWarningActions();

    pushOperationFailure('respondApproval', new Error('boom'), { sessionId: 's-explicit' });

    const details = warningsStore().warnings[0]?.details ?? [];
    expect(details).toContainEqual({ label: 'warnings.details.sessionId', value: 's-explicit' });
  });
});

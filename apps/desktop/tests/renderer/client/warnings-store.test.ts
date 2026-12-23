import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DaemonApiError, DaemonNetworkError } from '../../../src/renderer/core/api';
import type { KimiWebApi } from '../../../src/renderer/core/api';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';
import { resetKimiClientDeps, setKimiClientDeps } from '../../../src/renderer/client/client/deps';
import { traceKeyEvent } from '../../../src/renderer/client/lib/trace';
import {
  captureWarningSession,
  capturedWarningSessionOptions,
  useWarningActions,
} from '../../../src/renderer/client/composables/useWarningActions';
import { configStore, setConfigHooks } from '../../../src/renderer/client/stores/config';
import { connectionStore } from '../../../src/renderer/client/stores/connection';
import { warningsStore, operationFailureNotice, warningDetail } from '../../../src/renderer/client/stores/warnings';
import { sessionListStore } from '../../../src/renderer/client/stores/sessionList';
import { sessionsStore } from '../../../src/renderer/client/stores/sessions';

vi.mock('../../../src/renderer/client/lib/trace', () => ({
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
  it('dedupes repeated pushes across dismissal and re-notifies after the diagnostic clears', () => {
    const store = warningsStore();
    const item = { domain: 'managed', message: 'Skipping untrusted managed file /etc/kimi/code/policy.toml' };

    store.pushConfigWarnings([item]);
    expect(store.warnings).toEqual([
      {
        severity: 'warning',
        title: 'warnings.configWarningTitle (managed)',
        message: item.message,
        persistent: true,
        position: 'top-right',
      },
    ]);

    store.dismissWarning(store.warnings[0]);
    store.pushConfigWarnings([item]);
    expect(store.warnings).toEqual([]);

    store.pushConfigWarnings([]);
    store.pushConfigWarnings([item]);
    expect(store.warnings).toHaveLength(1);
  });

  it('removes the warning of a section that was fixed, and keeps a closed one closed while it still applies', () => {
    const store = warningsStore();
    const permission = { domain: 'permission', message: 'Ignored invalid config section [permission]: rules[0]: bad' };
    const loop = { domain: 'loopControl', message: 'Ignored invalid config section [loop_control]: max_steps_per_turn: bad' };
    store.pushWarning({ severity: 'info', title: 'unrelated' });

    store.pushConfigWarnings([permission]);
    store.pushConfigWarnings([permission]);
    expect(store.warnings.map((notice) => notice.message)).toEqual([undefined, permission.message]);
    expect(store.warnings[1]).toMatchObject({ persistent: true, position: 'top-right' });

    store.dismissWarning(store.warnings[1]);
    store.pushConfigWarnings([permission, loop]);
    expect(store.warnings.map((notice) => notice.message)).toEqual([undefined, loop.message]);

    store.pushConfigWarnings([permission]);
    expect(store.warnings.map((notice) => notice.title)).toEqual(['unrelated']);
  });

  it('pushes diagnostics returned by GET /config when loadConfig commits', async () => {
    const getConfig = vi.fn<KimiWebApi['getConfig']>().mockResolvedValue({
      providers: {},
      defaultModel: 'org-final-model',
      warnings: [{ message: 'Ignoring unknown keys in managed policy file /etc/kimi/code/policy.toml: models.allowd_models' }],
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
        severity: 'warning',
        title: 'warnings.configWarningTitle',
        message: 'Ignoring unknown keys in managed policy file /etc/kimi/code/policy.toml: models.allowd_models',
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

  it('places the trimmed session title immediately before the session ID when present', () => {
    const notice = operationFailureNotice(
      'refreshAllProviders',
      new Error('timeout'),
      { sessionId: 'session_1', sessionTitle: '  重构登录鉴权与 Token 刷新  ' },
    );
    const details = notice.details ?? [];
    expect(details.slice(0, 3)).toEqual([
      { label: 'warnings.details.operation', value: 'refreshAllProviders' },
      { label: 'warnings.details.session', value: '重构登录鉴权与 Token 刷新' },
      { label: 'warnings.details.sessionId', value: 'session_1' },
    ]);
  });

  it('omits the session title row when the session has no title or no sessionId', () => {
    const untitled = operationFailureNotice('load', new Error('boom'), {
      sessionId: 'session_untitled',
      sessionTitle: '   ',
    });
    expect(untitled.details).toContainEqual({ label: 'warnings.details.sessionId', value: 'session_untitled' });
    expect((untitled.details ?? []).some((d) => d.label === 'warnings.details.session')).toBe(false);

    const globalFailure = operationFailureNotice('loadModels', new Error('boom'));
    expect((globalFailure.details ?? []).some((d) => d.label === 'warnings.details.session')).toBe(false);
    expect((globalFailure.details ?? []).some((d) => d.label === 'warnings.details.sessionId')).toBe(false);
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
    sessionsStore().setSessions([]);
    sessionListStore().doneSessions = [];
    sessionsStore().setActiveSessionId(undefined);
    connectionStore().markDisconnected();
  });

  it('attaches the active session and connection state when sessionId is not explicit', () => {
    sessionsStore().setSessions([{ id: 's-active', title: '重构登录鉴权', cwd: '/repo' } as never]);
    sessionsStore().setActiveSessionId('s-active');
    connectionStore().markConnected();
    const { pushOperationFailure } = useWarningActions();

    pushOperationFailure('load', new Error('boom'));

    const details = warningsStore().warnings[0]?.details ?? [];
    expect(details).toContainEqual({ label: 'warnings.details.session', value: '重构登录鉴权' });
    expect(details).toContainEqual({ label: 'warnings.details.sessionId', value: 's-active' });
    expect(details).toContainEqual({ label: 'warnings.details.connection', value: 'connected' });
  });

  it('prefers an explicit sessionId and its title over the active session', () => {
    sessionsStore().setSessions([
      { id: 's-active', title: '当前前台会话', cwd: '/repo' } as never,
      { id: 's-explicit', title: '后台审批会话', cwd: '/repo' } as never,
    ]);
    sessionsStore().setActiveSessionId('s-active');
    const { pushOperationFailure } = useWarningActions();

    pushOperationFailure('respondApproval', new Error('boom'), { sessionId: 's-explicit' });

    const details = warningsStore().warnings[0]?.details ?? [];
    expect(details).toContainEqual({ label: 'warnings.details.session', value: '后台审批会话' });
    expect(details).toContainEqual({ label: 'warnings.details.sessionId', value: 's-explicit' });
    expect(details).not.toContainEqual({ label: 'warnings.details.session', value: '当前前台会话' });
  });

  it('omits session title when the explicit session is untitled even if the active session has a title', () => {
    sessionsStore().setSessions([
      { id: 's-active', title: '当前前台会话', cwd: '/repo' } as never,
      { id: 's-untitled', title: '   ', cwd: '/repo' } as never,
    ]);
    sessionsStore().setActiveSessionId('s-active');
    const { pushOperationFailure } = useWarningActions();

    pushOperationFailure('respondApproval', new Error('boom'), { sessionId: 's-untitled' });

    const details = warningsStore().warnings[0]?.details ?? [];
    expect(details).toContainEqual({ label: 'warnings.details.sessionId', value: 's-untitled' });
    expect(details.some((d) => d.label === 'warnings.details.session')).toBe(false);
  });

  it('resolves titles from doneSessions when the session is not in active workspace sessions', () => {
    sessionListStore().doneSessions = [{ id: 's-done', title: '归档列表前的已完成会话', cwd: '/repo' } as never];
    const { pushOperationFailure } = useWarningActions();

    pushOperationFailure('exportSession', new Error('boom'), { sessionId: 's-done' });

    const details = warningsStore().warnings[0]?.details ?? [];
    expect(details).toContainEqual({ label: 'warnings.details.session', value: '归档列表前的已完成会话' });
    expect(details).toContainEqual({ label: 'warnings.details.sessionId', value: 's-done' });
  });

  it('keeps an in-flight request failure bound to the originating session after switching active sessions', async () => {
    sessionsStore().setSessions([
      { id: 's-origin', title: 'SSH 主机模型刷新会话', cwd: '/repo' } as never,
      { id: 's-switched', title: '刚切过去的新会话', cwd: '/repo' } as never,
    ]);
    sessionsStore().setActiveSessionId('s-origin');

    const snapshot = captureWarningSession();
    sessionsStore().setActiveSessionId('s-switched');
    sessionsStore().removeSession('s-origin');

    const { pushOperationFailure } = useWarningActions();
    pushOperationFailure(
      'refreshAllProviders',
      new DaemonNetworkError({
        message: 'timeout',
        cause: { name: 'TimeoutError' },
        url: 'http://127.0.0.1:54751/api/v1/hosts/host-1/proxy/api/v1/providers:refresh',
        method: 'POST',
        path: '/providers:refresh',
        timeoutMs: 30000,
        phase: 'fetch',
      } as never),
      capturedWarningSessionOptions(snapshot),
    );

    const details = warningsStore().warnings[0]?.details ?? [];
    expect(details).toContainEqual({ label: 'warnings.details.session', value: 'SSH 主机模型刷新会话' });
    expect(details).toContainEqual({ label: 'warnings.details.sessionId', value: 's-origin' });
    expect(details).not.toContainEqual({ label: 'warnings.details.sessionId', value: 's-switched' });
  });

  it('does not attach a later active session when an in-flight request started with no active session', () => {
    sessionsStore().setSessions([{ id: 's-later', title: '稍后切换的会话', cwd: '/repo' } as never]);
    sessionsStore().setActiveSessionId(undefined);

    const snapshot = captureWarningSession();
    sessionsStore().setActiveSessionId('s-later');

    const { pushOperationFailure } = useWarningActions();
    pushOperationFailure('refreshAllProviders', new Error('network down'), capturedWarningSessionOptions(snapshot));

    const details = warningsStore().warnings[0]?.details ?? [];
    expect(details.some((d) => d.label === 'warnings.details.session')).toBe(false);
    expect(details.some((d) => d.label === 'warnings.details.sessionId')).toBe(false);
  });
});

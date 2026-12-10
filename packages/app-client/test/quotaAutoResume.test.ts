import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AppAgentState,
  AppSession,
  AppSessionProfile,
  AppSessionProfileUpdate,
  KimiEventConnection,
  KimiEventHandlers,
  KimiWebApi,
  ManagedQuotaResult,
  PromptSubmission,
  PromptSubmitResult,
} from '@moonshot-ai/app-core/api';
import { DaemonApiError, MANAGED_KIMI_CODE_PROVIDER_ID } from '@moonshot-ai/app-core/api';
import type { ConversationError, ConversationTurnHeader, UserMessageItem } from '@moonshot-ai/app-core/conversation';
import { STORAGE_KEYS, safeSetJson } from '@moonshot-ai/app-core/lib';
import {
  createQuotaAutoResume,
  isManagedQuotaError,
  QuotaAutoResumeTerminalError,
  QUOTA_AUTO_RESUME_FALLBACK_DELAYS_MS,
  QUOTA_AUTO_RESUME_GRACE_MS,
  QUOTA_AUTO_RESUME_MAX_WAIT_MS,
  QUOTA_AUTO_RESUME_MIN_JITTER_MS,
  QUOTA_AUTO_RESUME_NULL_RESET_COOLDOWN_MS,
  QUOTA_AUTO_RESUME_RETRY_DELAYS_MS,
  QUOTA_AUTO_RESUME_TICK_MS,
} from '../src/client/quotaAutoResume';
import { isLocalPromptId, stablePromptId } from '../src/client/promptId';
import { resetClientApi } from '../src/client/api';
import { resetKimiClientDeps } from '../src/client/deps';
import { agentState } from './agentFrames';
import { heldPromptFixture, sessionWorktree } from '../src/testing/worktreeFixtures';

const BASE_MS = Date.parse('2026-11-27T10:00:00.000Z');

function wireSessionOf(session: AppSession): AppSession {
  return { ...session, model: '' };
}

function sessionProfileOf(session: AppSession): AppSessionProfile {
  return {
    session: wireSessionOf(session),
    agent: {
      status: 'idle',
      compacting: false,
      model: session.model,
      planMode: false,
      swarmMode: false,
      towerMode: false,
    },
  };
}
const QUOTA_403: ConversationError = {
  code: 'provider.auth_error',
  status_code: 403,
  message: "You've reached your usage limit for this billing cycle. Your quota will be refreshed in the next cycle.",
};

function quotaOk(
  usages: ManagedQuotaResult extends { kind: 'ok'; quota: infer Q }
    ? Q extends { usages: infer U }
      ? U
      : never
    : never,
): ManagedQuotaResult {
  return { kind: 'ok', quota: { usages, extraUsage: null } };
}

function openerItem(promptId: string, metadata?: Record<string, unknown>): UserMessageItem {
  return {
    type: 'user_message',
    item_id: promptId,
    status: 'ended',
    outcome: 'completed',
    created_at: new Date(BASE_MS).toISOString(),
    prompt_ids: [promptId],
    placement: 'opener',
    origin: { kind: 'user' },
    text: 'prompt',
    attachments: [],
    skills: [],
    ...(metadata === undefined ? {} : { metadata }),
  };
}

function controllerRig(overrides: {
  enabled?: boolean;
  managed?: boolean | ((sessionId: string) => boolean | Promise<boolean>);
  usages?: ManagedQuotaResult[];
  ready?: () => Promise<boolean>;
  confirmResumed?: () => Promise<boolean>;
  submit?: (
    sessionId: string,
    input: { turnId: string; resetAt: string | null; promptId: string },
    options?: { isCancelled?: () => boolean; recheckReady?: () => Promise<boolean>; onBeforeSubmit?: () => void },
  ) => Promise<boolean>;
  onGiveUp?: (sessionId: string, error: unknown) => void;
} = {}) {
  let enabled = overrides.enabled ?? true;
  const usageQueue = [...(overrides.usages ?? [])];
  const getUsage = vi.fn(async (_sessionId: string): Promise<ManagedQuotaResult> => {
    return usageQueue.length > 0 ? usageQueue.shift()! : quotaOk({ limit5h: { usedRatio: 0.2 } });
  });
  const checkSessionReady = vi.fn(overrides.ready ?? (async () => true));
  const confirmSessionResumed = vi.fn(overrides.confirmResumed ?? (async () => false));
  const submitResume = vi.fn(overrides.submit ?? (async () => true));
  const isManagedKimiSession = vi.fn((sessionId: string) =>
    typeof overrides.managed === 'function' ? overrides.managed(sessionId) : (overrides.managed ?? true),
  );
  const onGiveUp = vi.fn(overrides.onGiveUp ?? (() => {}));
  const host = {
    enabled: () => enabled,
    isManagedKimiSession,
    getUsage,
    checkSessionReady,
    confirmSessionResumed,
    submitResume,
    onGiveUp,
    random: () => 0,
  };
  const controller = createQuotaAutoResume(host);
  return {
    controller,
    getUsage,
    isManagedKimiSession,
    checkSessionReady,
    confirmSessionResumed,
    submitResume,
    onGiveUp,
    setEnabled: (value: boolean) => {
      enabled = value;
    },
  };
}

async function flushAsync(): Promise<void> {
  await vi.advanceTimersByTimeAsync(0);
}

describe('isManagedQuotaError', () => {
  it('recognizes managed 403 usage-limit errors and structured quota exhaustion', () => {
    expect(isManagedQuotaError(QUOTA_403)).toBe(true);
    expect(isManagedQuotaError({ code: 'provider.auth_error', status_code: 403, message: '5-hour usage limit reached' })).toBe(true);
    expect(isManagedQuotaError({ code: 'provider.auth_error', status_code: 403, message: 'weekly (7-day) usage limit reached' })).toBe(true);
    expect(isManagedQuotaError({ code: 'provider.api_error', name: 'APIProviderQuotaExhaustedError', status_code: 429, message: 'quota exhausted' })).toBe(true);
  });

  it('rejects ordinary auth errors, third-party 429s, and missing errors', () => {
    expect(isManagedQuotaError(undefined)).toBe(false);
    expect(isManagedQuotaError({ code: 'provider.auth_error', status_code: 401, message: 'Invalid token' })).toBe(false);
    expect(isManagedQuotaError({ code: 'provider.auth_error', status_code: 403, message: 'Forbidden by workspace policy' })).toBe(false);
    expect(isManagedQuotaError({ code: 'provider.api_error', status_code: 429, message: 'Rate limit reached, slow down' })).toBe(false);
  });
});

describe('stablePromptId', () => {
  it('is deterministic, well-formed, and registered as a local prompt', () => {
    const a = stablePromptId('kimi-quota-auto-resume:s1:t1');
    const b = stablePromptId('kimi-quota-auto-resume:s1:t1');
    const c = stablePromptId('kimi-quota-auto-resume:s1:t2');
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect(a).toMatch(/^msg_[0-9a-f]{32}$/);
    expect(isLocalPromptId(a)).toBe(true);
  });
});

function stubWebLocks(): void {
  let tail: Promise<unknown> = Promise.resolve();
  vi.stubGlobal('navigator', {
    locks: {
      request: <T,>(_name: string, _opts: { mode: string }, fn: () => Promise<T>): Promise<T> => {
        const run = tail.then(fn, fn);
        tail = run.catch(() => undefined);
        return run;
      },
    },
  });
}

describe('createQuotaAutoResume', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(BASE_MS);
    stubStorage();
    stubWebLocks();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it('does nothing when the lab switch is off', async () => {
    const rig = controllerRig({ enabled: false });
    rig.controller.handleTurnFailed('s1', 't1', QUOTA_403);
    await flushAsync();
    expect(rig.getUsage).not.toHaveBeenCalled();
    expect(rig.controller.hasPending()).toBe(false);
  });

  it('does not arm for non-managed providers or non-quota failures', async () => {
    const rig = controllerRig({ managed: false });
    rig.controller.handleTurnFailed('s1', 't1', QUOTA_403);
    rig.controller.handleTurnFailed('s1', 't1', { code: 'provider.api_error', status_code: 500, message: 'boom' });
    await flushAsync();
    expect(rig.getUsage).not.toHaveBeenCalled();
    expect(rig.controller.hasPending()).toBe(false);
  });

  it('admits a managed quota failure arriving while a custom-provider generic 429 is still being verified', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    let resolveCustomManaged!: (value: boolean) => void;
    const rig = controllerRig({
      managed: (sessionId) => {
        if (sessionId !== 'custom') return true;
        return new Promise<boolean>((resolve) => {
          resolveCustomManaged = resolve;
        });
      },
      usages: [quotaOk({ limit5h: { usedRatio: 1, resetAt } })],
    });
    const generic429: ConversationError = {
      code: 'provider.api_error',
      name: 'APIProviderQuotaExhaustedError',
      status_code: 429,
      message: 'quota exhausted',
    };
    rig.controller.handleTurnFailed('custom', 't-custom', generic429);
    rig.controller.handleTurnFailed('kimi', 't-kimi', generic429);
    await flushAsync();
    expect(rig.controller.hasPending()).toBe(true);

    resolveCustomManaged(false);
    await flushAsync();
    expect(rig.controller.hasPending()).toBe(true);

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    expect(rig.submitResume).toHaveBeenCalledTimes(1);
    expect(rig.submitResume).toHaveBeenCalledWith('kimi', {
      turnId: 't-kimi',
      resetAt,
      promptId: expect.stringMatching(/^msg_[0-9a-f]{32}$/),
    }, { isCancelled: expect.any(Function), recheckReady: expect.any(Function), onBeforeSubmit: expect.any(Function) });
  });

  it('does not arm if the session is cancelled while provider eligibility is still resolving', async () => {
    let resolveManaged!: (value: boolean) => void;
    const rig = controllerRig({
      managed: () => new Promise<boolean>((resolve) => {
        resolveManaged = resolve;
      }),
    });
    rig.controller.handleTurnFailed('s1', 't1', QUOTA_403);
    rig.controller.cancelSession('s1');
    resolveManaged(true);
    await flushAsync();
    expect(rig.controller.hasPending()).toBe(false);
    expect(rig.getUsage).not.toHaveBeenCalled();
  });

  it('fires once after the 5h resetAt plus jitter', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const rig = controllerRig({
      usages: [quotaOk({ limit5h: { usedRatio: 1, resetAt }, limit7d: { usedRatio: 0.3 } })],
    });
    rig.controller.handleTurnFailed('s1', 't1', QUOTA_403);
    await flushAsync();
    expect(rig.controller.hasPending()).toBe(true);

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + QUOTA_AUTO_RESUME_MIN_JITTER_MS - 1);
    expect(rig.submitResume).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(rig.checkSessionReady).toHaveBeenCalledWith('s1', 't1', expect.stringMatching(/^msg_[0-9a-f]{32}$/));
    expect(rig.submitResume).toHaveBeenCalledTimes(1);
    expect(rig.submitResume).toHaveBeenCalledWith('s1', {
      turnId: 't1',
      resetAt,
      promptId: expect.stringMatching(/^msg_[0-9a-f]{32}$/),
    }, { isCancelled: expect.any(Function), recheckReady: expect.any(Function), onBeforeSubmit: expect.any(Function) });
    expect(rig.controller.hasPending()).toBe(false);
  });

  it('uses the later resetAt when both 5h and 7d windows are exhausted', async () => {
    const reset5h = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const reset7d = new Date(BASE_MS + 3 * 60 * 60 * 1000).toISOString();
    const rig = controllerRig({
      usages: [quotaOk({ limit5h: { usedRatio: 1, resetAt: reset5h }, limit7d: { usedRatio: 1, resetAt: reset7d } })],
    });
    rig.controller.handleTurnFailed('s1', 't1', QUOTA_403);
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    expect(rig.submitResume).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(2 * 60 * 60 * 1000);
    expect(rig.submitResume).toHaveBeenCalledWith('s1', {
      turnId: 't1',
      resetAt: reset7d,
      promptId: expect.stringMatching(/^msg_[0-9a-f]{32}$/),
    }, { isCancelled: expect.any(Function), recheckReady: expect.any(Function), onBeforeSubmit: expect.any(Function) });
  });

  it('falls back to 1m / 5m / 15m usage polling when resetAt is missing or usage fails', async () => {
    const rig = controllerRig({
      usages: [
        { kind: 'error', message: 'network down' },
        quotaOk({ limit5h: { usedRatio: 1 } }),
        quotaOk({ limit5h: { usedRatio: 1 } }),
        quotaOk({ limit5h: { usedRatio: 0.4 } }),
      ],
    });
    rig.controller.handleTurnFailed('s1', 't1', QUOTA_403);
    await flushAsync();
    expect(rig.getUsage).toHaveBeenCalledTimes(1);

    const [first, second, third] = QUOTA_AUTO_RESUME_FALLBACK_DELAYS_MS;
    await vi.advanceTimersByTimeAsync(first);
    expect(rig.getUsage).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(second);
    expect(rig.getUsage).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(third + QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    expect(rig.getUsage).toHaveBeenCalledTimes(4);
    expect(rig.submitResume).toHaveBeenCalledWith('s1', {
      turnId: 't1',
      resetAt: null,
      promptId: expect.stringMatching(/^msg_[0-9a-f]{32}$/),
    }, { isCancelled: expect.any(Function), recheckReady: expect.any(Function), onBeforeSubmit: expect.any(Function) });
  });

  it('fires an elapsed reset observed near the grace deadline even when the jittered timer lands past it', async () => {
    const rig = controllerRig({
      usages: [
        { kind: 'error', message: 'network down' },
        { kind: 'error', message: 'network down' },
        { kind: 'error', message: 'network down' },
        { kind: 'error', message: 'network down' },
      ],
    });
    rig.controller.handleTurnFailed('s1', 't1', QUOTA_403);
    await flushAsync();

    const [first, second, third] = QUOTA_AUTO_RESUME_FALLBACK_DELAYS_MS;
    await vi.advanceTimersByTimeAsync(first + second + third);
    expect(rig.getUsage).toHaveBeenCalledTimes(4);

    const observedAt = BASE_MS + first + second + third * 2;
    const resetAtMs = observedAt - QUOTA_AUTO_RESUME_GRACE_MS + 2_000;
    const resetAt = new Date(resetAtMs).toISOString();
    rig.getUsage.mockImplementationOnce(async () => quotaOk({ limit5h: { usedRatio: 1, resetAt } }));
    await vi.advanceTimersByTimeAsync(third);
    expect(rig.getUsage).toHaveBeenCalledTimes(5);
    expect(Date.now()).toBe(resetAtMs + QUOTA_AUTO_RESUME_GRACE_MS - 2_000);

    await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_MIN_JITTER_MS + 3_000);
    await flushAsync();
    expect(rig.submitResume).toHaveBeenCalledTimes(1);
    expect(rig.submitResume.mock.calls[0]![0]).toBe('s1');
  });

  it('keeps only the first pending session and never resumes twice in the same reset window', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const rig = controllerRig({
      usages: [
        quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
        quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
      ],
    });
    rig.controller.handleTurnFailed('s1', 't1', QUOTA_403);
    rig.controller.handleTurnFailed('s2', 't9', QUOTA_403);
    await flushAsync();
    expect(rig.getUsage).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    expect(rig.submitResume).toHaveBeenCalledTimes(1);
    expect(rig.submitResume).toHaveBeenCalledWith('s1', {
      turnId: 't1',
      resetAt,
      promptId: expect.stringMatching(/^msg_[0-9a-f]{32}$/),
    }, { isCancelled: expect.any(Function), recheckReady: expect.any(Function), onBeforeSubmit: expect.any(Function) });

    rig.controller.handleTurnFailed('s2', 't9', QUOTA_403);
    await flushAsync();
    expect(rig.controller.hasPending()).toBe(false);
    expect(rig.submitResume).toHaveBeenCalledTimes(1);
  });

  it('cancels only the affected session on new activity, undo, or deletion', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const rig = controllerRig({ usages: [quotaOk({ limit5h: { usedRatio: 1, resetAt } })] });
    rig.controller.handleTurnFailed('s1', 't1', QUOTA_403);
    await flushAsync();

    rig.controller.cancelSession('s2');
    expect(rig.controller.hasPending()).toBe(true);

    rig.controller.cancelSession('s1');
    expect(rig.controller.hasPending()).toBe(false);
    await vi.advanceTimersByTimeAsync(2 * 60 * 60 * 1000);
    expect(rig.submitResume).not.toHaveBeenCalled();
  });

  it('aborts submission if the session is cancelled while readiness is still being checked', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    let releaseReady!: (value: boolean) => void;
    const rig = controllerRig({
      usages: [quotaOk({ limit5h: { usedRatio: 1, resetAt } })],
      ready: () => new Promise<boolean>((resolve) => {
        releaseReady = resolve;
      }),
    });
    rig.controller.handleTurnFailed('s1', 't1', QUOTA_403);
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    expect(rig.checkSessionReady).toHaveBeenCalledTimes(1);

    rig.controller.cancelSession('s1');
    releaseReady(true);
    await flushAsync();
    expect(rig.submitResume).not.toHaveBeenCalled();
  });

  it('clears timers immediately when the switch is turned off and rechecks before firing', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const rig = controllerRig({ usages: [quotaOk({ limit5h: { usedRatio: 1, resetAt } })] });
    rig.controller.handleTurnFailed('s1', 't1', QUOTA_403);
    await flushAsync();
    expect(vi.getTimerCount()).toBeGreaterThan(0);

    rig.setEnabled(false);
    rig.controller.clearAll();
    expect(vi.getTimerCount()).toBe(0);
    expect(rig.controller.hasPending()).toBe(false);

    rig.setEnabled(true);
    await vi.advanceTimersByTimeAsync(2 * 60 * 60 * 1000);
    expect(rig.submitResume).not.toHaveBeenCalled();
  });

  it('resumes when credits reset 23h59m after the failure', async () => {
    const within = new Date(BASE_MS + QUOTA_AUTO_RESUME_MAX_WAIT_MS - 60_000).toISOString();
    const rig = controllerRig({ usages: [quotaOk({ limit7d: { usedRatio: 1, resetAt: within } })] });
    rig.controller.handleTurnFailed('s1', 't1', QUOTA_403);
    await flushAsync();
    expect(rig.controller.hasPending()).toBe(true);
    await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_MAX_WAIT_MS);
    await flushAsync();
    expect(rig.submitResume).toHaveBeenCalledTimes(1);
  });

  it('resumes and retries when resetAt is within 24h even if jittered firing lands past the cutoff', async () => {
    const resetAt = new Date(BASE_MS + QUOTA_AUTO_RESUME_MAX_WAIT_MS - 2_000).toISOString();
    const rig = controllerRig({ usages: [quotaOk({ limit7d: { usedRatio: 1, resetAt } })] });
    rig.submitResume.mockRejectedValueOnce(new Error('network offline'));
    rig.controller.handleTurnFailed('s1', 't1', QUOTA_403);
    await flushAsync();
    expect(rig.controller.hasPending()).toBe(true);

    await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_MAX_WAIT_MS - 2_000 + QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    await flushAsync();
    expect(rig.submitResume).toHaveBeenCalledTimes(1);
    expect(rig.controller.hasPending()).toBe(true);

    await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_RETRY_DELAYS_MS[0]);
    await flushAsync();
    expect(rig.submitResume).toHaveBeenCalledTimes(2);
    expect(rig.onGiveUp).not.toHaveBeenCalled();
    expect(rig.controller.hasPending()).toBe(false);
  });

  it('resumes when recovery is observed within 24h even if jittered firing lands past the cutoff', async () => {
    let resolveUsage!: (value: ManagedQuotaResult) => void;
    const usageReady = new Promise<ManagedQuotaResult>((resolve) => {
      resolveUsage = resolve;
    });
    let markUsageStarted!: () => void;
    const usageStarted = new Promise<void>((resolve) => {
      markUsageStarted = resolve;
    });
    const rig = controllerRig();
    rig.getUsage.mockImplementationOnce(async () => {
      markUsageStarted();
      return usageReady;
    });
    rig.controller.handleTurnFailed('s1', 't1', QUOTA_403);
    await usageStarted;
    vi.setSystemTime(BASE_MS + QUOTA_AUTO_RESUME_MAX_WAIT_MS - 1_000);
    resolveUsage(quotaOk({ limit5h: { usedRatio: 0.2 } }));
    await flushAsync();
    expect(rig.controller.hasPending()).toBe(true);

    await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_MIN_JITTER_MS + 2_000);
    await flushAsync();
    expect(rig.submitResume).toHaveBeenCalledTimes(1);
    expect(rig.submitResume).toHaveBeenCalledWith('s1', {
      turnId: 't1',
      resetAt: null,
      promptId: expect.stringMatching(/^msg_[0-9a-f]{32}$/),
    }, { isCancelled: expect.any(Function), recheckReady: expect.any(Function), onBeforeSubmit: expect.any(Function) });
    expect(rig.controller.hasPending()).toBe(false);
  });

  it('skips registration and polling when credits reset 24h01m after the failure', async () => {
    const beyond = new Date(BASE_MS + QUOTA_AUTO_RESUME_MAX_WAIT_MS + 60_000).toISOString();
    const skipped = controllerRig({ usages: [quotaOk({ limit7d: { usedRatio: 1, resetAt: beyond } })] });
    skipped.controller.handleTurnFailed('s1', 't1', QUOTA_403);
    await flushAsync();
    expect(skipped.controller.hasPending()).toBe(false);
    expect(skipped.getUsage).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_MAX_WAIT_MS + 60_000);
    expect(skipped.getUsage).toHaveBeenCalledTimes(1);
    expect(skipped.submitResume).not.toHaveBeenCalled();
  });

  it('measures the 24h limit from the failure time rather than a delayed usage poll', async () => {
    const resetAt = new Date(BASE_MS + QUOTA_AUTO_RESUME_MAX_WAIT_MS + 5 * 60_000).toISOString();
    const rig = controllerRig({
      usages: [{ kind: 'error', message: 'offline' }, quotaOk({ limit5h: { usedRatio: 1, resetAt } })],
    });
    rig.controller.handleTurnFailed('s1', 't1', QUOTA_403);
    await flushAsync();
    expect(rig.controller.hasPending()).toBe(true);

    await vi.advanceTimersByTimeAsync(10 * 60_000);
    await flushAsync();
    expect(rig.getUsage).toHaveBeenCalledTimes(2);
    expect(rig.controller.hasPending()).toBe(false);
    expect(rig.submitResume).not.toHaveBeenCalled();
  });

  it('anchors the 24h limit to turn ended_at when a failure is observed after a long disconnect', async () => {
    const endedAt = new Date(BASE_MS - 20 * 60 * 60 * 1000).toISOString();
    const resetAt = new Date(BASE_MS + 10 * 60 * 60 * 1000).toISOString();
    const expired = controllerRig({ usages: [quotaOk({ limit5h: { usedRatio: 1, resetAt } })] });
    expired.controller.handleTurnFailed('s1', 't1', QUOTA_403, endedAt);
    await flushAsync();
    expect(expired.controller.hasPending()).toBe(false);
    await vi.advanceTimersByTimeAsync(10 * 60 * 60 * 1000 + 15_000);
    expect(expired.submitResume).not.toHaveBeenCalled();

    vi.setSystemTime(BASE_MS);
    const recentEndedAt = new Date(BASE_MS - 2 * 60 * 60 * 1000).toISOString();
    const recentResetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const recent = controllerRig({ usages: [quotaOk({ limit5h: { usedRatio: 1, resetAt: recentResetAt } })] });
    recent.controller.handleTurnFailed('s1', 't1', QUOTA_403, recentEndedAt);
    await flushAsync();
    expect(recent.controller.hasPending()).toBe(true);
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    expect(recent.submitResume).toHaveBeenCalledTimes(1);
  });

  it('falls back to the observed time when turn ended_at is invalid or in the future', async () => {
    for (const endedAt of ['not-a-timestamp', new Date(BASE_MS + 5 * 60 * 60 * 1000).toISOString()]) {
      vi.setSystemTime(BASE_MS);
      const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
      const rig = controllerRig({ usages: [quotaOk({ limit5h: { usedRatio: 1, resetAt } })] });
      rig.controller.handleTurnFailed('s1', 't1', QUOTA_403, endedAt);
      await flushAsync();
      expect(rig.controller.hasPending()).toBe(true);
      rig.controller.clearAll();
    }
  });

  it('drops a missed reset after 30 minutes of sleep but fires within the grace window', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const slept = controllerRig({ usages: [quotaOk({ limit5h: { usedRatio: 1, resetAt } })] });
    slept.controller.handleTurnFailed('s1', 't1', QUOTA_403);
    await flushAsync();
    vi.setSystemTime(BASE_MS + 60 * 60 * 1000 + QUOTA_AUTO_RESUME_GRACE_MS + 60_000);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(slept.submitResume).not.toHaveBeenCalled();
    expect(slept.controller.hasPending()).toBe(false);

    vi.setSystemTime(BASE_MS);
    const resetSoon = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const awake = controllerRig({ usages: [quotaOk({ limit5h: { usedRatio: 1, resetAt: resetSoon } })] });
    awake.controller.handleTurnFailed('s1', 't1', QUOTA_403);
    await flushAsync();
    vi.setSystemTime(BASE_MS + 60 * 60 * 1000 + 10 * 60 * 1000);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(awake.submitResume).toHaveBeenCalledTimes(1);
  });

  it('fires an elapsed reset observed inside the grace window after jitter even past the old grace deadline', async () => {
    const resetAtMs = BASE_MS + 60 * 60 * 1000;
    const resetAt = new Date(resetAtMs).toISOString();
    let resolveUsage!: (value: ManagedQuotaResult) => void;
    const usageReady = new Promise<ManagedQuotaResult>((resolve) => {
      resolveUsage = resolve;
    });
    let markUsageStarted!: () => void;
    const usageStarted = new Promise<void>((resolve) => {
      markUsageStarted = resolve;
    });
    const rig = controllerRig();
    rig.getUsage.mockImplementationOnce(async () => {
      markUsageStarted();
      return usageReady;
    });
    rig.controller.handleTurnFailed('s1', 't1', QUOTA_403);
    await usageStarted;
    vi.setSystemTime(resetAtMs + QUOTA_AUTO_RESUME_GRACE_MS - 2_000);
    resolveUsage(quotaOk({ limit5h: { usedRatio: 1, resetAt } }));
    await flushAsync();
    expect(rig.controller.hasPending()).toBe(true);

    await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_MIN_JITTER_MS - 1);
    expect(rig.submitResume).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(rig.submitResume).toHaveBeenCalledTimes(1);
    expect(rig.submitResume).toHaveBeenCalledWith('s1', {
      turnId: 't1',
      resetAt,
      promptId: expect.stringMatching(/^msg_[0-9a-f]{32}$/),
    }, { isCancelled: expect.any(Function), recheckReady: expect.any(Function), onBeforeSubmit: expect.any(Function) });
  });

  it('skips submission when the session is busy before firing', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const rig = controllerRig({
      usages: [quotaOk({ limit5h: { usedRatio: 1, resetAt } })],
      ready: async () => false,
    });
    rig.controller.handleTurnFailed('s1', 't1', QUOTA_403);
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    expect(rig.checkSessionReady).toHaveBeenCalledTimes(1);
    expect(rig.submitResume).not.toHaveBeenCalled();
    expect(rig.controller.hasPending()).toBe(false);
  });

  it('treats an empty usage payload as unknown and keeps polling instead of firing', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const rig = controllerRig({
      usages: [quotaOk({}), quotaOk({ limit5h: { usedRatio: 1, resetAt } })],
    });
    rig.controller.handleTurnFailed('s1', 't1', QUOTA_403);
    await flushAsync();
    expect(rig.getUsage).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_MIN_JITTER_MS + 10_000);
    expect(rig.submitResume).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_FALLBACK_DELAYS_MS[0]);
    expect(rig.getUsage).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    expect(rig.submitResume).toHaveBeenCalledTimes(1);
  });

  it('ignores monthCode-only usage payloads and keeps polling for real quota windows', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const rig = controllerRig({
      usages: [
        quotaOk({ monthCode: { usedRatio: 0.1, resetAt } }),
        quotaOk({ monthCode: { usedRatio: 1, resetAt }, limit5h: { usedRatio: 1, resetAt } }),
      ],
    });
    rig.controller.handleTurnFailed('s1', 't1', QUOTA_403);
    await flushAsync();
    expect(rig.getUsage).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_MIN_JITTER_MS + 10_000);
    expect(rig.submitResume).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_FALLBACK_DELAYS_MS[0]);
    expect(rig.getUsage).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    expect(rig.submitResume).toHaveBeenCalledTimes(1);
  });

  it('does not loop on null-reset resumes when usage keeps reporting quota available', async () => {
    const rig = controllerRig({
      usages: [
        quotaOk({ limit5h: { usedRatio: 0.2 } }),
        quotaOk({ limit5h: { usedRatio: 0.2 } }),
        quotaOk({ limit5h: { usedRatio: 0.2 } }),
      ],
    });
    rig.controller.handleTurnFailed('s1', 't1', QUOTA_403);
    await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    expect(rig.submitResume).toHaveBeenCalledTimes(1);
    expect(rig.submitResume.mock.calls[0]![1].resetAt).toBeNull();

    rig.controller.handleTurnFailed('s1', 't2', QUOTA_403);
    await flushAsync();
    expect(rig.controller.hasPending()).toBe(false);
    await vi.advanceTimersByTimeAsync(30 * 60 * 1000);
    expect(rig.submitResume).toHaveBeenCalledTimes(1);
  });

  it('elects a single scheduler across tabs sharing a reset window', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    let lockTail: Promise<unknown> = Promise.resolve();
    const request = vi.fn(<T,>(_name: string, _opts: { mode: string }, fn: () => Promise<T>): Promise<T> => {
      const run = lockTail.then(fn, fn);
      lockTail = run.catch(() => undefined);
      return run;
    });
    vi.stubGlobal('navigator', { locks: { request } });
    let releaseSubmit!: () => void;
    let notifySubmitStarted!: () => void;
    const submitStarted = new Promise<void>((resolve) => {
      notifySubmitStarted = resolve;
    });
    const submitResume = vi.fn(async () => {
      notifySubmitStarted();
      await new Promise<void>((resolve) => {
        releaseSubmit = resolve;
      });
      return true;
    });
    const tabA = createQuotaAutoResume({
      enabled: () => true,
      isManagedKimiSession: () => true,
      getUsage: async () => quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
      checkSessionReady: async () => true,
      submitResume,
      random: () => 0,
    });
    const tabB = createQuotaAutoResume({
      enabled: () => true,
      isManagedKimiSession: () => true,
      getUsage: async () => quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
      checkSessionReady: async () => true,
      submitResume,
      random: () => 0,
    });
    tabA.handleTurnFailed('s1', 't1', QUOTA_403);
    tabB.handleTurnFailed('s2', 't2', QUOTA_403);
    await flushAsync();

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    await submitStarted;
    await flushAsync();
    releaseSubmit();
    await flushAsync();
    expect(request).toHaveBeenCalledWith(
      'kimi-web.quota-auto-resume.fire',
      { mode: 'exclusive' },
      expect.any(Function),
    );
    expect(submitResume).toHaveBeenCalledTimes(1);
    expect(submitResume).toHaveBeenCalledWith(
      's1',
      expect.objectContaining({ turnId: 't1', resetAt }),
      { isCancelled: expect.any(Function), recheckReady: expect.any(Function), onBeforeSubmit: expect.any(Function) },
    );
    expect(tabA.hasPending()).toBe(false);
    expect(tabB.hasPending()).toBe(false);
  });

  it('treats a server prompt_id conflict from another client as already resumed only when a turn started', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const rig = controllerRig({
      usages: [quotaOk({ limit5h: { usedRatio: 1, resetAt } }), quotaOk({ limit5h: { usedRatio: 1, resetAt } })],
      confirmResumed: async () => true,
      submit: async (_sid, _input, options) => {
        options?.onBeforeSubmit?.();
        throw new DaemonApiError({ code: 40927, msg: 'prompt_id already used', requestId: 'r1' });
      },
    });
    rig.controller.handleTurnFailed('s1', 't1', QUOTA_403);
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    expect(rig.submitResume).toHaveBeenCalledTimes(1);
    expect(rig.confirmSessionResumed).toHaveBeenCalledWith('s1', 't1', stablePromptId('kimi-quota-auto-resume:s1:t1'));
    expect(rig.onGiveUp).not.toHaveBeenCalled();

    rig.controller.handleTurnFailed('s2', 't2', QUOTA_403);
    await flushAsync();
    expect(rig.controller.hasPending()).toBe(false);
  });

  it('does not consume the window on an unconfirmed prompt_id conflict and retries with a fresh prompt id', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    let conflict = true;
    const rig = controllerRig({
      usages: [quotaOk({ limit5h: { usedRatio: 1, resetAt } })],
      confirmResumed: async () => false,
      submit: async (_sid, _input, options) => {
        options?.onBeforeSubmit?.();
        if (conflict) {
          conflict = false;
          throw new DaemonApiError({ code: 40927, msg: 'prompt_id already used', requestId: 'r1' });
        }
        return true;
      },
    });
    rig.controller.handleTurnFailed('s1', 't1', QUOTA_403);
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    expect(rig.submitResume).toHaveBeenCalledTimes(1);
    expect(rig.confirmSessionResumed).toHaveBeenCalledWith('s1', 't1', stablePromptId('kimi-quota-auto-resume:s1:t1'));
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed)).toBeNull();
    expect(rig.controller.hasPending()).toBe(true);

    await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_RETRY_DELAYS_MS[0]);
    expect(rig.submitResume).toHaveBeenCalledTimes(2);
    expect(rig.submitResume.mock.calls[1]![1].promptId).not.toBe(rig.submitResume.mock.calls[0]![1].promptId);
    expect(rig.controller.hasPending()).toBe(false);
    expect(rig.onGiveUp).not.toHaveBeenCalled();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed)).not.toBeNull();
  });

  it('records the consumed window when a lost submit response actually launched the prompt', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const rig = controllerRig({
      usages: [quotaOk({ limit5h: { usedRatio: 1, resetAt } }), quotaOk({ limit5h: { usedRatio: 1, resetAt } })],
      confirmResumed: async () => true,
      submit: async (_sid, _input, options) => {
        options?.onBeforeSubmit?.();
        throw new Error('network response lost');
      },
    });
    rig.controller.handleTurnFailed('s1', 't1', QUOTA_403);
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    await flushAsync();
    expect(rig.submitResume).toHaveBeenCalledTimes(1);
    expect(rig.confirmSessionResumed).toHaveBeenCalledWith('s1', 't1', stablePromptId('kimi-quota-auto-resume:s1:t1'));
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed)).not.toBeNull();
    expect(rig.controller.hasPending()).toBe(false);
    expect(rig.onGiveUp).not.toHaveBeenCalled();

    rig.controller.handleTurnFailed('s1', 't2', QUOTA_403);
    await flushAsync();
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
    expect(rig.submitResume).toHaveBeenCalledTimes(1);
  });

  it('retains an ambiguous dispatched reservation after opt-out and settles consumption once confirmation recovers', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    let enabled = true;
    let confirmCalls = 0;
    const cleanupResume = vi.fn(async () => true);
    const controller = createQuotaAutoResume({
      enabled: () => enabled,
      isManagedKimiSession: async () => true,
      getUsage: async () => quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
      checkSessionReady: async () => true,
      confirmSessionResumed: async () => {
        confirmCalls += 1;
        throw new Error('history lookup offline');
      },
      submitResume: async (_sid, _input, options) => {
        options?.onBeforeSubmit?.();
        enabled = false;
        controller.clearAll();
        throw new Error('submit response lost');
      },
      cleanupResume,
      random: () => 0,
    });
    controller.handleTurnFailed('s1', 't1', QUOTA_403);
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    await flushAsync();
    expect(confirmCalls).toBe(1);
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).not.toBeNull();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed)).toBeNull();
    expect(cleanupResume).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_RETRY_DELAYS_MS[0]);
    await flushAsync();
    expect(cleanupResume).toHaveBeenCalledWith(
      's1',
      {
        turnId: 't1',
        resetAt,
        promptId: stablePromptId('kimi-quota-auto-resume:s1:t1'),
      },
      { mayBeInFlight: true },
    );
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed)).not.toBeNull();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('gives up on a terminal rotation when the rotated prompt id cannot be persisted', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const rig = controllerRig({
      usages: [quotaOk({ limit5h: { usedRatio: 1, resetAt } })],
      submit: async () => {
        throw new QuotaAutoResumeTerminalError('blocked');
      },
    });
    rig.controller.handleTurnFailed('s1', 't1', QUOTA_403);
    await flushAsync();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).not.toBeNull();
    const storage = globalThis.localStorage;
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage.getItem(key),
      setItem: () => {
        throw new Error('storage full');
      },
      removeItem: (key: string) => storage.removeItem(key),
    });

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    await flushAsync();
    expect(rig.submitResume).toHaveBeenCalledTimes(1);
    expect(rig.onGiveUp).toHaveBeenCalledTimes(1);
    expect(rig.controller.hasPending()).toBe(false);

    await vi.advanceTimersByTimeAsync(10 * 60 * 1000);
    expect(rig.submitResume).toHaveBeenCalledTimes(1);
  });

  it('confirms an ambiguous launch on retry before the readiness gate releases the reservation', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    let confirmCalls = 0;
    let readyCalls = 0;
    const rig = controllerRig({
      usages: [quotaOk({ limit5h: { usedRatio: 1, resetAt } }), quotaOk({ limit5h: { usedRatio: 1, resetAt } })],
      ready: async () => {
        readyCalls += 1;
        return readyCalls === 1;
      },
      confirmResumed: async () => {
        confirmCalls += 1;
        if (confirmCalls === 1) throw new Error('still offline');
        return true;
      },
      submit: async (_sid, _input, options) => {
        options?.onBeforeSubmit?.();
        throw new Error('network response lost');
      },
    });
    rig.controller.handleTurnFailed('s1', 't1', QUOTA_403);
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    await flushAsync();
    expect(rig.controller.hasPending()).toBe(true);

    await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_RETRY_DELAYS_MS[0]);
    await flushAsync();
    expect(rig.submitResume).toHaveBeenCalledTimes(1);
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed)).not.toBeNull();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).toBeNull();
    expect(rig.controller.hasPending()).toBe(false);

    rig.controller.handleTurnFailed('s1', 't2', QUOTA_403);
    await flushAsync();
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
    expect(rig.submitResume).toHaveBeenCalledTimes(1);
  });

  it('gives up without consuming the window when prompt_id conflicts never start a turn', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const rig = controllerRig({
      usages: [quotaOk({ limit5h: { usedRatio: 1, resetAt } })],
      confirmResumed: async () => false,
      submit: async (_sid, _input, options) => {
        options?.onBeforeSubmit?.();
        throw new DaemonApiError({ code: 40927, msg: 'prompt_id already used', requestId: 'r1' });
      },
    });
    rig.controller.handleTurnFailed('s1', 't1', QUOTA_403);
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    for (const delay of QUOTA_AUTO_RESUME_RETRY_DELAYS_MS) {
      await vi.advanceTimersByTimeAsync(delay);
    }
    expect(rig.submitResume).toHaveBeenCalledTimes(1 + QUOTA_AUTO_RESUME_RETRY_DELAYS_MS.length);
    expect(rig.onGiveUp).toHaveBeenCalledTimes(1);
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed)).toBeNull();
    expect(rig.controller.hasPending()).toBe(false);
  });

  it('retries trigger-time network failures with the same idempotent prompt id', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    let failSubmit = true;
    const rig = controllerRig({
      usages: [quotaOk({ limit5h: { usedRatio: 1, resetAt } })],
      submit: async () => {
        if (failSubmit) {
          failSubmit = false;
          throw new Error('network offline');
        }
        return true;
      },
    });
    rig.controller.handleTurnFailed('s1', 't1', QUOTA_403);
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    expect(rig.submitResume).toHaveBeenCalledTimes(1);
    expect(rig.controller.hasPending()).toBe(true);

    await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_RETRY_DELAYS_MS[0]);
    expect(rig.submitResume).toHaveBeenCalledTimes(2);
    expect(rig.submitResume.mock.calls[1]![1].promptId).toBe(rig.submitResume.mock.calls[0]![1].promptId);
    expect(rig.controller.hasPending()).toBe(false);
    expect(rig.onGiveUp).not.toHaveBeenCalled();
  });

  it('uses a fresh prompt id when retrying after a terminal submission response', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    let blocked = true;
    const rig = controllerRig({
      usages: [quotaOk({ limit5h: { usedRatio: 1, resetAt } })],
      submit: async () => {
        if (blocked) {
          blocked = false;
          throw new QuotaAutoResumeTerminalError('Quota auto-resume prompt blocked');
        }
        return true;
      },
    });
    rig.controller.handleTurnFailed('s1', 't1', QUOTA_403);
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    expect(rig.submitResume).toHaveBeenCalledTimes(1);
    expect(rig.controller.hasPending()).toBe(true);

    await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_RETRY_DELAYS_MS[0]);
    expect(rig.submitResume).toHaveBeenCalledTimes(2);
    expect(rig.submitResume.mock.calls[1]![1].promptId).not.toBe(rig.submitResume.mock.calls[0]![1].promptId);
    expect(rig.controller.hasPending()).toBe(false);
    expect(rig.onGiveUp).not.toHaveBeenCalled();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed)).not.toBeNull();
  });

  it('caps a late submit retry to make one final attempt before the grace deadline', async () => {
    const resetMs = BASE_MS + 60 * 60 * 1000;
    const resetAt = new Date(resetMs).toISOString();
    const callOffsets: number[] = [];
    const rig = controllerRig({
      usages: [quotaOk({ limit5h: { usedRatio: 1, resetAt } })],
      submit: async () => {
        callOffsets.push(Date.now() - resetMs);
        if (callOffsets.length < 4) throw new Error('network offline');
        return true;
      },
    });
    rig.controller.handleTurnFailed('s1', 't1', QUOTA_403);
    await flushAsync();
    vi.setSystemTime(BASE_MS + 84 * 60 * 1000 + 30 * 1000);
    await vi.advanceTimersByTimeAsync(60_000);
    await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_RETRY_DELAYS_MS[0]);
    await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_RETRY_DELAYS_MS[1]);
    expect(rig.submitResume).toHaveBeenCalledTimes(3);
    expect(callOffsets[2]).toBeGreaterThan(25 * 60 * 1000);
    expect(callOffsets[2]).toBeLessThan(QUOTA_AUTO_RESUME_GRACE_MS);
    expect(rig.controller.hasPending()).toBe(true);
    expect(rig.onGiveUp).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(3 * 60 * 1000);
    expect(rig.submitResume).toHaveBeenCalledTimes(4);
    expect(callOffsets[3]).toBeLessThan(QUOTA_AUTO_RESUME_GRACE_MS);
    expect(rig.controller.hasPending()).toBe(false);
    expect(rig.onGiveUp).not.toHaveBeenCalled();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed)).not.toBeNull();
  });

  it('surfaces a give-up after bounded retries are exhausted', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const rig = controllerRig({
      usages: [quotaOk({ limit5h: { usedRatio: 1, resetAt } })],
      ready: async () => {
        throw new Error('connection refused');
      },
    });
    rig.controller.handleTurnFailed('s1', 't1', QUOTA_403);
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    for (const delay of QUOTA_AUTO_RESUME_RETRY_DELAYS_MS) {
      await vi.advanceTimersByTimeAsync(delay);
    }
    expect(rig.checkSessionReady).toHaveBeenCalledTimes(1 + QUOTA_AUTO_RESUME_RETRY_DELAYS_MS.length);
    expect(rig.submitResume).not.toHaveBeenCalled();
    expect(rig.onGiveUp).toHaveBeenCalledTimes(1);
    expect(rig.onGiveUp).toHaveBeenCalledWith('s1', expect.any(Error));
    expect(rig.controller.hasPending()).toBe(false);
  });

  it('cancels if the session is no longer a managed Kimi session at fire time', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    let managed = true;
    const rig = controllerRig({
      managed: () => managed,
      usages: [quotaOk({ limit5h: { usedRatio: 1, resetAt } })],
    });
    rig.controller.handleTurnFailed('s1', 't1', QUOTA_403);
    await flushAsync();
    managed = false;

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    expect(rig.checkSessionReady).not.toHaveBeenCalled();
    expect(rig.submitResume).not.toHaveBeenCalled();
  });

  it('releases without consuming the reset window when submission only queued or held the prompt', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const rig = controllerRig({
      usages: [quotaOk({ limit5h: { usedRatio: 1, resetAt } })],
      submit: async () => false,
    });
    rig.controller.handleTurnFailed('s1', 't1', QUOTA_403);
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    expect(rig.submitResume).toHaveBeenCalledTimes(1);
    expect(rig.controller.hasPending()).toBe(false);
    expect(rig.onGiveUp).not.toHaveBeenCalled();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed)).toBeNull();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).toBeNull();
    await vi.advanceTimersByTimeAsync(10 * 60 * 1000);
    expect(rig.submitResume).toHaveBeenCalledTimes(1);
  });
});

function stubStorage(initial: Record<string, string> = {}, existing?: Map<string, string>): Map<string, string> {
  const map = existing ?? new Map(Object.entries(initial));
  vi.stubGlobal('localStorage', {
    get length() {
      return map.size;
    },
    key: (index: number) => [...map.keys()][index] ?? null,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    removeItem: (key: string) => void map.delete(key),
  });
  return map;
}

function clientSession(id: string, model = 'k2'): AppSession {
  return {
    id,
    title: id,
    createdAt: '2026-11-27T09:00:00.000Z',
    updatedAt: '2026-11-27T09:00:00.000Z',
    busy: false,
    mainTurnActive: false,
    pendingInteraction: 'none',
    archived: false,
    cwd: '/workspace',
    model,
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
    messageCount: 0,
    workspaceId: 'ws1',
  };
}

const clientApiMock: Record<string, unknown> = {};

async function bootClient(opts: {
  enabled: boolean;
  historyFailed?: boolean;
  usage: ManagedQuotaResult;
  trusted?: boolean;
  sshBackground?: boolean;
  deferTurns?: boolean;
  failSubmits?: number;
  sessionCount?: number;
  managedAuth?: boolean;
  storage?: Map<string, string>;
  initialUserId?: string;
  initialRemoteUserId?: string;
  initialGroupLimit?: number;
}) {
  const storage = stubStorage({}, opts.storage);
  let labEnabled = opts.enabled;
  let activeWorkspaceKey = 'personal';
  let activeUserId = opts.initialUserId ?? 'u1';
  vi.stubGlobal('WebSocket', function () {});
  vi.resetModules();

  const sessions = opts.sshBackground === true
    ? [
        { ...clientSession('s1'), workspaceId: 'ws-remote', hostId: 'ssh-remote' },
        { ...clientSession('s2', 'local-custom'), workspaceId: 'ws-local' },
        { ...clientSession('s3'), workspaceId: 'ws-remote', hostId: 'ssh-remote' },
      ]
    : Array.from({ length: Math.max(2, opts.sessionCount ?? 2) }, (_, index) => clientSession(`s${index + 1}`));
  let handlers: KimiEventHandlers | undefined;
  const failedHeader: ConversationTurnHeader = {
    turn_id: 't0',
    ordinal: 0,
    kind: 'agent',
    status: 'ended',
    outcome: 'failed',
    started_at: '2026-11-27T09:59:00.000Z',
    steps: [],
    error: QUOTA_403,
  };
  const connection: KimiEventConnection = {
    subscribeConversation: vi.fn((sid: string) => {
      queueMicrotask(() => {
        handlers?.onConversation?.(sid, 'main', {
          type: 'turns',
          turns: opts.historyFailed === true && sid === 's1' ? [{ ...failedHeader, items: [] }] : [],
          has_more: false,
        });
      });
    }),
    unsubscribeConversation: vi.fn(),
    watchTaskOutput: vi.fn(),
    unwatchTaskOutput: vi.fn(),
    stopTask: vi.fn(),
    backgroundTask: vi.fn(),
    health: () => ({ connected: true, open: true, stale: false }),
    reconnect: vi.fn(),
    close: vi.fn(),
  };
  const latestTurnBySession = new Map<string, string>([['s1', 't0'], ['s2', 't0']]);
  const openerPromptBySession = new Map<string, string>();
  const pendingTurnLookups: Array<() => void> = [];
  const getUsage = vi.fn(async () =>
    opts.sshBackground === true ? { kind: 'error' as const, message: 'not signed in locally' } : opts.usage,
  );
  const getAgentTurns = vi.fn(async (sid: string) => {
    if (opts.deferTurns === true) {
      await new Promise<void>((resolve) => {
        pendingTurnLookups.push(resolve);
      });
    }
    const opener = openerPromptBySession.get(sid);
    return {
      turns: [
        {
          ...failedHeader,
          turn_id: latestTurnBySession.get(sid) ?? 't0',
          items: opener === undefined ? [] : [openerItem(opener)],
        },
      ],
      has_more: false,
    };
  });
  let remainingSubmitFailures = opts.failSubmits ?? 0;
  const submitPrompt = vi.fn<(sid: string, input: PromptSubmission) => Promise<PromptSubmitResult>>(
    async (_sid, input) => {
      if (remainingSubmitFailures > 0) {
        remainingSubmitFailures -= 1;
        throw new Error('network offline');
      }
      return { promptId: input.promptId!, userMessageId: input.promptId!, status: 'running' };
    },
  );
  const abortPrompt = vi.fn(async (_sid: string, _promptId: string) => ({ aborted: true }));
  const cancelSession = vi.fn(async (_sid: string) => ({ cancelled: true }));
  const remoteListModels = vi.fn(async () => [
    { id: 'k2', provider: MANAGED_KIMI_CODE_PROVIDER_ID, model: 'k2', maxContextSize: 200000 },
  ]);
  const remoteGetConfig = vi.fn(async () => ({ providers: {}, defaultModel: 'k2' }));
  const remoteGetUsage = vi.fn(async () => opts.usage);
  let remoteUserId = opts.initialRemoteUserId ?? 'ssh-u1';
  let remoteWorkspaceKey = 'personal';
  const remoteGetUserInfo = vi.fn(async () => ({
    kind: 'ok' as const,
    userInfo: {
      userId: remoteUserId,
      nickname: 'Remote',
      status: 'active',
      region: 'mainland-cn',
      userLevel: 1,
      userLevelName: 'Pro',
      domain: 0,
      domainName: '',
      ...(remoteWorkspaceKey === 'personal' ? {} : { workspaceName: 'Biz' }),
    },
  }));
  const remoteListManagedWorkspaces = vi.fn(async () => ({
    kind: 'ok' as const,
    workspaces: [
      {
        kind: 'personal' as const,
        key: 'personal',
        name: 'Personal',
        current: remoteWorkspaceKey === 'personal',
        disabled: false,
        switchable: true,
        roles: [],
      },
      {
        kind: 'business' as const,
        key: 'business:b1',
        businessId: 'b1',
        name: 'Biz',
        status: 'active',
        current: remoteWorkspaceKey === 'business:b1',
        disabled: false,
        switchable: true,
        roles: [],
      },
      {
        kind: 'business' as const,
        key: 'business:b2',
        businessId: 'b2',
        name: 'Biz',
        status: 'active',
        current: remoteWorkspaceKey === 'business:b2',
        disabled: false,
        switchable: true,
        roles: [],
      },
    ],
  }));
  const remoteApi = {
    listModels: remoteListModels,
    getConfig: remoteGetConfig,
    listProviders: vi.fn(async () => []),
    getUsage: remoteGetUsage,
    getUserInfo: remoteGetUserInfo,
    listManagedWorkspaces: remoteListManagedWorkspaces,
    getSession: vi.fn(async (id: string) => wireSessionOf(sessions.find((s) => s.id === id) ?? clientSession(id))),
    getSessionProfile: vi.fn(async (id: string) =>
      sessionProfileOf(sessions.find((s) => s.id === id) ?? clientSession(id)),
    ),
    getAgentTurns,
  } as unknown as KimiWebApi;
  const routedApi = new Proxy(
    { deviceApi: (hostId: string | undefined) => (hostId === 'ssh-remote' ? remoteApi : clientApiMock) },
    {
      get(target, prop) {
        if (prop in target) return target[prop as keyof typeof target];
        return clientApiMock[prop as string];
      },
    },
  );
  const { initClientApi: initFreshClientApi } = await import('../src/client/api');
  const { setKimiClientDeps: setFreshKimiClientDeps } = await import('../src/client/deps');
  initFreshClientApi(routedApi as unknown as KimiWebApi);
  setFreshKimiClientDeps({ t: (key) => key });

  const workspaces = opts.sshBackground === true
    ? [
        { id: 'ws-remote', root: '/remote/workspace', name: 'Remote', sessionCount: 2, hostId: 'ssh-remote' },
        { id: 'ws-local', root: '/workspace', name: 'Local', sessionCount: 1 },
      ]
    : [{ id: 'ws1', root: '/workspace', name: 'Workspace', sessionCount: 2 }];
  const localModels = opts.sshBackground === true
    ? [{ id: 'local-custom', provider: 'custom-openai', model: 'local-custom', maxContextSize: 128000 }]
    : [{ id: 'k2', provider: MANAGED_KIMI_CODE_PROVIDER_ID, model: 'k2', maxContextSize: 200000 }];
  const api: Partial<KimiWebApi> = {
    getAuth: vi.fn(async () => ({
      modelsReady: true,
      providersCount: 1,
      managedProvider: opts.managedAuth === true ? { status: 'authenticated' } : null,
    })),
    getUserInfo: vi.fn(async () => ({
      kind: 'ok' as const,
      userInfo: {
        userId: activeUserId,
        nickname: 'Tester',
        status: 'active',
        region: 'mainland-cn',
        userLevel: 1,
        userLevelName: 'Pro',
        domain: 0,
        domainName: '',
        ...(activeWorkspaceKey === 'personal' ? {} : { workspaceName: 'Biz' }),
      },
    })),
    listManagedWorkspaces: vi.fn(async () => ({
      kind: 'ok' as const,
      workspaces: [
        {
          kind: 'personal' as const,
          key: 'personal',
          name: 'Personal',
          current: activeWorkspaceKey === 'personal',
          disabled: false,
          switchable: true,
          roles: [],
        },
        {
          kind: 'business' as const,
          key: 'business:b1',
          businessId: 'b1',
          name: 'Biz',
          status: 'active',
          current: activeWorkspaceKey === 'business:b1',
          disabled: false,
          switchable: true,
          roles: [],
        },
      ],
    })),
    switchManagedWorkspace: vi.fn(async (target) => {
      activeWorkspaceKey = target.kind === 'personal' ? 'personal' : `business:${target.businessId}`;
      return { kind: 'ok' as const, provider: MANAGED_KIMI_CODE_PROVIDER_ID, target };
    }),
    getHealth: vi.fn(async () => ({ status: 'ok', uptimeSec: 1 })),
    getMeta: vi.fn(async () => ({
      serverVersion: '0.0.0',
      serverId: 'server-1',
      startedAt: '2026-11-27T09:00:00.000Z',
      capabilities: {},
      openInApps: [],
      dangerousBypassAuth: false,
      experimentalFlags: { quota_auto_resume: labEnabled },
      experimentalBeta: {
        profile: 'desktop' as const,
        enabled: false,
        source: 'default' as const,
        env: 'KIMI_CODE_EXPERIMENTAL_FLAG',
      },
      experimentalFeatures: [
        {
          id: 'quota_auto_resume',
          title: 'Auto-continue when credits reset',
          description: 'Resume after quota reset',
          env: 'KIMI_CODE_EXPERIMENTAL_QUOTA_AUTO_RESUME',
          stage: 'experimental' as const,
          effectTiming: 'immediate' as const,
          enabled: labEnabled,
          active: labEnabled,
          source: labEnabled ? ('config' as const) : ('default' as const),
          ...(labEnabled ? { configValue: true } : {}),
        },
      ],
      backend: 'v2' as const,
    })),
    getConfig: vi.fn(async () => ({
      providers: {},
      defaultModel: opts.sshBackground === true ? 'local-custom' : 'k2',
    })),
    setConfig: vi.fn(async (patch: { experimental?: { desktop?: Record<string, boolean> } }) => {
      if (patch.experimental?.desktop?.['quota_auto_resume'] !== undefined) {
        labEnabled = patch.experimental.desktop['quota_auto_resume'];
      }
      return {
        providers: {},
        defaultModel: opts.sshBackground === true ? 'local-custom' : 'k2',
      };
    }),
    listModels: vi.fn(async () => localModels),
    listProviders: vi.fn(async () => []),
    listWorkspaces: vi.fn(async () => workspaces),
    getWorkspaceTrust: vi.fn(async () => ({ trusted: opts.trusted ?? true })),
    getFsHome: vi.fn(async () => ({ home: '/home/test', recentRoots: [] })),
    listSessions: vi.fn(async () => ({ items: sessions, hasMore: false, nextPageToken: null, total: sessions.length })),
    listSessionGroups: vi.fn(async () => ({
      groups: workspaces.map((w) => {
        const groupSessions = sessions.filter((s) => (s.workspaceId ?? 'ws1') === w.id);
        const visible = opts.initialGroupLimit === undefined ? groupSessions : groupSessions.slice(0, opts.initialGroupLimit);
        return {
          workspaceId: w.id,
          sessions: visible.map((s) => ({ ...s, lastPrompt: 'hi' })),
          total: groupSessions.length,
        };
      }),
      hasMore: false,
      nextPageToken: null,
      total: sessions.length,
    })),
    updateSession: vi.fn(async (id: string, patch: { model?: string }) => {
      const target = sessions.find((s) => s.id === id);
      if (target !== undefined && patch.model !== undefined) target.model = patch.model;
      return sessionProfileOf(target ?? clientSession(id));
    }),
    getSession: vi.fn(async (id: string) => wireSessionOf(sessions.find((s) => s.id === id) ?? clientSession(id))),
    getSessionProfile: vi.fn(async (id: string) =>
      sessionProfileOf(sessions.find((s) => s.id === id) ?? clientSession(id)),
    ),
    getSessionGoal: vi.fn(async () => null),
    getSessionWarnings: vi.fn(async () => []),
    getGitStatus: vi.fn(async () => ({ branch: '', ahead: 0, behind: 0, entries: {}, additions: 0, deletions: 0, pullRequest: null })),
    listSkills: vi.fn(async () => []),
    listSkillsForWorkspace: vi.fn(async () => []),
    generateSessionTitle: vi.fn(async () => null),
    predictNextPrompt: vi.fn(async () => null),
    cancelPromptPrediction: vi.fn(async () => true),
    getFileUrl: (fileId: string) => `file:${fileId}`,
    getUsage,
    getAgentTurns,
    submitPrompt,
    abortPrompt,
    cancelSession,
    compactSession: vi.fn(async () => {}),
    undoSession: vi.fn(async () => ({})),
    connectEvents: vi.fn((next: KimiEventHandlers) => {
      handlers = next;
      return connection;
    }),
  };
  for (const key of Object.keys(clientApiMock)) delete clientApiMock[key];
  Object.assign(clientApiMock, api);

  const { useKimiWebClient } = await import('../src/client/useKimiWebClient');
  const { useQuotaAutoResume } = await import('@moonshot-ai/app-core/composables');
  const { configStore } = await import('../src/stores/config');
  const { modelsStore } = await import('../src/stores/models');
  const { modeStore } = await import('../src/stores/mode');
  const { permissionsStore } = await import('../src/stores/permissions');
  const { promptStore } = await import('../src/stores/prompt');
  const { sessionsStore } = await import('../src/stores/sessions');
  const { warningsStore } = await import('../src/stores/warnings');
  const { workspacesStore } = await import('../src/stores/workspaces');
  const { sessionRuntimeStore } = await import('../src/stores/sessionRuntime');
  const client = useKimiWebClient();
  await client.load();
  await client.selectSession('s1');
  await vi.waitFor(() => expect(client.sessionLoading.value).toBe(false));

  const startLiveTurn = (
    sid: string,
    turnId: string,
    promptId?: string,
    metadata?: Record<string, unknown>,
  ) => {
    latestTurnBySession.set(sid, turnId);
    if (promptId === undefined) openerPromptBySession.delete(sid);
    else openerPromptBySession.set(sid, promptId);
    handlers!.onAgentState?.(sid, 'main', agentState('running'));
    handlers!.onConversation?.(sid, 'main', {
      type: 'turn.started',
      turn: { ...failedHeader, turn_id: turnId, status: 'running', outcome: undefined, error: undefined },
    });
    if (promptId !== undefined) {
      handlers!.onConversation?.(sid, 'main', {
        type: 'item.started',
        turn_id: turnId,
        item: openerItem(promptId, metadata),
      });
    }
  };
  const failLiveTurn = (sid: string, turnId: string, error: ConversationError = QUOTA_403) => {
    handlers!.onConversation?.(sid, 'main', {
      type: 'turn.ended',
      turn: { ...failedHeader, turn_id: turnId, error },
    });
    handlers!.onAgentState?.(sid, 'main', agentState('idle'));
  };
  const endLiveTurn = (sid: string, turn: ConversationTurnHeader) => {
    handlers!.onConversation?.(sid, 'main', { type: 'turn.ended', turn });
    handlers!.onAgentState?.(sid, 'main', agentState('idle'));
  };
  const setAgentStatus = (sid: string, status: AppAgentState['status']) => {
    handlers!.onAgentState?.(sid, 'main', agentState(status));
  };
  const removeTurns = (sid: string, turnIds: string[]) => {
    handlers!.onConversation?.(sid, 'main', { type: 'turns.removed', turn_ids: turnIds });
  };
  const deleteSession = (sid: string) => {
    handlers!.onEvent({ type: 'sessionDeleted', sessionId: sid }, { sessionId: sid });
  };
  const pushTurnsPage = (sid: string, turns: ConversationTurnHeader[]) => {
    handlers!.onConversation?.(sid, 'main', {
      type: 'turns',
      turns: turns.map((turn) => ({ ...turn, items: [] })),
      has_more: false,
    });
  };

  return {
    client,
    api,
    remoteApi,
    sessions,
    storage,
    connection,
    setExternalWorkspaceKey: (key: string) => {
      activeWorkspaceKey = key;
    },
    setExternalUserId: (id: string) => {
      activeUserId = id;
    },
    getUsage,
    remoteGetUsage,
    remoteListModels,
    remoteGetUserInfo,
    remoteListManagedWorkspaces,
    setRemoteUserId: (id: string) => {
      remoteUserId = id;
    },
    setRemoteWorkspaceKey: (key: string) => {
      remoteWorkspaceKey = key;
    },
    getAgentTurns,
    releaseTurnLookups: () => {
      for (const release of pendingTurnLookups.splice(0)) release();
    },
    submitPrompt,
    abortPrompt,
    cancelSession,
    startLiveTurn,
    failLiveTurn,
    endLiveTurn,
    emitConversation: (sid: string, frame: Parameters<NonNullable<KimiEventHandlers['onConversation']>>[2]) => {
      handlers!.onConversation?.(sid, 'main', frame);
    },
    setAgentStatus,
    removeTurns,
    deleteSession,
    pushTurnsPage,
    useQuotaAutoResume,
    configStore: configStore(),
    modelsStore: modelsStore(),
    modeStore: modeStore(),
    permissionsStore: permissionsStore(),
    promptStore: promptStore(),
    sessionsStore: sessionsStore(),
    warningsStore: warningsStore(),
    workspacesStore: workspacesStore(),
    sessionRuntimeStore: sessionRuntimeStore(),
  };
}

describe('useKimiWebClient quota auto-resume wiring', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(BASE_MS);
    stubWebLocks();
  });

  afterEach(() => {
    vi.useRealTimers();
    resetClientApi();
    resetKimiClientDeps();
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it('never arms from initial history pages, even when the latest historical turn failed on quota', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({
      enabled: true,
      historyFailed: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    await flushAsync();
    await vi.advanceTimersByTimeAsync(2 * 60 * 60 * 1000);
    expect(h.getUsage).not.toHaveBeenCalled();
    expect(h.submitPrompt).not.toHaveBeenCalled();
  });

  it('resumes a live 403 quota failure as a user bubble even after switching to another session', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({
      enabled: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    h.startLiveTurn('s1', 't-live');
    h.failLiveTurn('s1', 't-live');
    await flushAsync();
    expect(h.getUsage).toHaveBeenCalledTimes(1);

    await h.client.selectSession('s2');
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    expect(h.submitPrompt).toHaveBeenCalledTimes(1);
    const [sid, submission] = h.submitPrompt.mock.calls[0]!;
    expect(sid).toBe('s1');
    expect(submission.content).toEqual([{ type: 'text', text: 'conversation.quotaAutoResumePrompt' }]);
    expect(submission.metadata).toEqual({
      kimi_quota_auto_resume: { turnId: 't-live', resetAt },
    });
  });

  it('anchors reconnect-replayed quota failures to turn ended_at', async () => {
    const resetAt = new Date(BASE_MS + 10 * 60 * 60 * 1000).toISOString();
    const h = await bootClient({
      enabled: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    h.startLiveTurn('s1', 't-replay');
    h.setAgentStatus('s1', 'idle');
    h.pushTurnsPage('s1', [
      {
        turn_id: 't-replay',
        ordinal: 0,
        kind: 'agent',
        status: 'ended',
        outcome: 'failed',
        started_at: new Date(BASE_MS - 20 * 60 * 60 * 1000 - 30_000).toISOString(),
        ended_at: new Date(BASE_MS - 20 * 60 * 60 * 1000).toISOString(),
        steps: [],
        error: QUOTA_403,
      },
    ]);
    await flushAsync();
    expect(h.getUsage).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(10 * 60 * 60 * 1000 + 15_000);
    expect(h.submitPrompt).not.toHaveBeenCalled();
  });

  it('retains running background sessions across parked pool trimming while auto-resume is enabled', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({
      enabled: true,
      sessionCount: 7,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    h.startLiveTurn('s1', 't-bg');
    for (const sid of ['s2', 's3', 's4', 's5', 's6']) {
      await h.client.selectSession(sid);
      await flushAsync();
    }
    expect(h.connection.unsubscribeConversation).not.toHaveBeenCalledWith('s1', ['main']);

    h.failLiveTurn('s1', 't-bg');
    await flushAsync();
    expect(h.getUsage).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    expect(h.submitPrompt).toHaveBeenCalledTimes(1);
    expect(h.submitPrompt.mock.calls[0]![0]).toBe('s1');
  });

  it('resubscribes evicted running sessions when auto-resume is enabled after parking', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({
      enabled: false,
      sessionCount: 7,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    for (const sid of ['s2', 's3', 's4', 's5', 's6', 's7']) {
      await h.client.selectSession(sid);
      await flushAsync();
    }
    expect(h.connection.unsubscribeConversation).toHaveBeenCalledWith('s1', ['main']);

    h.sessionsStore.updateSession('s1', (s) => ({ ...s, busy: true, mainTurnActive: true }));
    expect(await h.configStore.setExperimentalFlag('quota_auto_resume', true)).toBe(true);
    await flushAsync();
    expect(h.connection.subscribeConversation).toHaveBeenCalledWith('s1', 'main');

    h.startLiveTurn('s1', 't-late-enable');
    h.failLiveTurn('s1', 't-late-enable');
    await flushAsync();
    expect(h.getUsage).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    expect(h.submitPrompt).toHaveBeenCalledTimes(1);
    expect(h.submitPrompt.mock.calls[0]![0]).toBe('s1');
  });

  it('pins an already-running loaded turn when the lab switch is enabled mid-turn', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({
      enabled: false,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    h.startLiveTurn('s1', 't-running-at-enable');
    await flushAsync();
    expect(await h.configStore.setExperimentalFlag('quota_auto_resume', true)).toBe(true);
    await flushAsync();

    h.failLiveTurn('s1', 't-running-at-enable');
    await flushAsync();
    expect(h.getUsage).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    expect(h.submitPrompt).toHaveBeenCalledTimes(1);
    expect(h.submitPrompt.mock.calls[0]![0]).toBe('s1');
  });

  it('pins a running background turn delivered by prefetch after the lab switch is enabled', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({
      enabled: false,
      sessionCount: 7,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    for (const sid of ['s2', 's3', 's4', 's5', 's6', 's7']) {
      await h.client.selectSession(sid);
      await flushAsync();
    }
    expect(h.connection.unsubscribeConversation).toHaveBeenCalledWith('s1', ['main']);
    vi.mocked(h.connection.subscribeConversation).mockImplementation((sid: string) => {
      if (sid !== 's1') return;
      queueMicrotask(() => {
        h.emitConversation('s1', {
          type: 'turns',
          turns: [
            {
              turn_id: 't-prefetched-running',
              ordinal: 0,
              kind: 'agent',
              status: 'running',
              started_at: new Date(BASE_MS - 1_000).toISOString(),
              steps: [],
              items: [],
            },
          ],
          has_more: false,
        });
      });
    });
    h.sessionsStore.updateSession('s1', (s) => ({ ...s, busy: true, mainTurnActive: true }));
    expect(await h.configStore.setExperimentalFlag('quota_auto_resume', true)).toBe(true);
    await flushAsync();

    h.endLiveTurn('s1', {
      turn_id: 't-prefetched-running',
      ordinal: 0,
      kind: 'agent',
      status: 'ended',
      outcome: 'failed',
      started_at: new Date(BASE_MS - 1_000).toISOString(),
      ended_at: new Date(BASE_MS).toISOString(),
      steps: [],
      error: QUOTA_403,
    });
    await flushAsync();
    expect(h.getUsage).toHaveBeenCalledTimes(1);
    expect(JSON.parse(h.storage.get(STORAGE_KEYS.quotaAutoResumePending)!)).toMatchObject({
      sessionId: 's1',
      failedTurnId: 't-prefetched-running',
    });
  });

  it('cancels when a new turn starts in the failed session or when the lab switch is turned off', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({
      enabled: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    h.startLiveTurn('s1', 't1');
    h.failLiveTurn('s1', 't1');
    await flushAsync();
    h.startLiveTurn('s1', 't2');
    await vi.advanceTimersByTimeAsync(2 * 60 * 60 * 1000);
    expect(h.submitPrompt).not.toHaveBeenCalled();

    h.failLiveTurn('s1', 't2');
    await flushAsync();
    expect(h.useQuotaAutoResume().quotaAutoResumeEnabled.value).toBe(true);
    expect(await h.configStore.setExperimentalFlag('quota_auto_resume', false)).toBe(true);
    expect(h.useQuotaAutoResume().quotaAutoResumeEnabled.value).toBe(false);
    await flushAsync();
    await vi.advanceTimersByTimeAsync(2 * 60 * 60 * 1000);
    expect(h.submitPrompt).not.toHaveBeenCalled();
  });

  it('keeps the armed session when another session starts a turn, and cancels on undo or delete', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({
      enabled: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    h.startLiveTurn('s1', 't1');
    h.failLiveTurn('s1', 't1');
    await flushAsync();

    h.startLiveTurn('s2', 'other-1');
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    expect(h.submitPrompt).toHaveBeenCalledTimes(1);

    vi.resetModules();
    const undone = await bootClient({
      enabled: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    undone.startLiveTurn('s1', 't1');
    undone.failLiveTurn('s1', 't1');
    await flushAsync();
    undone.removeTurns('s1', ['t1']);
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    expect(undone.submitPrompt).not.toHaveBeenCalled();

    vi.resetModules();
    const deleted = await bootClient({
      enabled: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    deleted.startLiveTurn('s1', 't1');
    deleted.failLiveTurn('s1', 't1');
    await flushAsync();
    deleted.deleteSession('s1');
    await flushAsync();
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    expect(deleted.submitPrompt).not.toHaveBeenCalled();
  });

  it('cancels an armed quota resume synchronously when archive or delete starts', async () => {
    for (const action of ['archive', 'delete'] as const) {
      const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
      const h = await bootClient({
        enabled: true,
        usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
      });
      h.startLiveTurn('s1', 't1');
      h.failLiveTurn('s1', 't1');
      await flushAsync();
      expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).not.toBeNull();

      let releaseLifecycle!: () => void;
      const gate = new Promise<void>((resolve) => {
        releaseLifecycle = resolve;
      });
      const archiveSession = vi.fn(async () => {
        await gate;
        return { archived: true as const };
      });
      const deleteSession = vi.fn(async () => {
        await gate;
        return { deleted: true };
      });
      clientApiMock.archiveSession = archiveSession;
      clientApiMock.deleteSession = deleteSession;

      const lifecycle =
        action === 'archive' ? h.client.archiveSession('s1') : h.client.deleteSession('s1');
      expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).toBeNull();
      expect(action === 'archive' ? archiveSession : deleteSession).toHaveBeenCalledWith('s1');

      releaseLifecycle();
      await lifecycle;
      await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
      expect(h.submitPrompt).not.toHaveBeenCalled();
    }
  });

  it('skips auto-resume when Plan mode is armed before or during the resume check', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({
      enabled: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    h.startLiveTurn('s1', 't-plan-armed');
    h.failLiveTurn('s1', 't-plan-armed');
    await flushAsync();
    h.modeStore.setPlanMode(true);
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    expect(h.submitPrompt).not.toHaveBeenCalled();
    expect(h.modeStore.planArmedBySession.s1).toBe(true);
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).toBeNull();

    vi.resetModules();
    const deferred = await bootClient({
      enabled: true,
      deferTurns: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    deferred.startLiveTurn('s1', 't-plan-late');
    deferred.failLiveTurn('s1', 't-plan-late');
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    expect(deferred.getAgentTurns).toHaveBeenCalled();
    deferred.modeStore.setPlanMode(true);
    deferred.releaseTurnLookups();
    await vi.advanceTimersByTimeAsync(15_000);
    expect(deferred.submitPrompt).not.toHaveBeenCalled();
    expect(deferred.modeStore.planArmedBySession.s1).toBe(true);
  });

  it('skips auto-resume when Goal mode is armed during the quota wait', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({
      enabled: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    h.startLiveTurn('s1', 't-goal-armed');
    h.failLiveTurn('s1', 't-goal-armed');
    await flushAsync();
    h.modeStore.setGoalMode(true);
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    expect(h.submitPrompt).not.toHaveBeenCalled();
    expect(h.modeStore.goalModeBySession.s1).toBe(true);
  });

  it('revalidates the session model from the server before submitting when local state is stale', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({
      enabled: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    h.modelsStore.setModels([
      { id: 'k2', provider: MANAGED_KIMI_CODE_PROVIDER_ID, model: 'k2', maxContextSize: 200000 },
      { id: 'local-custom', provider: 'custom-openai', model: 'local-custom', maxContextSize: 128000 },
    ]);
    h.sessionsStore.updateSession('s1', (s) => ({ ...s, model: 'k2' }));
    h.startLiveTurn('s1', 't-stale');
    h.failLiveTurn('s1', 't-stale');
    await flushAsync();

    h.sessions[0] = { ...h.sessions[0]!, model: 'local-custom' };
    expect(h.sessionsStore.sessions.find((s) => s.id === 's1')?.model).not.toBe('local-custom');
    expect((await h.api.getSessionProfile!('s1')).agent.model).toBe('local-custom');
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    expect(h.api.getSessionProfile).toHaveBeenCalledWith('s1', expect.objectContaining({ background: true }));
    expect(h.submitPrompt).not.toHaveBeenCalled();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).toBeNull();

    vi.resetModules();
    const late = await bootClient({
      enabled: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    late.modelsStore.setModels([
      { id: 'k2', provider: MANAGED_KIMI_CODE_PROVIDER_ID, model: 'k2', maxContextSize: 200000 },
      { id: 'local-custom', provider: 'custom-openai', model: 'local-custom', maxContextSize: 128000 },
    ]);
    late.startLiveTurn('s1', 't-late-switch');
    late.failLiveTurn('s1', 't-late-switch');
    await flushAsync();

    let releaseProfile!: (value: AppSessionProfileUpdate) => void;
    vi.mocked(late.api.updateSession!).mockImplementationOnce(
      () =>
        new Promise<AppSessionProfileUpdate>((resolve) => {
          releaseProfile = resolve;
        }),
    );
    late.permissionsStore.setPermission('manual');
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    await flushAsync();
    expect(late.api.updateSession).toHaveBeenCalledWith('s1', { permissionMode: 'manual' });

    late.sessions[0] = { ...late.sessions[0]!, model: 'local-custom' };
    releaseProfile(sessionProfileOf(clientSession('s1')));
    await flushAsync();
    expect(late.submitPrompt).not.toHaveBeenCalled();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).toBeNull();
  });

  it('restores a persisted reservation after a renderer reload and still verifies account identity', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const first = await bootClient({
      enabled: true,
      managedAuth: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    first.startLiveTurn('s1', 't0');
    first.failLiveTurn('s1', 't0');
    await flushAsync();
    expect(first.storage.get(STORAGE_KEYS.quotaAutoResumePending)).toContain('t0');

    vi.clearAllTimers();
    vi.setSystemTime(BASE_MS);
    const reloaded = await bootClient({
      enabled: true,
      managedAuth: true,
      usage: quotaOk({ limit5h: { usedRatio: 0.1 } }),
      storage: first.storage,
    });
    await flushAsync();
    expect(JSON.parse(reloaded.storage.get(STORAGE_KEYS.quotaAutoResumePending)!)).toMatchObject({
      sessionId: 's1',
      failedTurnId: 't0',
      resetAt,
    });

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    await flushAsync();
    expect(reloaded.submitPrompt).toHaveBeenCalledTimes(1);
    expect(reloaded.submitPrompt.mock.calls[0]![0]).toBe('s1');
    expect(reloaded.storage.get(STORAGE_KEYS.quotaAutoResumePending)).toBeUndefined();

    vi.clearAllTimers();
    vi.setSystemTime(BASE_MS);
    vi.resetModules();
    const second = await bootClient({
      enabled: true,
      managedAuth: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    second.startLiveTurn('s1', 't0');
    second.failLiveTurn('s1', 't0');
    await flushAsync();

    vi.clearAllTimers();
    vi.setSystemTime(BASE_MS);
    const switched = await bootClient({
      enabled: true,
      managedAuth: true,
      usage: quotaOk({ limit5h: { usedRatio: 0.1 } }),
      storage: second.storage,
    });
    await flushAsync();
    switched.setExternalUserId('u-other');
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    await flushAsync();
    expect(switched.submitPrompt).not.toHaveBeenCalled();
    expect(switched.storage.get(STORAGE_KEYS.quotaAutoResumePending)).toBeUndefined();
  });

  it('fails closed on reload when the account changed while closed or the stored identity is missing', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const first = await bootClient({
      enabled: true,
      sshBackground: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    first.startLiveTurn('s1', 't0');
    first.failLiveTurn('s1', 't0');
    await flushAsync();
    const rawRecord = first.storage.get(STORAGE_KEYS.quotaAutoResumePending)!;
    expect(JSON.parse(rawRecord)).toMatchObject({
      identity: JSON.stringify(['ssh-u1', 'personal', 'k2']),
    });

    vi.clearAllTimers();
    vi.setSystemTime(BASE_MS);
    const signedIntoOther = await bootClient({
      enabled: true,
      sshBackground: true,
      initialRemoteUserId: 'ssh-u2',
      usage: quotaOk({ limit5h: { usedRatio: 0.1 } }),
      storage: first.storage,
    });
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    await flushAsync();
    expect(signedIntoOther.submitPrompt).not.toHaveBeenCalled();
    expect(signedIntoOther.storage.get(STORAGE_KEYS.quotaAutoResumePending)).toBeUndefined();

    vi.clearAllTimers();
    vi.setSystemTime(BASE_MS);
    const stored = JSON.parse(rawRecord);
    delete stored.identity;
    first.storage.set(STORAGE_KEYS.quotaAutoResumePending, JSON.stringify(stored));
    const missingIdentity = await bootClient({
      enabled: true,
      sshBackground: true,
      usage: quotaOk({ limit5h: { usedRatio: 0.1 } }),
      storage: first.storage,
    });
    await flushAsync();
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    await flushAsync();
    expect(missingIdentity.submitPrompt).not.toHaveBeenCalled();
    expect(missingIdentity.storage.get(STORAGE_KEYS.quotaAutoResumePending)).toBeUndefined();

    vi.clearAllTimers();
    vi.setSystemTime(BASE_MS);
    const modelLessRecord = JSON.parse(rawRecord);
    modelLessRecord.identity = JSON.stringify(['ssh-u1', 'personal']);
    first.storage.set(STORAGE_KEYS.quotaAutoResumePending, JSON.stringify(modelLessRecord));
    const missingPinnedModel = await bootClient({
      enabled: true,
      sshBackground: true,
      usage: quotaOk({ limit5h: { usedRatio: 0.1 } }),
      storage: first.storage,
    });
    await flushAsync();
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    await flushAsync();
    expect(missingPinnedModel.submitPrompt).not.toHaveBeenCalled();
    expect(missingPinnedModel.storage.get(STORAGE_KEYS.quotaAutoResumePending)).toBeUndefined();
  });

  it('re-settles profile writes that start while the final server session refresh is pending', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({
      enabled: true,
      managedAuth: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    h.startLiveTurn('s1', 't-final-refresh');
    h.failLiveTurn('s1', 't-final-refresh');
    await flushAsync();

    let getProfileCalls = 0;
    let releaseRefresh!: (value: AppSessionProfile) => void;
    const finalRefresh = vi.fn(
      () =>
        new Promise<AppSessionProfile>((resolve) => {
          releaseRefresh = resolve;
        }),
    );
    vi.mocked(h.api.getSessionProfile!).mockImplementation(async (id: string) => {
      getProfileCalls += 1;
      if (getProfileCalls === 3) return finalRefresh();
      return sessionProfileOf(h.sessions.find((s) => s.id === id) ?? clientSession(id));
    });
    let releaseProfile!: (value: AppSessionProfileUpdate) => void;
    let profileStarted = false;
    vi.mocked(h.api.updateSession!).mockImplementationOnce(
      () =>
        new Promise<AppSessionProfileUpdate>((resolve) => {
          profileStarted = true;
          releaseProfile = resolve;
        }),
    );

    const advance = vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    await vi.waitFor(() => expect(finalRefresh).toHaveBeenCalledTimes(1));
    h.permissionsStore.setPermission('manual');
    await vi.waitFor(() => expect(profileStarted).toBe(true));
    releaseRefresh(sessionProfileOf(clientSession('s1')));
    await flushAsync();
    expect(h.submitPrompt).not.toHaveBeenCalled();

    releaseProfile(sessionProfileOf(clientSession('s1')));
    await advance;
    await flushAsync();
    expect(h.api.updateSession).toHaveBeenCalledWith('s1', { permissionMode: 'manual' });
    expect(h.submitPrompt).toHaveBeenCalledTimes(1);
  });

  it('rechecks SSH account identity after the final server session refresh', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({
      enabled: true,
      sshBackground: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    h.startLiveTurn('s1', 't-ssh-final');
    h.failLiveTurn('s1', 't-ssh-final');
    await flushAsync();

    let getProfileCalls = 0;
    let releaseRefresh!: (value: AppSessionProfile) => void;
    const finalRefresh = vi.fn(
      () =>
        new Promise<AppSessionProfile>((resolve) => {
          releaseRefresh = resolve;
        }),
    );
    vi.mocked(h.remoteApi.getSessionProfile!).mockImplementation(async (id: string) => {
      getProfileCalls += 1;
      if (getProfileCalls === 3) return finalRefresh();
      return sessionProfileOf(h.sessions.find((s) => s.id === id) ?? clientSession(id));
    });

    const advance = vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    await vi.waitFor(() => expect(finalRefresh).toHaveBeenCalledTimes(1));
    h.setRemoteUserId('ssh-u2');
    releaseRefresh(sessionProfileOf(h.sessions[0]!));
    await advance;
    await flushAsync();
    expect(h.submitPrompt).not.toHaveBeenCalled();
    expect(h.storage.get(STORAGE_KEYS.quotaAutoResumePending)).toBeUndefined();
  });

  it('revalidates the server session model after the final account identity lookup', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({
      enabled: true,
      managedAuth: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    h.modelsStore.setModels([
      { id: 'k2', provider: MANAGED_KIMI_CODE_PROVIDER_ID, model: 'k2', maxContextSize: 200000 },
      { id: 'local-custom', provider: 'custom-openai', model: 'local-custom', maxContextSize: 128000 },
    ]);
    h.startLiveTurn('s1', 't-remote-model-swap');
    h.failLiveTurn('s1', 't-remote-model-swap');
    await flushAsync();

    let profileCalls = 0;
    let holdIdentity = false;
    let identityHeld = false;
    let releaseIdentity!: () => void;
    vi.mocked(h.api.getSessionProfile!).mockImplementation(async (id: string) => {
      profileCalls += 1;
      if (profileCalls === 3) holdIdentity = true;
      return sessionProfileOf(h.sessions.find((s) => s.id === id) ?? clientSession(id));
    });
    const baseListWorkspaces = h.api.listManagedWorkspaces!.getMockImplementation()!;
    vi.mocked(h.api.listManagedWorkspaces!).mockImplementation(async () => {
      if (holdIdentity) {
        holdIdentity = false;
        identityHeld = true;
        await new Promise<void>((resolve) => {
          releaseIdentity = resolve;
        });
      }
      return baseListWorkspaces();
    });

    const advance = vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    await vi.waitFor(() => expect(identityHeld).toBe(true));
    expect(profileCalls).toBe(3);
    h.sessions[0] = { ...h.sessions[0]!, model: 'local-custom' };
    releaseIdentity();
    await advance;
    await flushAsync();

    expect(profileCalls).toBe(4);
    expect(h.submitPrompt).not.toHaveBeenCalled();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).toBeNull();
  });

  it('rejects a newer remote turn completed while the first final profile snapshot is pending', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({
      enabled: true,
      managedAuth: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    h.startLiveTurn('s1', 't-stale-turn');
    h.failLiveTurn('s1', 't-stale-turn');
    await flushAsync();

    let turnLookups = 0;
    let heldFinalRefresh = false;
    let releaseRefresh!: (value: AppSessionProfile) => void;
    let refreshReached!: () => void;
    const refreshPending = new Promise<void>((resolve) => {
      refreshReached = resolve;
    });
    vi.mocked(h.api.getSessionProfile!).mockImplementation(async (id: string) => {
      if (turnLookups >= 2 && !heldFinalRefresh) {
        heldFinalRefresh = true;
        refreshReached();
        return new Promise<AppSessionProfile>((resolve) => {
          releaseRefresh = resolve;
        });
      }
      return sessionProfileOf(h.sessions.find((s) => s.id === id) ?? clientSession(id));
    });
    const baseGetAgentTurns = h.getAgentTurns.getMockImplementation()!;
    let externalTurnCompleted = false;
    h.getAgentTurns.mockImplementation(async (sid: string) => {
      turnLookups += 1;
      const base = await baseGetAgentTurns(sid);
      if (!externalTurnCompleted) return base;
      return {
        turns: [
          ...base.turns,
          {
            turn_id: 't-external-completed',
            ordinal: 1,
            kind: 'agent' as const,
            status: 'ended' as const,
            outcome: 'completed' as const,
            started_at: new Date(BASE_MS + 60 * 60 * 1000 + 5_000).toISOString(),
            ended_at: new Date(BASE_MS + 60 * 60 * 1000 + 6_000).toISOString(),
            steps: [],
            items: [openerItem('msg_externalcompleted000000000')],
          },
        ],
        has_more: false,
      };
    });

    const advance = vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    await refreshPending;
    await flushAsync();
    externalTurnCompleted = true;
    releaseRefresh(sessionProfileOf(h.sessions[0]!));
    await advance;
    await flushAsync();

    expect(h.submitPrompt).not.toHaveBeenCalled();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).toBeNull();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed)).toBeNull();
  });

  it('skips when the workspace is untrusted or the session became busy before reset', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const untrusted = await bootClient({
      enabled: true,
      trusted: false,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    untrusted.startLiveTurn('s1', 't1');
    untrusted.failLiveTurn('s1', 't1');
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    expect(untrusted.submitPrompt).not.toHaveBeenCalled();

    vi.resetModules();
    const busy = await bootClient({
      enabled: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    busy.startLiveTurn('s1', 't1');
    busy.failLiveTurn('s1', 't1');
    await flushAsync();
    busy.setAgentStatus('s1', 'running');
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    expect(busy.submitPrompt).not.toHaveBeenCalled();
  });
});

describe('useQuotaAutoResume canonical flag sync', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it('reads and writes quota_auto_resume through configStore without localStorage, follows server meta, and migrates legacy opt-in', async () => {
    const storage = stubStorage();
    let enabled = false;
    let source: 'default' | 'config' | 'env' = 'default';
    const setConfig = vi.fn(async (patch: { experimental?: { desktop?: Record<string, boolean> } }) => {
      if (patch.experimental?.desktop?.['quota_auto_resume'] !== undefined) {
        enabled = patch.experimental.desktop['quota_auto_resume'];
        if (source !== 'env') source = 'config';
      }
      return { providers: {} };
    });
    const getMeta = vi.fn(async () => ({
      serverVersion: '0.0.0',
      serverId: 'server-1',
      startedAt: '2026-11-27T09:00:00.000Z',
      capabilities: {},
      openInApps: [],
      dangerousBypassAuth: false,
      experimentalFlags: { quota_auto_resume: enabled },
      experimentalBeta: {
        profile: 'desktop' as const,
        enabled: false,
        source: 'default' as const,
        env: 'KIMI_CODE_EXPERIMENTAL_FLAG',
      },
      experimentalFeatures: [
        {
          id: 'quota_auto_resume',
          title: 'Auto-continue when credits reset',
          description: 'Resume after quota reset',
          env: 'KIMI_CODE_EXPERIMENTAL_QUOTA_AUTO_RESUME',
          stage: 'experimental' as const,
          effectTiming: 'immediate' as const,
          enabled,
          active: enabled,
          source,
          ...(source === 'default' ? {} : { configValue: enabled }),
        },
      ],
      backend: 'v2' as const,
    }));
    vi.resetModules();
    const { initClientApi } = await import('../src/client/api');
    const { configStore } = await import('../src/stores/config');
    const { useQuotaAutoResume } = await import('@moonshot-ai/app-core/composables');
    initClientApi({ getMeta, setConfig } as unknown as KimiWebApi);

    await configStore().refreshServerMeta();
    expect(useQuotaAutoResume().quotaAutoResumeEnabled.value).toBe(false);

    expect(await configStore().setExperimentalFlag('quota_auto_resume', true)).toBe(true);
    expect(setConfig).toHaveBeenCalledWith({ experimental: { desktop: { quota_auto_resume: true } } });
    expect(useQuotaAutoResume().quotaAutoResumeEnabled.value).toBe(true);
    expect(storage.has(STORAGE_KEYS.quotaAutoResume)).toBe(false);

    enabled = false;
    source = 'env';
    await configStore().refreshServerMeta();
    expect(useQuotaAutoResume().quotaAutoResumeEnabled.value).toBe(false);

    source = 'default';
    storage.set(STORAGE_KEYS.quotaAutoResume, 'true');
    await configStore().refreshServerMeta();
    expect(setConfig).toHaveBeenCalledWith({ experimental: { desktop: { quota_auto_resume: true } } });
    expect(useQuotaAutoResume().quotaAutoResumeEnabled.value).toBe(true);
    expect(storage.has(STORAGE_KEYS.quotaAutoResume)).toBe(false);
  });
});

describe('useKimiWebClient quota auto-resume edge cases', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(BASE_MS);
    stubWebLocks();
  });

  afterEach(() => {
    vi.useRealTimers();
    resetClientApi();
    resetKimiClientDeps();
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it('keeps retrying cross-tab cleanup when abort runs before the dispatch POST registers', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const first = await bootClient({
      enabled: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    first.startLiveTurn('s1', 't1');
    first.failLiveTurn('s1', 't1');
    await flushAsync();

    let releasePost!: () => void;
    let postStarted!: () => void;
    const postPending = new Promise<void>((resolve) => {
      postStarted = resolve;
    });
    const postGate = new Promise<void>((resolve) => {
      releasePost = resolve;
    });
    first.submitPrompt.mockImplementationOnce(async (_sid, input) => {
      postStarted();
      await postGate;
      return { promptId: input.promptId!, userMessageId: input.promptId!, status: 'queued' };
    });

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    await postPending;
    const rawDispatched = first.storage.get(STORAGE_KEYS.quotaAutoResumePending);
    expect(rawDispatched).toBeDefined();
    expect(JSON.parse(rawDispatched!).dispatchedAt).toBeDefined();

    vi.resetModules();
    const second = await bootClient({
      enabled: false,
      usage: quotaOk({ limit5h: { usedRatio: 0.1 } }),
    });
    second.abortPrompt.mockRejectedValue(new DaemonApiError({ code: 40402, msg: 'prompt not found', requestId: 'r1' }));
    second.storage.set(STORAGE_KEYS.quotaAutoResumePending, rawDispatched!);
    expect(await second.configStore.setExperimentalFlag('quota_auto_resume', true)).toBe(true);
    await flushAsync();
    expect(second.abortPrompt).not.toHaveBeenCalled();
    expect(second.storage.get(STORAGE_KEYS.quotaAutoResumePending)).toBe(rawDispatched);

    expect(await second.configStore.setExperimentalFlag('quota_auto_resume', false)).toBe(true);
    await flushAsync();
    expect(second.abortPrompt).toHaveBeenCalledTimes(1);
    expect(second.storage.get(STORAGE_KEYS.quotaAutoResumePending)).toBe(rawDispatched);

    await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_RETRY_DELAYS_MS[0]!);
    await flushAsync();
    expect(second.abortPrompt).toHaveBeenCalledTimes(2);
    expect(second.storage.get(STORAGE_KEYS.quotaAutoResumePending)).toBe(rawDispatched);

    second.abortPrompt.mockResolvedValue({ aborted: true });
    await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_RETRY_DELAYS_MS[1]!);
    await flushAsync();
    expect(second.abortPrompt).toHaveBeenCalledTimes(3);
    expect(second.storage.get(STORAGE_KEYS.quotaAutoResumePending)).toBeUndefined();

    releasePost();
    await flushAsync();
  });

  it('routes quota and model checks through the failed SSH session host while viewing a local workspace', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({
      enabled: true,
      sshBackground: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    await flushAsync();
    h.startLiveTurn('s1', 't-ssh');
    await flushAsync();
    await h.client.selectSession('s2');
    expect(h.modelsStore.activeHostId).toBeUndefined();

    h.failLiveTurn('s1', 't-ssh');
    await flushAsync();
    expect(h.remoteListModels).toHaveBeenCalled();
    expect(h.remoteGetUsage).toHaveBeenCalledTimes(1);
    expect(h.getUsage).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    expect(h.remoteGetUsage).toHaveBeenCalledTimes(1);
    expect(h.getUsage).not.toHaveBeenCalled();
    expect(h.submitPrompt).toHaveBeenCalledTimes(1);
    expect(h.submitPrompt.mock.calls[0]![0]).toBe('s1');
  });

  it('hydrates a restored SSH reservation whose session fell outside the initial group page', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const first = await bootClient({
      enabled: true,
      sshBackground: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    await flushAsync();
    await first.client.selectSession('s3');
    await vi.waitFor(() => expect(first.client.sessionLoading.value).toBe(false));
    first.startLiveTurn('s3', 't0');
    first.failLiveTurn('s3', 't0');
    await flushAsync();
    expect(first.storage.get(STORAGE_KEYS.quotaAutoResumePending)).toBeDefined();

    vi.clearAllTimers();
    vi.setSystemTime(BASE_MS);
    const reloaded = await bootClient({
      enabled: true,
      sshBackground: true,
      initialGroupLimit: 1,
      usage: quotaOk({ limit5h: { usedRatio: 0.1 } }),
      storage: first.storage,
    });
    await flushAsync();
    expect(reloaded.sessionsStore.sessions.some((s) => s.id === 's3')).toBe(false);

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    await flushAsync();

    expect(reloaded.api.getSession).toHaveBeenCalledWith('s3', expect.objectContaining({ background: true }));
    expect(reloaded.sessionsStore.sessions.some((s) => s.id === 's3' && s.hostId === 'ssh-remote')).toBe(true);
    expect(reloaded.remoteApi.getSessionProfile).toHaveBeenCalledWith('s3', expect.objectContaining({ background: true }));
    expect(reloaded.remoteGetUserInfo).toHaveBeenCalled();
    expect(reloaded.getUsage).not.toHaveBeenCalled();
    expect(reloaded.submitPrompt).toHaveBeenCalledTimes(1);
    expect(reloaded.submitPrompt.mock.calls[0]![0]).toBe('s3');
  });

  it('releases a restored reservation without firing when the unloaded session no longer exists', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const first = await bootClient({
      enabled: true,
      sessionCount: 6,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    await flushAsync();
    await first.client.selectSession('s6');
    await vi.waitFor(() => expect(first.client.sessionLoading.value).toBe(false));
    first.startLiveTurn('s6', 't0');
    first.failLiveTurn('s6', 't0');
    await flushAsync();
    expect(first.storage.get(STORAGE_KEYS.quotaAutoResumePending)).toBeDefined();

    vi.clearAllTimers();
    vi.setSystemTime(BASE_MS);
    const reloaded = await bootClient({
      enabled: true,
      sessionCount: 6,
      initialGroupLimit: 5,
      usage: quotaOk({ limit5h: { usedRatio: 0.1 } }),
      storage: first.storage,
    });
    vi.mocked(reloaded.api.getSession!).mockImplementation(async (id: string) => {
      if (id === 's6') throw new DaemonApiError({ code: 40401, msg: 'session not found', requestId: 'req-404' });
      return wireSessionOf(reloaded.sessions.find((s) => s.id === id) ?? reloaded.sessions[0]!);
    });

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    await flushAsync();

    expect(reloaded.submitPrompt).not.toHaveBeenCalled();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).toBeNull();
  });

  it('cancels a pending SSH auto-resume when the remote host signs out or switches accounts', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const switched = await bootClient({
      enabled: true,
      sshBackground: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    switched.startLiveTurn('s1', 't-ssh');
    switched.failLiveTurn('s1', 't-ssh');
    await flushAsync();
    expect(switched.remoteGetUserInfo).toHaveBeenCalledTimes(2);

    switched.setRemoteUserId('ssh-u2');
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    expect(switched.remoteGetUserInfo).toHaveBeenCalledTimes(4);
    expect(switched.submitPrompt).not.toHaveBeenCalled();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).toBeNull();

    vi.resetModules();
    const signedOut = await bootClient({
      enabled: true,
      sshBackground: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    signedOut.startLiveTurn('s1', 't-ssh');
    signedOut.failLiveTurn('s1', 't-ssh');
    await flushAsync();
    signedOut.remoteGetUserInfo.mockResolvedValueOnce({ kind: 'error', status: 401, message: 'signed out' });
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    expect(signedOut.submitPrompt).not.toHaveBeenCalled();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).toBeNull();
  });

  it('rechecks SSH identity after the final profile wait before submitting', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({
      enabled: true,
      sshBackground: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    h.startLiveTurn('s1', 't-ssh');
    h.failLiveTurn('s1', 't-ssh');
    await flushAsync();
    expect(h.remoteGetUserInfo).toHaveBeenCalledTimes(2);

    const profileChain = h.sessionRuntimeStore.profileWriteChainBySid;
    const baseGetAgentTurns = h.getAgentTurns.getMockImplementation()!;
    let turnLookups = 0;
    h.getAgentTurns.mockImplementation(async (sid: string) => {
      turnLookups += 1;
      if (turnLookups === 2) {
        profileChain.set('s1', Promise.resolve(true));
        h.setRemoteUserId('ssh-u2');
      }
      return baseGetAgentTurns(sid);
    });

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    await flushAsync();

    expect(turnLookups).toBe(2);
    expect(h.remoteGetUserInfo).toHaveBeenCalledTimes(6);
    expect(h.submitPrompt).not.toHaveBeenCalled();
    expect(h.abortPrompt).not.toHaveBeenCalled();
    const pendingBeforeRetry = globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending);
    expect(pendingBeforeRetry).not.toBeNull();
    expect(JSON.parse(pendingBeforeRetry!).dispatchedAt).toBeUndefined();
    await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_RETRY_DELAYS_MS[0]);
    await flushAsync();
    expect(turnLookups).toBe(4);
    expect(h.remoteGetUserInfo).toHaveBeenCalledTimes(8);
    expect(h.submitPrompt).not.toHaveBeenCalled();
    expect(h.abortPrompt).not.toHaveBeenCalled();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed)).toBeNull();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).toBeNull();
  });

  it('keeps the pinned SSH identity when a second SSH quota failure is ignored while the first is pending', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({
      enabled: true,
      sshBackground: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    h.startLiveTurn('s1', 't-ssh-1');
    h.failLiveTurn('s1', 't-ssh-1');
    await flushAsync();
    expect(h.remoteGetUserInfo).toHaveBeenCalledTimes(2);

    h.startLiveTurn('s3', 't-ssh-3');
    await flushAsync();
    h.failLiveTurn('s3', 't-ssh-3');
    await flushAsync();
    expect(h.remoteGetUserInfo).toHaveBeenCalledTimes(2);

    h.setRemoteUserId('ssh-u2');
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    expect(h.remoteGetUserInfo).toHaveBeenCalledTimes(4);
    expect(h.submitPrompt).not.toHaveBeenCalled();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).toBeNull();
  });

  it('cancels a pending SSH auto-resume when the remote host switches between same-named business workspaces', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({
      enabled: true,
      sshBackground: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    h.setRemoteWorkspaceKey('business:b1');
    h.startLiveTurn('s1', 't-ssh');
    h.failLiveTurn('s1', 't-ssh');
    await flushAsync();
    expect(h.remoteListManagedWorkspaces).toHaveBeenCalledTimes(2);

    h.setRemoteWorkspaceKey('business:b2');
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    expect(h.submitPrompt).not.toHaveBeenCalled();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).toBeNull();
  });

  it('fails closed when the remote workspace switches while a live SSH turn pin is resolving', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({
      enabled: true,
      sshBackground: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    h.setRemoteWorkspaceKey('business:b1');
    const baseGetUserInfo = h.remoteGetUserInfo.getMockImplementation()!;
    let switchDuringFirstPin = true;
    h.remoteGetUserInfo.mockImplementation(async () => {
      const result = await baseGetUserInfo();
      if (switchDuringFirstPin) {
        switchDuringFirstPin = false;
        h.setRemoteWorkspaceKey('business:b2');
      }
      return result;
    });
    h.startLiveTurn('s1', 't-ssh-mid-pin');
    h.failLiveTurn('s1', 't-ssh-mid-pin');
    await flushAsync();

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    for (const delay of QUOTA_AUTO_RESUME_RETRY_DELAYS_MS) {
      await vi.advanceTimersByTimeAsync(delay);
    }
    expect(h.submitPrompt).not.toHaveBeenCalled();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).toBeNull();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed)).toBeNull();
  });

  it('fails closed when the remote personal account switches while a live SSH turn pin is resolving', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({
      enabled: true,
      sshBackground: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    const baseGetUserInfo = h.remoteGetUserInfo.getMockImplementation()!;
    let switchDuringFirstPin = true;
    h.remoteGetUserInfo.mockImplementation(async () => {
      const result = await baseGetUserInfo();
      if (switchDuringFirstPin) {
        switchDuringFirstPin = false;
        h.setRemoteUserId('ssh-u2');
      }
      return result;
    });
    h.startLiveTurn('s1', 't-ssh-user-mid-pin');
    h.failLiveTurn('s1', 't-ssh-user-mid-pin');
    await flushAsync();

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    for (const delay of QUOTA_AUTO_RESUME_RETRY_DELAYS_MS) {
      await vi.advanceTimersByTimeAsync(delay);
    }
    expect(h.submitPrompt).not.toHaveBeenCalled();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).toBeNull();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed)).toBeNull();
  });

  it('keeps per-candidate SSH identity pins when concurrent quota failures race host model lookups', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({
      enabled: true,
      sshBackground: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    h.modelsStore.removeHosts(['ssh-remote']);
    const releases: Array<() => void> = [];
    h.remoteListModels.mockImplementation(
      () =>
        new Promise((resolve) => {
          releases.push(() =>
            resolve([
              { id: 'k2', provider: MANAGED_KIMI_CODE_PROVIDER_ID, model: 'k2', maxContextSize: 200000 },
            ]),
          );
        }),
    );

    h.startLiveTurn('s1', 't-ssh-1');
    await flushAsync();
    h.failLiveTurn('s1', 't-ssh-1');
    const lease = h.client.retainSessionExecution('s3');
    await lease.ready;
    h.startLiveTurn('s3', 't-ssh-3');
    await flushAsync();
    h.failLiveTurn('s3', 't-ssh-3');
    await flushAsync();
    expect(releases).toHaveLength(2);

    releases[0]!();
    await flushAsync();
    releases[1]!();
    await flushAsync();
    expect(JSON.parse(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)!)).toMatchObject({
      sessionId: 's1',
      failedTurnId: 't-ssh-1',
    });

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    expect(h.submitPrompt).toHaveBeenCalledTimes(1);
    expect(h.submitPrompt.mock.calls[0]![0]).toBe('s1');
  });

  it('does not submit when the shared reservation is revoked while waiting for a profile write', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({ enabled: true, usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }) });
    h.startLiveTurn('s1', 't-profile');
    h.failLiveTurn('s1', 't-profile');
    await flushAsync();

    let releaseProfile!: (value: AppSessionProfileUpdate) => void;
    vi.mocked(h.api.updateSession!).mockImplementationOnce(
      () =>
        new Promise<AppSessionProfileUpdate>((resolve) => {
          releaseProfile = resolve;
        }),
    );
    h.permissionsStore.setPermission('manual');
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    await flushAsync();
    expect(h.getAgentTurns).toHaveBeenCalledTimes(1);
    expect(h.submitPrompt).not.toHaveBeenCalled();

    globalThis.localStorage.removeItem(STORAGE_KEYS.quotaAutoResumePending);
    releaseProfile(sessionProfileOf(clientSession('s1')));
    await flushAsync();
    expect(h.getAgentTurns).toHaveBeenCalledTimes(1);
    expect(h.submitPrompt).not.toHaveBeenCalled();
  });

  it('does not submit when the remote SSH account changes while waiting for a profile write', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({
      enabled: true,
      sshBackground: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    h.startLiveTurn('s1', 't-profile');
    h.failLiveTurn('s1', 't-profile');
    await flushAsync();

    let releaseProfile!: (value: AppSessionProfileUpdate) => void;
    vi.mocked(h.api.updateSession!).mockImplementationOnce(
      () =>
        new Promise<AppSessionProfileUpdate>((resolve) => {
          releaseProfile = resolve;
        }),
    );
    h.permissionsStore.setPermission('manual');
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    await flushAsync();
    expect(h.submitPrompt).not.toHaveBeenCalled();

    h.setRemoteUserId('ssh-u2');
    releaseProfile(sessionProfileOf(clientSession('s1')));
    await flushAsync();
    expect(h.submitPrompt).not.toHaveBeenCalled();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).toBeNull();
  });

  it('declines reconnect-replayed SSH quota failures whose start-time identity was never pinned', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({
      enabled: true,
      sshBackground: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    h.pushTurnsPage('s1', [
      {
        turn_id: 't-ssh-replay',
        ordinal: 0,
        kind: 'agent',
        status: 'ended',
        outcome: 'failed',
        started_at: new Date(BASE_MS - 30_000).toISOString(),
        ended_at: new Date(BASE_MS).toISOString(),
        steps: [],
        error: QUOTA_403,
      },
    ]);
    await flushAsync();
    expect(h.remoteGetUsage).not.toHaveBeenCalled();
    expect(h.remoteGetUserInfo).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    expect(h.submitPrompt).not.toHaveBeenCalled();
  });

  it('declines a live SSH quota failure when the remote account changed while the turn was running', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({
      enabled: true,
      sshBackground: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    await flushAsync();
    h.modelsStore.removeHosts(['ssh-remote']);
    h.startLiveTurn('s1', 't-ssh-running');
    await flushAsync();
    expect(h.remoteGetUserInfo).toHaveBeenCalledTimes(2);

    h.setRemoteUserId('ssh-u2');
    h.failLiveTurn('s1', 't-ssh-running');
    await flushAsync();

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    expect(h.submitPrompt).not.toHaveBeenCalled();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).toBeNull();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed)).toBeNull();
  });

  it('does not resume an SSH session when the initial remote identity snapshot failed on transport', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({
      enabled: true,
      sshBackground: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    h.remoteGetUserInfo.mockRejectedValueOnce(new Error('ssh reconnecting'));
    h.startLiveTurn('s1', 't-ssh');
    h.failLiveTurn('s1', 't-ssh');
    await flushAsync();

    h.setRemoteUserId('ssh-u2');
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    for (const delay of QUOTA_AUTO_RESUME_RETRY_DELAYS_MS) {
      await vi.advanceTimersByTimeAsync(delay);
    }
    expect(h.submitPrompt).not.toHaveBeenCalled();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).toBeNull();
    expect(
      h.warningsStore.warnings.some((notice) => notice.title === 'conversation.quotaAutoResumeFailedTitle'),
    ).toBe(true);
  });

  it('does not resume an SSH session when remote identity lookups resolve with matching errors at both snapshots', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({
      enabled: true,
      sshBackground: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    h.remoteGetUserInfo.mockResolvedValue({ kind: 'error', status: 503, message: 'upstream unavailable' });
    h.startLiveTurn('s1', 't-ssh');
    h.failLiveTurn('s1', 't-ssh');
    await flushAsync();

    h.setRemoteUserId('ssh-u2');
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    for (const delay of QUOTA_AUTO_RESUME_RETRY_DELAYS_MS) {
      await vi.advanceTimersByTimeAsync(delay);
    }
    expect(h.submitPrompt).not.toHaveBeenCalled();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).toBeNull();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed)).toBeNull();
    expect(
      h.warningsStore.warnings.some((notice) => notice.title === 'conversation.quotaAutoResumeFailedTitle'),
    ).toBe(true);
  });

  it('does not resume an SSH session when remote workspace lookups fail at both snapshots', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({
      enabled: true,
      sshBackground: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    h.setRemoteWorkspaceKey('business:b1');
    h.remoteListManagedWorkspaces.mockResolvedValue({ kind: 'error', message: 'request timed out.' });
    h.startLiveTurn('s1', 't-ssh');
    h.failLiveTurn('s1', 't-ssh');
    await flushAsync();

    h.setRemoteWorkspaceKey('business:b2');
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    for (const delay of QUOTA_AUTO_RESUME_RETRY_DELAYS_MS) {
      await vi.advanceTimersByTimeAsync(delay);
    }
    expect(h.submitPrompt).not.toHaveBeenCalled();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).toBeNull();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed)).toBeNull();
  });

  it('does not resume if the session switched to a custom model while waiting or during turn lookup', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({
      enabled: true,
      deferTurns: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    h.modelsStore.setModels([
      { id: 'k2', provider: MANAGED_KIMI_CODE_PROVIDER_ID, model: 'k2', maxContextSize: 200000 },
      { id: 'local-custom', provider: 'custom-openai', model: 'local-custom', maxContextSize: 128000 },
    ]);
    h.startLiveTurn('s1', 't1');
    h.failLiveTurn('s1', 't1');
    await flushAsync();

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    expect(h.getAgentTurns).toHaveBeenCalledTimes(1);
    h.sessionsStore.updateSession('s1', (s) => ({ ...s, model: 'local-custom' }));
    h.releaseTurnLookups();
    await flushAsync();
    expect(h.submitPrompt).not.toHaveBeenCalled();
  });

  it('cancels immediately on model profile updates while waiting', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({
      enabled: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    h.modelsStore.setModels([
      { id: 'k2', provider: MANAGED_KIMI_CODE_PROVIDER_ID, model: 'k2', maxContextSize: 200000 },
      { id: 'local-custom', provider: 'custom-openai', model: 'local-custom', maxContextSize: 128000 },
    ]);
    h.startLiveTurn('s1', 't1');
    h.failLiveTurn('s1', 't1');
    await flushAsync();

    await h.client.setSessionModel('s1', 'local-custom');
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    expect(h.getAgentTurns).not.toHaveBeenCalled();
    expect(h.submitPrompt).not.toHaveBeenCalled();
  });

  it('rejects a remote switch to another managed model while waiting and after reload', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const shared = new Map<string, string>();
    const h = await bootClient({
      enabled: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
      storage: shared,
    });
    const managedModels = [
      { id: 'k2', provider: MANAGED_KIMI_CODE_PROVIDER_ID, model: 'k2', maxContextSize: 200000 },
      { id: 'k2-thinking', provider: MANAGED_KIMI_CODE_PROVIDER_ID, model: 'k2-thinking', maxContextSize: 200000 },
    ];
    h.modelsStore.setModels(managedModels);
    h.startLiveTurn('s1', 't-live-managed-switch');
    h.failLiveTurn('s1', 't-live-managed-switch');
    await flushAsync();

    h.sessions[0] = { ...h.sessions[0]!, model: 'k2-thinking' };
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    expect(h.submitPrompt).not.toHaveBeenCalled();
    expect(shared.has(STORAGE_KEYS.quotaAutoResumePending)).toBe(false);

    vi.clearAllTimers();
    vi.setSystemTime(BASE_MS);
    const restoredSetup = await bootClient({
      enabled: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
      storage: shared,
    });
    restoredSetup.modelsStore.setModels(managedModels);
    restoredSetup.startLiveTurn('s1', 't-restored-managed-switch');
    restoredSetup.failLiveTurn('s1', 't-restored-managed-switch');
    await flushAsync();
    expect(shared.has(STORAGE_KEYS.quotaAutoResumePending)).toBe(true);
    restoredSetup.sessions[0] = { ...restoredSetup.sessions[0]!, model: 'k2-thinking' };

    vi.clearAllTimers();
    vi.setSystemTime(BASE_MS);
    const restored = await bootClient({
      enabled: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
      storage: shared,
    });
    restored.modelsStore.setModels(managedModels);
    restored.sessions[0] = { ...restored.sessions[0]!, model: 'k2-thinking' };
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    await flushAsync();
    expect(restored.submitPrompt).not.toHaveBeenCalled();
    expect(shared.has(STORAGE_KEYS.quotaAutoResumePending)).toBe(false);
  });

  it('retries a transient failure-time model lookup and still rejects a later managed model switch', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({
      enabled: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    h.modelsStore.setModels([
      { id: 'k2', provider: MANAGED_KIMI_CODE_PROVIDER_ID, model: 'k2', maxContextSize: 200000 },
      { id: 'k2-thinking', provider: MANAGED_KIMI_CODE_PROVIDER_ID, model: 'k2-thinking', maxContextSize: 200000 },
    ]);
    vi.mocked(h.api.getSessionProfile!).mockRejectedValueOnce(new Error('profile transiently unavailable'));
    h.startLiveTurn('s1', 't-admission-model-retry');
    h.failLiveTurn('s1', 't-admission-model-retry');
    await flushAsync();

    h.sessions[0] = { ...h.sessions[0]!, model: 'k2-thinking' };
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    await flushAsync();
    expect(h.submitPrompt).not.toHaveBeenCalled();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).toBeNull();
  });

  it('fails closed when the failure-time model cannot be captured during admission', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({
      enabled: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    h.modelsStore.setModels([
      { id: 'k2', provider: MANAGED_KIMI_CODE_PROVIDER_ID, model: 'k2', maxContextSize: 200000 },
      { id: 'k2-thinking', provider: MANAGED_KIMI_CODE_PROVIDER_ID, model: 'k2-thinking', maxContextSize: 200000 },
    ]);
    let admissionProfileUnavailable = true;
    vi.mocked(h.api.getSessionProfile!).mockImplementation(async (id: string) => {
      if (admissionProfileUnavailable) throw new Error('profile unavailable');
      return sessionProfileOf(h.sessions.find((s) => s.id === id) ?? clientSession(id));
    });
    h.startLiveTurn('s1', 't-admission-model-fail');
    h.failLiveTurn('s1', 't-admission-model-fail');
    await flushAsync();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).toBeNull();
    expect(h.getUsage).not.toHaveBeenCalled();

    admissionProfileUnavailable = false;
    h.startLiveTurn('s1', 't-admission-model-recovered');
    h.failLiveTurn('s1', 't-admission-model-recovered');
    await flushAsync();
    expect(JSON.parse(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)!)).toMatchObject({
      sessionId: 's1',
      failedTurnId: 't-admission-model-recovered',
    });

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    await flushAsync();
    expect(h.submitPrompt).toHaveBeenCalledTimes(1);
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).toBeNull();
  });

  it('rejects admission when another client switches managed models while the post-failure profile read is pending', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({
      enabled: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    h.modelsStore.setModels([
      { id: 'k2', provider: MANAGED_KIMI_CODE_PROVIDER_ID, model: 'k2', maxContextSize: 200000 },
      { id: 'k2-thinking', provider: MANAGED_KIMI_CODE_PROVIDER_ID, model: 'k2-thinking', maxContextSize: 200000 },
    ]);
    h.startLiveTurn('s1', 't-post-failure-model-swap');
    await flushAsync();

    let holdFailureProfile = true;
    let failureProfileReached!: () => void;
    const profilePending = new Promise<void>((resolve) => {
      failureProfileReached = resolve;
    });
    let releaseFailureProfile!: (value: AppSessionProfile) => void;
    const baseGetProfile = h.api.getSessionProfile!.getMockImplementation()!;
    vi.mocked(h.api.getSessionProfile!).mockImplementation(async (id: string) => {
      if (holdFailureProfile) {
        holdFailureProfile = false;
        failureProfileReached();
        return new Promise<AppSessionProfile>((resolve) => {
          releaseFailureProfile = resolve;
        });
      }
      return baseGetProfile(id);
    });
    h.failLiveTurn('s1', 't-post-failure-model-swap');
    await profilePending;
    h.sessions[0] = { ...h.sessions[0]!, model: 'k2-thinking' };
    releaseFailureProfile(sessionProfileOf(h.sessions[0]!));
    await flushAsync();

    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).toBeNull();
    expect(h.getUsage).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    await flushAsync();
    expect(h.submitPrompt).not.toHaveBeenCalled();
  });

  it('retries the final snapshot pair when a host restart regenerates profileRevision mid-check', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({
      enabled: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    h.startLiveTurn('s1', 't-host-restart-revision');
    h.failLiveTurn('s1', 't-host-restart-revision');
    await flushAsync();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).not.toBeNull();

    let turnReads = 0;
    let revision = 100;
    let bumped = false;
    const baseGetTurns = h.getAgentTurns.getMockImplementation()!;
    h.getAgentTurns.mockImplementation(async (sid: string) => {
      turnReads += 1;
      return baseGetTurns(sid);
    });
    const baseGetProfile = h.api.getSessionProfile!.getMockImplementation()!;
    vi.mocked(h.api.getSessionProfile!).mockImplementation(async (id: string) => {
      const profile = await baseGetProfile(id);
      if (turnReads === 4 && !bumped) {
        bumped = true;
        revision += 1;
      }
      return { ...profile, agent: { ...profile.agent, profileRevision: revision } };
    });

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    await flushAsync();
    expect(bumped).toBe(true);
    expect(turnReads).toBe(7);
    expect(h.submitPrompt).toHaveBeenCalledTimes(1);
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).toBeNull();
  });

  it('refreshes workspace trust from the owning host instead of resuming on a stale renderer cache', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({
      enabled: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    h.startLiveTurn('s1', 't-trust-revoked');
    h.failLiveTurn('s1', 't-trust-revoked');
    await flushAsync();

    h.workspacesStore.trustByWorkspaceId = { ws1: true };
    const trustCallsWhileWaiting = vi.mocked(h.api.getWorkspaceTrust!).mock.calls.length;
    vi.mocked(h.api.getWorkspaceTrust!).mockResolvedValue({ trusted: false });
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    await flushAsync();

    expect(vi.mocked(h.api.getWorkspaceTrust!).mock.calls.length).toBeGreaterThan(trustCallsWhileWaiting);
    expect(h.submitPrompt).not.toHaveBeenCalled();
    expect(h.workspacesStore.trustByWorkspaceId.ws1).toBe(false);
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).toBeNull();
  });

  it('revalidates workspace trust during the final remote snapshot stability loop', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({
      enabled: true,
      managedAuth: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    await flushAsync();
    h.startLiveTurn('s1', 't-trust-loop');
    h.failLiveTurn('s1', 't-trust-loop');
    await flushAsync();

    h.workspacesStore.trustByWorkspaceId = { ws1: true };
    let fireTrustReads = 0;
    vi.mocked(h.api.getWorkspaceTrust!).mockImplementation(async () => {
      fireTrustReads += 1;
      return { trusted: fireTrustReads <= 2 };
    });
    const baseGetAgentTurns = h.getAgentTurns.getMockImplementation()!;
    let historyLookups = 0;
    h.getAgentTurns.mockImplementation(async (sid: string) => {
      historyLookups += 1;
      return baseGetAgentTurns(sid);
    });

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    await flushAsync();

    expect(historyLookups).toBeGreaterThanOrEqual(3);
    expect(fireTrustReads).toBeGreaterThanOrEqual(3);
    expect(h.submitPrompt).not.toHaveBeenCalled();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).toBeNull();
  });

  it('disarms a pending auto-resume synchronously when undo starts', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({
      enabled: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    await flushAsync();
    h.startLiveTurn('s1', 't-undo-race', 'msg_undorace000000000000000001');
    h.failLiveTurn('s1', 't-undo-race');
    await flushAsync();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).not.toBeNull();

    let releaseUndo!: () => void;
    const undoStarted = new Promise<void>((resolve) => {
      vi.mocked(h.api.undoSession!).mockImplementationOnce(async () => {
        resolve();
        await new Promise<void>((unblock) => {
          releaseUndo = unblock;
        });
        return {};
      });
    });
    const undoPromise = h.client.undo('t-undo-race');
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).toBeNull();
    await undoStarted;
    releaseUndo();
    await expect(undoPromise).resolves.toEqual({ text: 'prompt' });

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    await flushAsync();
    expect(h.api.undoSession).toHaveBeenCalledWith('s1', 't-undo-race');
    expect(h.submitPrompt).not.toHaveBeenCalled();
  });

  it('disarms a pending auto-resume when compaction finishes before the quota reset', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({
      enabled: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    await flushAsync();
    h.startLiveTurn('s1', 't-compact-done', 'msg_compactdone000000000000001');
    h.failLiveTurn('s1', 't-compact-done');
    await flushAsync();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).not.toBeNull();

    expect(h.client.compact('shorter')).toBe('sent');
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).toBeNull();
    await vi.advanceTimersByTimeAsync(1_000);
    await flushAsync();
    expect(h.api.compactSession).toHaveBeenCalledWith('s1', 'shorter');
    expect(h.promptStore.isCompactStarting('s1')).toBe(false);

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    await flushAsync();
    expect(h.submitPrompt).not.toHaveBeenCalled();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).toBeNull();
  });

  it('does not arm auto-resume when /compact was queued while the failing turn was still running', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({
      enabled: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    await flushAsync();
    h.startLiveTurn('s1', 't-compact-queued', 'msg_compactqueued000000000001');
    expect(h.client.compact('shorter')).toBe('queued');
    expect(h.promptStore.hasQueuedCompact('s1')).toBe(true);

    h.failLiveTurn('s1', 't-compact-queued');
    await flushAsync();
    expect(h.api.compactSession).toHaveBeenCalledWith('s1', 'shorter');
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).toBeNull();

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    await flushAsync();
    expect(h.submitPrompt).not.toHaveBeenCalled();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).toBeNull();
  });

  it('disarms an armed auto-resume when a queued compaction flushes later', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({
      enabled: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    h.startLiveTurn('s1', 't-compact-flush', 'msg_compactflush000000000001');
    h.failLiveTurn('s1', 't-compact-flush');
    await flushAsync();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).not.toBeNull();

    h.promptStore.enqueueCompactForSession('s1', 'focus');
    h.setAgentStatus('s1', 'idle');
    await flushAsync();
    expect(h.api.compactSession).toHaveBeenCalledWith('s1', 'focus');
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).toBeNull();

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    await flushAsync();
    expect(h.submitPrompt).not.toHaveBeenCalled();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).toBeNull();
  });

  it('waits for in-flight permission profile writes to settle before auto-resuming', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({ enabled: true, usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }) });
    h.startLiveTurn('s1', 't-profile');
    h.failLiveTurn('s1', 't-profile');
    await flushAsync();

    let releaseProfile!: (value: AppSessionProfileUpdate) => void;
    vi.mocked(h.api.updateSession!).mockImplementationOnce(
      () =>
        new Promise<AppSessionProfileUpdate>((resolve) => {
          releaseProfile = resolve;
        }),
    );
    h.permissionsStore.setPermission('manual');
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    await flushAsync();
    expect(h.api.updateSession).toHaveBeenCalledWith('s1', { permissionMode: 'manual' });
    expect(h.submitPrompt).not.toHaveBeenCalled();

    releaseProfile(sessionProfileOf(clientSession('s1')));
    await flushAsync();
    expect(h.submitPrompt).toHaveBeenCalledTimes(1);
    expect(h.submitPrompt.mock.calls[0]![0]).toBe('s1');
  });

  it('does not submit when auto-resume is disabled while waiting for an in-flight profile write', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({ enabled: true, usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }) });
    h.startLiveTurn('s1', 't-profile');
    h.failLiveTurn('s1', 't-profile');
    await flushAsync();

    let releaseProfile!: (value: AppSessionProfileUpdate) => void;
    vi.mocked(h.api.updateSession!).mockImplementationOnce(
      () =>
        new Promise<AppSessionProfileUpdate>((resolve) => {
          releaseProfile = resolve;
        }),
    );
    h.permissionsStore.setPermission('manual');
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    await flushAsync();
    expect(h.api.updateSession).toHaveBeenCalledWith('s1', { permissionMode: 'manual' });
    expect(h.submitPrompt).not.toHaveBeenCalled();

    expect(await h.configStore.setExperimentalFlag('quota_auto_resume', false)).toBe(true);
    await flushAsync();
    releaseProfile(sessionProfileOf(clientSession('s1')));
    await flushAsync();
    expect(h.submitPrompt).not.toHaveBeenCalled();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).toBeNull();
  });

  it('settles profile writes that start during the final readiness recheck before submitting', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({ enabled: true, usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }) });
    h.startLiveTurn('s1', 't-final');
    h.failLiveTurn('s1', 't-final');
    await flushAsync();

    let releaseFirstProfile!: (value: AppSessionProfileUpdate) => void;
    vi.mocked(h.api.updateSession!).mockImplementationOnce(
      () =>
        new Promise<AppSessionProfileUpdate>((resolve) => {
          releaseFirstProfile = resolve;
        }),
    );
    h.permissionsStore.setPermission('manual');
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    await flushAsync();
    expect(h.getAgentTurns).toHaveBeenCalledTimes(1);
    expect(h.submitPrompt).not.toHaveBeenCalled();

    let releaseFinalTurnLookup!: () => void;
    const originalGetAgentTurns = h.getAgentTurns.getMockImplementation()!;
    h.getAgentTurns.mockImplementationOnce(async (sid: string) => {
      await new Promise<void>((resolve) => {
        releaseFinalTurnLookup = resolve;
      });
      return originalGetAgentTurns(sid);
    });
    releaseFirstProfile(sessionProfileOf(clientSession('s1')));
    await flushAsync();
    expect(h.getAgentTurns).toHaveBeenCalledTimes(2);

    let releaseSecondProfile!: (value: AppSessionProfileUpdate) => void;
    vi.mocked(h.api.updateSession!).mockImplementationOnce(
      () =>
        new Promise<AppSessionProfileUpdate>((resolve) => {
          releaseSecondProfile = resolve;
        }),
    );
    h.permissionsStore.setPermission('auto');
    releaseFinalTurnLookup();
    await flushAsync();
    expect(h.api.updateSession).toHaveBeenCalledWith('s1', { permissionMode: 'auto' });
    expect(h.submitPrompt).not.toHaveBeenCalled();

    releaseSecondProfile(sessionProfileOf(clientSession('s1')));
    await flushAsync();
    expect(h.submitPrompt).toHaveBeenCalledTimes(1);
    expect(h.submitPrompt.mock.calls[0]![0]).toBe('s1');
  });

  it('does not submit when the shared reservation is revoked during the final readiness recheck', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({ enabled: true, usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }) });
    h.startLiveTurn('s1', 't-final');
    h.failLiveTurn('s1', 't-final');
    await flushAsync();

    let releaseFirstProfile!: (value: AppSessionProfileUpdate) => void;
    vi.mocked(h.api.updateSession!).mockImplementationOnce(
      () =>
        new Promise<AppSessionProfileUpdate>((resolve) => {
          releaseFirstProfile = resolve;
        }),
    );
    h.permissionsStore.setPermission('manual');
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    await flushAsync();
    expect(h.getAgentTurns).toHaveBeenCalledTimes(1);

    let releaseFinalTurnLookup!: () => void;
    const originalGetAgentTurns = h.getAgentTurns.getMockImplementation()!;
    h.getAgentTurns.mockImplementationOnce(async (sid: string) => {
      await new Promise<void>((resolve) => {
        releaseFinalTurnLookup = resolve;
      });
      return originalGetAgentTurns(sid);
    });
    releaseFirstProfile(sessionProfileOf(clientSession('s1')));
    await flushAsync();
    expect(h.getAgentTurns).toHaveBeenCalledTimes(2);

    globalThis.localStorage.removeItem(STORAGE_KEYS.quotaAutoResumePending);
    releaseFinalTurnLookup();
    await flushAsync();
    expect(h.submitPrompt).not.toHaveBeenCalled();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed)).toBeNull();
  });

  it('rechecks session activity after the turn lookup and cancels on manual prompt initiation', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const racing = await bootClient({
      enabled: true,
      deferTurns: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    racing.startLiveTurn('s1', 't1');
    racing.failLiveTurn('s1', 't1');
    await flushAsync();

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    expect(racing.getAgentTurns).toHaveBeenCalledTimes(1);
    racing.promptStore.setInFlight('s1', true);
    racing.releaseTurnLookups();
    await flushAsync();
    expect(racing.submitPrompt).not.toHaveBeenCalled();

    vi.resetModules();
    const manual = await bootClient({
      enabled: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    manual.startLiveTurn('s1', 't1');
    manual.failLiveTurn('s1', 't1');
    await flushAsync();

    await manual.client.sendPrompt({ text: 'manual continue', attachments: [], skills: [] });
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    const autoCalls = manual.submitPrompt.mock.calls.filter(
      ([, input]) => input.metadata?.['kimi_quota_auto_resume'] !== undefined,
    );
    expect(autoCalls).toHaveLength(0);
  });

  it('shows an error notice when all auto-resume retries fail', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({
      enabled: true,
      failSubmits: 10,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    h.startLiveTurn('s1', 't1');
    h.failLiveTurn('s1', 't1');
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    for (const delay of QUOTA_AUTO_RESUME_RETRY_DELAYS_MS) {
      await vi.advanceTimersByTimeAsync(delay);
    }
    expect(h.submitPrompt).toHaveBeenCalledTimes(1 + QUOTA_AUTO_RESUME_RETRY_DELAYS_MS.length);
    const promptIds = h.submitPrompt.mock.calls.map(([, input]) => input.promptId);
    expect(new Set(promptIds).size).toBe(1 + QUOTA_AUTO_RESUME_RETRY_DELAYS_MS.length);
    for (const promptId of promptIds.slice(0, -1)) {
      expect(h.abortPrompt).toHaveBeenCalledWith('s1', promptId);
    }
    expect(
      h.warningsStore.warnings.some((notice) => notice.title === 'conversation.quotaAutoResumeFailedTitle'),
    ).toBe(true);
  });

  it('arms and resumes a live 429 APIProviderQuotaExhaustedError with a Pro usages payload without limit_7d', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({
      enabled: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    const quota429: ConversationError = {
      code: 'provider.api_error',
      name: 'APIProviderQuotaExhaustedError',
      status_code: 429,
      message: 'Your 5-hour usage limit has been reached',
    };
    h.startLiveTurn('s1', 't-429');
    h.failLiveTurn('s1', 't-429', quota429);
    await flushAsync();

    expect(h.getUsage).toHaveBeenCalledTimes(1);
    expect(JSON.parse(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)!)).toMatchObject({
      sessionId: 's1',
      failedTurnId: 't-429',
      resetAt,
    });

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    await flushAsync();
    expect(h.submitPrompt).toHaveBeenCalledTimes(1);
    expect(h.submitPrompt.mock.calls[0]![0]).toBe('s1');
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
    expect(h.submitPrompt).toHaveBeenCalledTimes(1);
  });

  it('keeps fallback polling when a background SSH host catalog lookup fails transiently', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({
      enabled: true,
      sshBackground: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    await flushAsync();
    h.startLiveTurn('s1', 't-ssh');
    await flushAsync();
    await h.client.selectSession('s2');
    h.remoteListModels.mockRejectedValueOnce(new Error('ssh reconnecting'));

    h.failLiveTurn('s1', 't-ssh');
    await flushAsync();
    expect(h.remoteGetUsage).not.toHaveBeenCalled();
    expect(h.warningsStore.warnings).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_FALLBACK_DELAYS_MS[0]);
    await flushAsync();
    expect(h.remoteGetUsage).toHaveBeenCalledTimes(1);
    expect(JSON.parse(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)!).resetAt).toBe(resetAt);

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    expect(h.submitPrompt).toHaveBeenCalledTimes(1);
    expect(h.submitPrompt.mock.calls[0]![0]).toBe('s1');
  });

  it('retries with the same prompt id when the workspace trust lookup fails transiently at fire time', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({
      enabled: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    h.startLiveTurn('s1', 't1');
    h.failLiveTurn('s1', 't1');
    await flushAsync();

    h.workspacesStore.trustByWorkspaceId = {};
    vi.mocked(h.api.getWorkspaceTrust!).mockRejectedValueOnce(new Error('network offline'));
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    await flushAsync();
    expect(h.api.getWorkspaceTrust).toHaveBeenCalled();
    expect(h.submitPrompt).not.toHaveBeenCalled();
    expect(
      h.warningsStore.warnings.some((notice) => notice.title === 'conversation.quotaAutoResumeFailedTitle'),
    ).toBe(false);

    await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_RETRY_DELAYS_MS[0]);
    await flushAsync();
    expect(h.submitPrompt).toHaveBeenCalledTimes(1);
    expect(h.submitPrompt.mock.calls[0]![0]).toBe('s1');
    expect(
      h.warningsStore.warnings.some((notice) => notice.title === 'conversation.quotaAutoResumeFailedTitle'),
    ).toBe(false);
  });

  it('retries when the workspace trust read aborts transiently at fire time', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({
      enabled: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    h.startLiveTurn('s1', 't1');
    h.failLiveTurn('s1', 't1');
    await flushAsync();

    const trustRead = vi.mocked(h.api.getWorkspaceTrust!).mockImplementationOnce(async () => {
      h.workspacesStore.dropTrustRequest('ws1');
      return { trusted: true };
    });
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    await flushAsync();
    expect(trustRead).toHaveBeenCalled();
    expect(h.submitPrompt).not.toHaveBeenCalled();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).not.toBeNull();
    expect(
      h.warningsStore.warnings.some((notice) => notice.title === 'conversation.quotaAutoResumeFailedTitle'),
    ).toBe(false);

    await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_RETRY_DELAYS_MS[0]);
    await flushAsync();
    expect(h.submitPrompt).toHaveBeenCalledTimes(1);
    expect(h.submitPrompt.mock.calls[0]![0]).toBe('s1');
    trustRead.mockRestore();
  });

  it('does not bypass the worktree send gate when the worktree is recreating, invalid, or holding a prompt', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const gatedWorktrees = [
      sessionWorktree('running', { path: '/wt', branch: 'wt' }),
      sessionWorktree('failed', { path: '/wt', branch: 'wt' }),
      sessionWorktree('stopped', { path: '/wt', branch: 'wt' }),
      sessionWorktree('ready', { path: '/wt', branch: 'wt', missing: true }),
      sessionWorktree('ready', { path: '/wt', branch: 'wt', heldPrompt: heldPromptFixture() }),
    ];
    for (const [index, worktree] of gatedWorktrees.entries()) {
      if (index > 0) vi.resetModules();
      const h = await bootClient({ enabled: true, usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }) });
      h.startLiveTurn('s1', 't-wt');
      h.failLiveTurn('s1', 't-wt');
      await flushAsync();
      h.sessionsStore.updateSession('s1', (s) => ({ ...s, worktree }));
      await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
      expect(h.submitPrompt).not.toHaveBeenCalled();
    }
  });

  it('withdraws a held or queued auto-resume submission without consuming the reset window', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({ enabled: true, usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }) });
    h.submitPrompt.mockImplementationOnce(async (_sid, input) => ({
      promptId: input.promptId!,
      userMessageId: input.promptId!,
      status: 'queued',
    }));
    h.startLiveTurn('s1', 't-held');
    h.failLiveTurn('s1', 't-held');
    await flushAsync();

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    expect(h.submitPrompt).toHaveBeenCalledTimes(1);
    const [sid, submission] = h.submitPrompt.mock.calls[0]!;
    expect(h.abortPrompt).toHaveBeenCalledWith(sid, submission.promptId);
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed)).toBeNull();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).toBeNull();
    expect(
      h.warningsStore.warnings.some((notice) => notice.title === 'conversation.quotaAutoResumeFailedTitle'),
    ).toBe(false);

    await vi.advanceTimersByTimeAsync(10 * 60 * 1000);
    expect(h.submitPrompt).toHaveBeenCalledTimes(1);
  });

  it('keeps the reservation and retries when aborting a queued auto-resume prompt fails', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({ enabled: true, usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }) });
    h.submitPrompt.mockImplementationOnce(async (_sid, input) => ({
      promptId: input.promptId!,
      userMessageId: input.promptId!,
      status: 'queued',
    }));
    h.abortPrompt.mockRejectedValueOnce(new Error('network offline'));
    h.startLiveTurn('s1', 't-held');
    h.failLiveTurn('s1', 't-held');
    await flushAsync();

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    expect(h.submitPrompt).toHaveBeenCalledTimes(1);
    expect(h.abortPrompt).toHaveBeenCalledTimes(1);
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).not.toBeNull();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed)).toBeNull();

    await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_RETRY_DELAYS_MS[0]);
    expect(h.submitPrompt).toHaveBeenCalledTimes(2);
    expect(h.submitPrompt.mock.calls[1]![1].promptId).not.toBe(h.submitPrompt.mock.calls[0]![1].promptId);
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed)).not.toBeNull();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).toBeNull();
  });

  it('does not abort a queued auto-resume prompt that had already started before abort', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({ enabled: true, usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }) });
    h.submitPrompt.mockImplementationOnce(async (sid, input) => {
      h.startLiveTurn(sid, 't-launched-from-hold', input.promptId);
      return { promptId: input.promptId!, userMessageId: input.promptId!, status: 'queued' };
    });
    h.startLiveTurn('s1', 't-held');
    h.failLiveTurn('s1', 't-held');
    await flushAsync();

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    expect(h.submitPrompt).toHaveBeenCalledTimes(1);
    expect(h.abortPrompt).not.toHaveBeenCalled();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed)).not.toBeNull();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).toBeNull();
    expect(
      h.warningsStore.warnings.some((notice) => notice.title === 'conversation.quotaAutoResumeFailedTitle'),
    ).toBe(false);
  });

  it('withdraws a queued auto-resume prompt when an unrelated turn launches during submission', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({ enabled: true, usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }) });
    h.submitPrompt.mockImplementationOnce(async (sid, input) => {
      h.startLiveTurn(sid, 't-manual-race', 'manual-prompt-id');
      return { promptId: input.promptId!, userMessageId: input.promptId!, status: 'queued' };
    });
    h.startLiveTurn('s1', 't-held');
    h.failLiveTurn('s1', 't-held');
    await flushAsync();

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    expect(h.submitPrompt).toHaveBeenCalledTimes(1);
    const [sid, submission] = h.submitPrompt.mock.calls[0]!;
    expect(h.abortPrompt).toHaveBeenCalledWith(sid, submission.promptId);
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed)).toBeNull();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).toBeNull();
    expect(
      h.warningsStore.warnings.some((notice) => notice.title === 'conversation.quotaAutoResumeFailedTitle'),
    ).toBe(false);
  });

  it('does not consume the reset window when withdrawing a queued auto-resume cancels its just-launched turn', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({ enabled: true, usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }) });
    h.submitPrompt.mockImplementationOnce(async (_sid, input) => ({
      promptId: input.promptId!,
      userMessageId: input.promptId!,
      status: 'queued',
    }));
    h.abortPrompt.mockImplementationOnce(async (sid) => {
      h.startLiveTurn(sid, 't-cancelled-launch', h.submitPrompt.mock.calls[0]![1].promptId);
      h.endLiveTurn(sid, {
        turn_id: 't-cancelled-launch',
        ordinal: 1,
        kind: 'agent',
        status: 'ended',
        outcome: 'interrupted',
        end_reason: 'user_cancelled',
        started_at: new Date(BASE_MS + 60 * 60 * 1000 + 15_000).toISOString(),
        ended_at: new Date(BASE_MS + 60 * 60 * 1000 + 15_001).toISOString(),
        steps: [],
      });
      return { aborted: true };
    });
    h.startLiveTurn('s1', 't-held');
    h.failLiveTurn('s1', 't-held');
    await flushAsync();

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    expect(h.submitPrompt).toHaveBeenCalledTimes(1);
    expect(h.abortPrompt).toHaveBeenCalledTimes(1);
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed)).toBeNull();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).toBeNull();
    expect(
      h.warningsStore.warnings.some((notice) => notice.title === 'conversation.quotaAutoResumeFailedTitle'),
    ).toBe(false);

    await vi.advanceTimersByTimeAsync(10 * 60 * 1000);
    expect(h.submitPrompt).toHaveBeenCalledTimes(1);
  });

  it('skips auto-resume when /compact has started locally before the server compaction event arrives', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({ enabled: true, usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }) });
    vi.mocked(h.api.compactSession!).mockImplementation(() => new Promise<void>(() => {}));
    h.startLiveTurn('s1', 't-compact');
    h.failLiveTurn('s1', 't-compact');
    await flushAsync();

    expect(h.client.compact()).toBe('sent');
    expect(h.promptStore.isCompactStarting('s1')).toBe(true);
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    expect(h.submitPrompt).not.toHaveBeenCalled();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).toBeNull();
  });

  it('treats a hook-blocked auto-resume prompt as a failure instead of consuming the window', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({ enabled: true, usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }) });
    h.submitPrompt.mockImplementation(async (_sid, input) => ({
      promptId: input.promptId!,
      userMessageId: input.promptId!,
      status: 'blocked',
    }));
    h.startLiveTurn('s1', 't-blocked');
    h.failLiveTurn('s1', 't-blocked');
    await flushAsync();

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    for (const delay of QUOTA_AUTO_RESUME_RETRY_DELAYS_MS) {
      await vi.advanceTimersByTimeAsync(delay);
    }
    expect(h.submitPrompt).toHaveBeenCalledTimes(1 + QUOTA_AUTO_RESUME_RETRY_DELAYS_MS.length);
    expect(new Set(h.submitPrompt.mock.calls.map((call) => call[1].promptId)).size).toBe(
      1 + QUOTA_AUTO_RESUME_RETRY_DELAYS_MS.length,
    );
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed)).toBeNull();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).toBeNull();
    expect(
      h.warningsStore.warnings.some((notice) => notice.title === 'conversation.quotaAutoResumeFailedTitle'),
    ).toBe(true);
  });

  it('cancels auto-resume when an earlier attempt from this client already recorded a blocked turn', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({ enabled: true, usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }) });
    const baseGetAgentTurns = h.getAgentTurns.getMockImplementation()!;
    const earlierPromptId = stablePromptId('kimi-quota-auto-resume:s1:t1');
    h.getAgentTurns.mockImplementation(async (sid: string) => {
      const base = await baseGetAgentTurns(sid);
      return {
        turns: [
          ...base.turns,
          {
            turn_id: 't-earlier-blocked',
            ordinal: 1,
            kind: 'agent' as const,
            status: 'ended' as const,
            outcome: 'failed' as const,
            end_reason: 'blocked' as const,
            started_at: new Date(BASE_MS + 30 * 60 * 1000).toISOString(),
            ended_at: new Date(BASE_MS + 30 * 60 * 1000 + 50).toISOString(),
            steps: [],
            items: [openerItem(earlierPromptId)],
          },
        ],
        has_more: false,
      };
    });
    h.startLiveTurn('s1', 't1');
    h.failLiveTurn('s1', 't1');
    await flushAsync();

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    expect(h.submitPrompt).not.toHaveBeenCalled();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed)).toBeNull();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).toBeNull();
  });

  it('cancels auto-resume when another client manual turn was hook-blocked after the failure', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({ enabled: true, usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }) });
    const baseGetAgentTurns = h.getAgentTurns.getMockImplementation()!;
    h.getAgentTurns.mockImplementation(async (sid: string) => {
      const base = await baseGetAgentTurns(sid);
      return {
        turns: [
          ...base.turns,
          {
            turn_id: 't-other-blocked',
            ordinal: 1,
            kind: 'agent' as const,
            status: 'ended' as const,
            outcome: 'failed' as const,
            end_reason: 'blocked' as const,
            started_at: new Date(BASE_MS + 30 * 60 * 1000).toISOString(),
            ended_at: new Date(BASE_MS + 30 * 60 * 1000 + 50).toISOString(),
            steps: [],
            items: [openerItem('msg_otherclientblocked00000000000000')],
          },
        ],
        has_more: false,
      };
    });
    h.startLiveTurn('s1', 't1');
    h.failLiveTurn('s1', 't1');
    await flushAsync();

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    expect(h.submitPrompt).not.toHaveBeenCalled();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed)).toBeNull();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).toBeNull();
  });

  it('ignores an earlier hook-blocked auto-resume attempt with auto-resume metadata', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({ enabled: true, usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }) });
    const baseGetAgentTurns = h.getAgentTurns.getMockImplementation()!;
    h.getAgentTurns.mockImplementation(async (sid: string) => {
      const base = await baseGetAgentTurns(sid);
      return {
        turns: [
          ...base.turns,
          {
            turn_id: 't-other-auto-blocked',
            ordinal: 1,
            kind: 'agent' as const,
            status: 'ended' as const,
            outcome: 'failed' as const,
            end_reason: 'blocked' as const,
            started_at: new Date(BASE_MS + 30 * 60 * 1000).toISOString(),
            ended_at: new Date(BASE_MS + 30 * 60 * 1000 + 50).toISOString(),
            steps: [],
            items: [
              openerItem('msg_otherautoblocked000000000000000', {
                kimi_quota_auto_resume: { turnId: 't1', resetAt },
              }),
            ],
          },
        ],
        has_more: false,
      };
    });
    h.startLiveTurn('s1', 't1');
    h.failLiveTurn('s1', 't1');
    await flushAsync();

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    expect(h.submitPrompt).toHaveBeenCalledTimes(1);
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed)).not.toBeNull();
  });

  it('recovers on retry with a fresh prompt id after a transient hook block', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({ enabled: true, usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }) });
    h.submitPrompt.mockImplementationOnce(async (_sid, input) => ({
      promptId: input.promptId!,
      userMessageId: input.promptId!,
      status: 'blocked',
    }));
    h.startLiveTurn('s1', 't-hook');
    h.failLiveTurn('s1', 't-hook');
    await flushAsync();

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    expect(h.submitPrompt).toHaveBeenCalledTimes(1);
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed)).toBeNull();

    await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_RETRY_DELAYS_MS[0]);
    expect(h.submitPrompt).toHaveBeenCalledTimes(2);
    expect(h.submitPrompt.mock.calls[1]![1].promptId).not.toBe(h.submitPrompt.mock.calls[0]![1].promptId);
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed)).not.toBeNull();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).toBeNull();
    expect(
      h.warningsStore.warnings.some((notice) => notice.title === 'conversation.quotaAutoResumeFailedTitle'),
    ).toBe(false);
  });

  it('does not consume the reset window when a hook-blocked auto-resume turn starts and ends before the blocked response', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({ enabled: true, usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }) });
    const baseGetAgentTurns = h.getAgentTurns.getMockImplementation()!;
    h.submitPrompt.mockImplementationOnce(async (sid, input) => {
      const blockedTurn = {
        turn_id: 't-hook-blocked',
        ordinal: 1,
        kind: 'agent' as const,
        status: 'ended' as const,
        outcome: 'failed' as const,
        end_reason: 'blocked' as const,
        started_at: new Date(BASE_MS + 60 * 60 * 1000 + 15_000).toISOString(),
        ended_at: new Date(BASE_MS + 60 * 60 * 1000 + 15_050).toISOString(),
        steps: [],
        items: [
          openerItem(input.promptId!, {
            kimi_quota_auto_resume: { turnId: 't1', resetAt },
          }),
        ],
      };
      h.startLiveTurn(sid, 't-hook-blocked', input.promptId);
      h.endLiveTurn(sid, blockedTurn);
      const original = (await baseGetAgentTurns(sid)).turns[0]!;
      h.getAgentTurns.mockImplementation(async (targetSid) =>
        targetSid === sid
          ? { turns: [{ ...original, turn_id: 't1', items: [] }, blockedTurn], has_more: false }
          : baseGetAgentTurns(targetSid),
      );
      return { promptId: input.promptId!, userMessageId: input.promptId!, status: 'blocked' };
    });
    h.startLiveTurn('s1', 't1');
    h.failLiveTurn('s1', 't1');
    await flushAsync();

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    expect(h.submitPrompt).toHaveBeenCalledTimes(1);
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed)).toBeNull();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).not.toBeNull();

    await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_RETRY_DELAYS_MS[0]);
    expect(h.submitPrompt).toHaveBeenCalledTimes(2);
    expect(h.submitPrompt.mock.calls[1]![1].promptId).not.toBe(h.submitPrompt.mock.calls[0]![1].promptId);
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed)).not.toBeNull();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).toBeNull();
    expect(
      h.warningsStore.warnings.some((notice) => notice.title === 'conversation.quotaAutoResumeFailedTitle'),
    ).toBe(false);
  });

  it('does not confirm a hook-blocked turn as resumed after an ambiguous submit failure', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({ enabled: true, usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }) });
    h.submitPrompt.mockImplementationOnce(async (_sid, input) => {
      h.getAgentTurns.mockResolvedValueOnce({
        turns: [
          {
            turn_id: 't-blocked-conflict',
            ordinal: 1,
            kind: 'agent',
            status: 'ended',
            outcome: 'failed',
            end_reason: 'blocked',
            started_at: new Date(BASE_MS + 60 * 60 * 1000 + 15_000).toISOString(),
            ended_at: new Date(BASE_MS + 60 * 60 * 1000 + 15_050).toISOString(),
            steps: [],
            items: [openerItem(input.promptId!)],
          },
        ],
        has_more: false,
      });
      throw new DaemonApiError({ code: 40927, msg: 'prompt_id already used', requestId: 'r1' });
    });
    h.startLiveTurn('s1', 't1');
    h.failLiveTurn('s1', 't1');
    await flushAsync();

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    expect(h.submitPrompt).toHaveBeenCalledTimes(1);
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed)).toBeNull();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).not.toBeNull();

    await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_RETRY_DELAYS_MS[0]);
    expect(h.submitPrompt).toHaveBeenCalledTimes(2);
    expect(h.submitPrompt.mock.calls[1]![1].promptId).not.toBe(h.submitPrompt.mock.calls[0]![1].promptId);
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed)).not.toBeNull();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).toBeNull();
  });

  it('still records the consumed window when turn lifecycle events arrive before the submit response', async () => {
    for (const endEarly of [false, true]) {
      vi.resetModules();
      vi.useFakeTimers();
      vi.setSystemTime(BASE_MS);
      const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
      const h = await bootClient({ enabled: true, usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }) });
      h.submitPrompt.mockImplementationOnce(async (sid, input) => {
        h.startLiveTurn(sid, 't-auto-resumed');
        if (endEarly) {
          h.failLiveTurn(sid, 't-auto-resumed', { code: 'provider.overloaded', message: 'overloaded' });
        }
        return { promptId: input.promptId!, userMessageId: input.promptId!, status: 'running' };
      });
      h.startLiveTurn('s1', 't1');
      h.failLiveTurn('s1', 't1');
      await flushAsync();

      await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
      expect(h.submitPrompt).toHaveBeenCalledTimes(1);
      expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed)).not.toBeNull();
      expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).toBeNull();

      await h.client.selectSession('s2');
      await vi.waitFor(() => expect(h.client.sessionLoading.value).toBe(false));
      h.startLiveTurn('s2', 't2');
      h.failLiveTurn('s2', 't2');
      await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
      expect(h.submitPrompt).toHaveBeenCalledTimes(1);
    }
  });

  it('preserves the consumed window when stopping an auto-resume turn before its submit response resolves', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({ enabled: true, usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }) });
    h.abortPrompt.mockRejectedValueOnce(new Error('abort transport failed'));
    h.submitPrompt.mockImplementationOnce(async (sid, input) => {
      h.startLiveTurn(sid, 't-auto-resumed', input.promptId);
      await expect(h.client.abortCurrentPrompt()).resolves.toBe(false);
      return { promptId: input.promptId!, userMessageId: input.promptId!, status: 'running' };
    });
    h.startLiveTurn('s1', 't1');
    h.failLiveTurn('s1', 't1');
    await flushAsync();

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    expect(h.submitPrompt).toHaveBeenCalledTimes(1);
    expect(h.abortPrompt).toHaveBeenCalledTimes(1);
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed)).not.toBeNull();

    await h.client.selectSession('s2');
    await vi.waitFor(() => expect(h.client.sessionLoading.value).toBe(false));
    h.startLiveTurn('s2', 't2');
    h.failLiveTurn('s2', 't2');
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    expect(h.submitPrompt).toHaveBeenCalledTimes(1);
  });

  it('treats a prompt_id conflict as resumed when another client already started a turn', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({ enabled: true, usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }) });
    h.submitPrompt.mockImplementationOnce(async (_sid, input) => {
      h.getAgentTurns.mockResolvedValueOnce({
        turns: [
          {
            turn_id: 't-other-client',
            ordinal: 1,
            kind: 'agent',
            status: 'running',
            started_at: new Date(BASE_MS + 60 * 60 * 1000).toISOString(),
            steps: [],
            items: [openerItem(input.promptId!)],
          },
        ],
        has_more: false,
      });
      throw new DaemonApiError({ code: 40927, msg: 'prompt_id already used', requestId: 'r1' });
    });
    h.startLiveTurn('s1', 't-live');
    h.failLiveTurn('s1', 't-live');
    await flushAsync();

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    expect(h.submitPrompt).toHaveBeenCalledTimes(1);
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed)).not.toBeNull();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).toBeNull();
    expect(
      h.warningsStore.warnings.some((notice) => notice.title === 'conversation.quotaAutoResumeFailedTitle'),
    ).toBe(false);
  });

  it('retries with a fresh prompt id when a prompt_id conflict left no running turn', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({ enabled: true, usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }) });
    h.submitPrompt.mockImplementationOnce(async () => {
      throw new DaemonApiError({ code: 40927, msg: 'prompt_id already used', requestId: 'r1' });
    });
    h.startLiveTurn('s1', 't-live');
    h.failLiveTurn('s1', 't-live');
    await flushAsync();

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    expect(h.submitPrompt).toHaveBeenCalledTimes(1);
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed)).toBeNull();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).not.toBeNull();

    await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_RETRY_DELAYS_MS[0]);
    expect(h.submitPrompt).toHaveBeenCalledTimes(2);
    expect(h.submitPrompt.mock.calls[1]![1].promptId).not.toBe(h.submitPrompt.mock.calls[0]![1].promptId);
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed)).not.toBeNull();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).toBeNull();
    expect(
      h.warningsStore.warnings.some((notice) => notice.title === 'conversation.quotaAutoResumeFailedTitle'),
    ).toBe(false);
  });

  it('withdraws a conflicting queued prompt id before rotating on prompt_id conflict', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({ enabled: true, usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }) });
    const conflictingPromptId = stablePromptId('kimi-quota-auto-resume:s1:t-conflict-queued');
    h.submitPrompt.mockImplementationOnce(async () => {
      throw new DaemonApiError({ code: 40927, msg: 'prompt_id already used', requestId: 'r1' });
    });
    h.startLiveTurn('s1', 't-conflict-queued');
    h.failLiveTurn('s1', 't-conflict-queued');
    await flushAsync();

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    expect(h.submitPrompt).toHaveBeenCalledTimes(1);
    expect(h.abortPrompt).toHaveBeenCalledWith('s1', conflictingPromptId);
    const stored = JSON.parse(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)!) as {
      promptId?: string;
      dispatchedAt?: string;
    };
    expect(stored.promptId).not.toBe(conflictingPromptId);
    expect(stored.dispatchedAt).toBeUndefined();

    await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_RETRY_DELAYS_MS[0]);
    expect(h.submitPrompt).toHaveBeenCalledTimes(2);
    expect(h.submitPrompt.mock.calls[1]![1].promptId).toBe(stored.promptId);
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed)).not.toBeNull();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).toBeNull();
  });

  it('declines reconnect-replayed local quota failures whose failure-time identity was never pinned', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({
      enabled: true,
      managedAuth: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    h.setExternalUserId('u2');
    h.pushTurnsPage('s1', [
      {
        turn_id: 't-unseen-local-replay',
        ordinal: 0,
        kind: 'agent',
        status: 'ended',
        outcome: 'failed',
        started_at: new Date(BASE_MS - 30_000).toISOString(),
        ended_at: new Date(BASE_MS).toISOString(),
        steps: [],
        error: QUOTA_403,
      },
    ]);
    await flushAsync();
    expect(h.getUsage).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    expect(h.submitPrompt).not.toHaveBeenCalled();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).toBeNull();
  });

  it('cancels a reconnect-replayed local auto-resume when the host account changes in another window', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({
      enabled: true,
      managedAuth: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    await flushAsync();
    h.startLiveTurn('s1', 't-local-replay');
    h.setAgentStatus('s1', 'idle');
    h.pushTurnsPage('s1', [
      {
        turn_id: 't-local-replay',
        ordinal: 0,
        kind: 'agent',
        status: 'ended',
        outcome: 'failed',
        started_at: new Date(BASE_MS - 30_000).toISOString(),
        ended_at: new Date(BASE_MS).toISOString(),
        steps: [],
        error: QUOTA_403,
      },
    ]);
    await flushAsync();
    expect(h.getUsage).toHaveBeenCalledTimes(1);
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).not.toBeNull();

    h.setExternalUserId('u2');
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    expect(h.submitPrompt).not.toHaveBeenCalled();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).toBeNull();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed)).toBeNull();
  });

  it('cancels a pending local auto-resume when the managed workspace switches locally or in another window', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const local = await bootClient({
      enabled: true,
      managedAuth: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    await flushAsync();
    local.startLiveTurn('s1', 't1');
    local.failLiveTurn('s1', 't1');
    await flushAsync();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).not.toBeNull();

    const switched = await local.client.switchManagedWorkspace({ kind: 'business', businessId: 'b1' }, 'Biz');
    expect(switched.ok).toBe(true);
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).toBeNull();
    await vi.advanceTimersByTimeAsync(2 * 60 * 60 * 1000);
    expect(local.submitPrompt).not.toHaveBeenCalled();

    vi.resetModules();
    const remoteResetAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    const remote = await bootClient({
      enabled: true,
      managedAuth: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt: remoteResetAt } }),
    });
    await flushAsync();
    remote.startLiveTurn('s1', 't1');
    remote.failLiveTurn('s1', 't1');
    await flushAsync();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).not.toBeNull();

    remote.setExternalWorkspaceKey('business:b1');
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    expect(remote.submitPrompt).not.toHaveBeenCalled();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).toBeNull();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed)).toBeNull();
  });

  it('does not submit when auto-resume is disabled during the final identity lookup', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({
      enabled: true,
      sshBackground: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    h.startLiveTurn('s1', 't-ssh');
    h.failLiveTurn('s1', 't-ssh');
    await flushAsync();
    expect(h.remoteGetUserInfo).toHaveBeenCalledTimes(2);

    let identityChecks = 0;
    let releaseIdentity!: () => void;
    let identityReached!: () => void;
    const identityPending = new Promise<void>((resolve) => {
      identityReached = resolve;
    });
    const baseRemoteGetUserInfo = h.remoteGetUserInfo.getMockImplementation()!;
    h.remoteGetUserInfo.mockImplementation(async () => {
      identityChecks += 1;
      if (identityChecks === 5) {
        identityReached();
        await new Promise<void>((resolve) => {
          releaseIdentity = resolve;
        });
      }
      return baseRemoteGetUserInfo();
    });

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    await identityPending;
    await flushAsync();
    expect(h.submitPrompt).not.toHaveBeenCalled();
    expect(await h.configStore.setExperimentalFlag('quota_auto_resume', false)).toBe(true);
    await flushAsync();
    releaseIdentity();
    await flushAsync();

    expect(h.submitPrompt).not.toHaveBeenCalled();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed)).toBeNull();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).toBeNull();
  });

  it('records the consumed window when a lost submit response launched a turn without socket events', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({
      enabled: true,
      managedAuth: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    await flushAsync();
    h.startLiveTurn('s1', 't1');
    h.failLiveTurn('s1', 't1');
    await flushAsync();

    h.submitPrompt.mockImplementationOnce(async (_sid, input) => {
      h.getAgentTurns.mockImplementation(async () => ({
        turns: [
          {
            turn_id: 't-auto-launched',
            ordinal: 1,
            kind: 'agent',
            status: 'running',
            started_at: new Date().toISOString(),
            steps: [],
            items: [openerItem(input.promptId!)],
          },
        ],
        has_more: false,
      }));
      throw new Error('network response lost');
    });

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    await flushAsync();
    expect(h.submitPrompt).toHaveBeenCalledTimes(1);
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed)).not.toBeNull();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).toBeNull();
    expect(
      h.warningsStore.warnings.some((notice) => notice.title === 'conversation.quotaAutoResumeFailedTitle'),
    ).toBe(false);
  });

  it('keeps the pending failure identity pin across more than eight subsequent completed turns', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({
      enabled: true,
      managedAuth: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    await flushAsync();
    h.startLiveTurn('s1', 't-pending');
    h.failLiveTurn('s1', 't-pending');
    await flushAsync();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).not.toBeNull();

    const lease = h.client.retainSessionExecution('s2');
    await lease.ready;
    for (let index = 0; index < 10; index += 1) {
      const turnId = `t-later-${index}`;
      h.startLiveTurn('s2', turnId);
      h.endLiveTurn('s2', {
        turn_id: turnId,
        ordinal: index,
        kind: 'agent',
        status: 'ended',
        outcome: 'completed',
        started_at: new Date().toISOString(),
        ended_at: new Date().toISOString(),
        steps: [],
      });
      await flushAsync();
    }

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    expect(h.submitPrompt).toHaveBeenCalledTimes(1);
    expect(h.submitPrompt.mock.calls[0]![0]).toBe('s1');
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed)).not.toBeNull();
  });

  it('settles profile writes started during the final identity lookup before submitting', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({
      enabled: true,
      managedAuth: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    await flushAsync();
    h.startLiveTurn('s1', 't-profile-race');
    h.failLiveTurn('s1', 't-profile-race');
    await flushAsync();

    const getUserInfo = vi.mocked(h.api.getUserInfo!);
    getUserInfo.mockClear();
    const baseGetUserInfo = getUserInfo.getMockImplementation()!;
    let identityCalls = 0;
    let identityReached!: () => void;
    let releaseIdentity!: () => void;
    const identityPending = new Promise<void>((resolve) => {
      identityReached = resolve;
    });
    getUserInfo.mockImplementation(async () => {
      identityCalls += 1;
      if (identityCalls === 3) {
        identityReached();
        await new Promise<void>((resolve) => {
          releaseIdentity = resolve;
        });
      }
      return baseGetUserInfo();
    });

    let releaseProfile!: (value: AppSessionProfileUpdate) => void;
    let profileStarted!: () => void;
    const profilePending = new Promise<void>((resolve) => {
      profileStarted = resolve;
    });
    vi.mocked(h.api.updateSession!).mockImplementationOnce(
      () =>
        new Promise<AppSessionProfileUpdate>((resolve) => {
          releaseProfile = resolve;
          profileStarted();
        }),
    );

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    await identityPending;
    h.permissionsStore.setPermission('manual');
    await profilePending;
    releaseIdentity();
    await flushAsync();

    expect(h.api.updateSession).toHaveBeenCalledTimes(1);
    expect(h.submitPrompt).not.toHaveBeenCalled();

    releaseProfile(sessionProfileOf(clientSession('s1')));
    await flushAsync();
    expect(h.submitPrompt).toHaveBeenCalledTimes(1);
  });

  it('revalidates SSH identity after a profile write started during the final identity lookup settles', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({
      enabled: true,
      sshBackground: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    await flushAsync();
    h.startLiveTurn('s1', 't-ssh-profile-race');
    h.failLiveTurn('s1', 't-ssh-profile-race');
    await flushAsync();

    const baseGetUserInfo = h.remoteGetUserInfo.getMockImplementation()!;
    const baseGetAgentTurns = h.getAgentTurns.getMockImplementation()!;
    let turnLookups = 0;
    h.getAgentTurns.mockImplementation(async (sid: string) => {
      turnLookups += 1;
      return baseGetAgentTurns(sid);
    });
    let identityReached!: () => void;
    let releaseIdentity!: () => void;
    const identityPending = new Promise<void>((resolve) => {
      identityReached = resolve;
    });
    let blocked = false;
    h.remoteGetUserInfo.mockImplementation(async () => {
      if (!blocked && turnLookups >= 2) {
        blocked = true;
        identityReached();
        await new Promise<void>((resolve) => {
          releaseIdentity = resolve;
        });
      }
      return baseGetUserInfo();
    });

    let releaseProfile!: (value: AppSessionProfileUpdate) => void;
    let profileStarted!: () => void;
    const profilePending = new Promise<void>((resolve) => {
      profileStarted = resolve;
    });
    vi.mocked(h.api.updateSession!).mockImplementationOnce(
      () =>
        new Promise<AppSessionProfileUpdate>((resolve) => {
          releaseProfile = resolve;
          profileStarted();
        }),
    );

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    await identityPending;
    h.permissionsStore.setPermission('manual');
    await profilePending;
    releaseIdentity();
    await flushAsync();
    expect(h.submitPrompt).not.toHaveBeenCalled();

    h.setRemoteUserId('ssh-u2');
    releaseProfile(sessionProfileOf(clientSession('s1')));
    await flushAsync();

    expect(h.submitPrompt).not.toHaveBeenCalled();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).toBeNull();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed)).toBeNull();
  });

  it('declines a live local quota failure when the managed account changed while the turn was running', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({
      enabled: true,
      managedAuth: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    await flushAsync();
    h.startLiveTurn('s1', 't-running-across-auth');
    await flushAsync();

    const switched = await h.client.switchManagedWorkspace({ kind: 'business', businessId: 'b1' }, 'Biz');
    expect(switched.ok).toBe(true);
    h.failLiveTurn('s1', 't-running-across-auth');
    await flushAsync();

    expect(h.getUsage).not.toHaveBeenCalled();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).toBeNull();
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    expect(h.submitPrompt).not.toHaveBeenCalled();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed)).toBeNull();
  });

  it('keeps an SSH-owned reservation and pin when the local managed workspace changes', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({
      enabled: true,
      sshBackground: true,
      managedAuth: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    await flushAsync();
    h.startLiveTurn('s1', 't-ssh-local-switch');
    h.failLiveTurn('s1', 't-ssh-local-switch');
    await flushAsync();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).not.toBeNull();

    const switched = await h.client.switchManagedWorkspace({ kind: 'business', businessId: 'b1' }, 'Biz');
    expect(switched.ok).toBe(true);
    await flushAsync();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).not.toBeNull();

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    await flushAsync();
    expect(h.submitPrompt).toHaveBeenCalledTimes(1);
    expect(h.submitPrompt.mock.calls[0]![0]).toBe('s1');
  });

  it('still cancels a local reservation when the local managed workspace changes', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({
      enabled: true,
      managedAuth: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    await flushAsync();
    h.startLiveTurn('s1', 't-local-switch');
    h.failLiveTurn('s1', 't-local-switch');
    await flushAsync();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).not.toBeNull();

    const switched = await h.client.switchManagedWorkspace({ kind: 'business', businessId: 'b1' }, 'Biz');
    expect(switched.ok).toBe(true);
    await flushAsync();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).toBeNull();

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    await flushAsync();
    expect(h.submitPrompt).not.toHaveBeenCalled();
  });

  it('confirms a lost auto-resume launch across history after a newer turn has started', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({
      enabled: true,
      managedAuth: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    await flushAsync();
    h.startLiveTurn('s1', 't1');
    h.failLiveTurn('s1', 't1');
    await flushAsync();

    h.submitPrompt.mockImplementationOnce(async (_sid, input) => {
      h.getAgentTurns.mockImplementation(async () => ({
        turns: [
          {
            turn_id: 't1',
            ordinal: 0,
            kind: 'agent',
            status: 'ended',
            outcome: 'failed',
            started_at: new Date(BASE_MS).toISOString(),
            ended_at: new Date(BASE_MS + 1000).toISOString(),
            steps: [],
            items: [],
          },
          {
            turn_id: 't-auto-launched',
            ordinal: 1,
            kind: 'agent',
            status: 'ended',
            outcome: 'completed',
            started_at: new Date(BASE_MS + 2000).toISOString(),
            ended_at: new Date(BASE_MS + 3000).toISOString(),
            steps: [],
            items: [openerItem(input.promptId!)],
          },
          {
            turn_id: 't-newer-manual',
            ordinal: 2,
            kind: 'agent',
            status: 'running',
            started_at: new Date(BASE_MS + 4000).toISOString(),
            steps: [],
            items: [openerItem('msg_00000000000000000000000000000001')],
          },
        ],
        has_more: false,
      }));
      throw new Error('network response lost');
    });

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    await flushAsync();
    expect(h.submitPrompt).toHaveBeenCalledTimes(1);
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed)).not.toBeNull();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).toBeNull();

    await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_RETRY_DELAYS_MS[0]);
    expect(h.submitPrompt).toHaveBeenCalledTimes(1);
  });

  it('paginates older turns to confirm a lost auto-resume launch buried behind many newer turns', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({
      enabled: true,
      managedAuth: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    await flushAsync();
    h.startLiveTurn('s1', 't1');
    h.failLiveTurn('s1', 't1');
    await flushAsync();

    h.submitPrompt.mockImplementationOnce(async (_sid, input) => {
      const newerTurns = Array.from({ length: 20 }, (_, index) => ({
        turn_id: `t-newer-${index}`,
        ordinal: index + 2,
        kind: 'agent' as const,
        status: 'ended' as const,
        outcome: 'completed' as const,
        started_at: new Date(BASE_MS + 4000 + index * 1000).toISOString(),
        ended_at: new Date(BASE_MS + 4500 + index * 1000).toISOString(),
        steps: [],
        items: [openerItem(`msg_0000000000000000000000000000001${index % 10}`)],
      }));
      h.getAgentTurns.mockImplementation(async (_sid: string, _agent?: string, query?: { beforeOrdinal?: number }) => {
        if (query?.beforeOrdinal === undefined) {
          return { turns: newerTurns, has_more: true };
        }
        expect(query.beforeOrdinal).toBe(2);
        return {
          turns: [
            {
              turn_id: 't1',
              ordinal: 0,
              kind: 'agent',
              status: 'ended',
              outcome: 'failed',
              started_at: new Date(BASE_MS).toISOString(),
              ended_at: new Date(BASE_MS + 1000).toISOString(),
              steps: [],
              items: [],
            },
            {
              turn_id: 't-auto-launched',
              ordinal: 1,
              kind: 'agent',
              status: 'ended',
              outcome: 'completed',
              started_at: new Date(BASE_MS + 2000).toISOString(),
              ended_at: new Date(BASE_MS + 3000).toISOString(),
              steps: [],
              items: [openerItem(input.promptId!)],
            },
          ],
          has_more: false,
        };
      });
      throw new Error('network response lost');
    });

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    await flushAsync();
    expect(h.submitPrompt).toHaveBeenCalledTimes(1);
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed)).not.toBeNull();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).toBeNull();
  });

  it('retains the consumed fallback reservation after the auto-resumed turn completes when consumed storage fails', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({
      enabled: true,
      managedAuth: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    await flushAsync();
    h.startLiveTurn('s1', 't1');
    h.failLiveTurn('s1', 't1');
    await flushAsync();

    h.submitPrompt.mockImplementationOnce(async (sid, input) => {
      h.startLiveTurn(sid, 't-auto', input.promptId);
      return { promptId: input.promptId!, userMessageId: input.promptId!, status: 'running' };
    });
    const baseSetItem = globalThis.localStorage.setItem.bind(globalThis.localStorage);
    vi.spyOn(globalThis.localStorage, 'setItem').mockImplementation((key: string, value: string) => {
      if (key === STORAGE_KEYS.quotaAutoResumeConsumed) throw new DOMException('full', 'QuotaExceededError');
      baseSetItem(key, value);
    });

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    await flushAsync();
    expect(h.submitPrompt).toHaveBeenCalledTimes(1);
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).not.toBeNull();

    h.endLiveTurn('s1', {
      turn_id: 't-auto',
      ordinal: 1,
      kind: 'agent',
      status: 'ended',
      outcome: 'completed',
      started_at: new Date(BASE_MS + 60 * 60 * 1000 + 15_000).toISOString(),
      ended_at: new Date(BASE_MS + 60 * 60 * 1000 + 16_000).toISOString(),
      steps: [],
    });
    await flushAsync();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).not.toBeNull();

    await h.client.selectSession('s2');
    await vi.waitFor(() => expect(h.client.sessionLoading.value).toBe(false));
    h.startLiveTurn('s2', 't2');
    h.failLiveTurn('s2', 't2');
    await vi.advanceTimersByTimeAsync(15_000);
    expect(h.submitPrompt).toHaveBeenCalledTimes(1);
  });

  it('rechecks turn history after the final identity and model stability loop', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({
      enabled: true,
      managedAuth: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    await flushAsync();
    h.startLiveTurn('s1', 't-loop-race');
    h.failLiveTurn('s1', 't-loop-race');
    await flushAsync();

    const baseGetAgentTurns = h.getAgentTurns.getMockImplementation()!;
    let historyLookups = 0;
    h.getAgentTurns.mockImplementation(async (sid: string) => {
      historyLookups += 1;
      const base = await baseGetAgentTurns(sid);
      if (historyLookups < 2) return base;
      return {
        turns: [
          ...base.turns,
          {
            turn_id: 't-external-newer',
            ordinal: 1,
            kind: 'agent' as const,
            status: 'ended' as const,
            outcome: 'completed' as const,
            started_at: new Date(BASE_MS + 60 * 60 * 1000 + 5_000).toISOString(),
            ended_at: new Date(BASE_MS + 60 * 60 * 1000 + 6_000).toISOString(),
            steps: [],
            items: [openerItem('msg_externalnewer0000000000000000')],
          },
        ],
        has_more: false,
      };
    });

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    await flushAsync();
    expect(historyLookups).toBeGreaterThanOrEqual(2);
    expect(h.submitPrompt).not.toHaveBeenCalled();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).toBeNull();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed)).toBeNull();
  });

  it('keeps the winning candidate identity pin protected when concurrent failures race admission', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({
      enabled: true,
      managedAuth: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    await flushAsync();
    const lease = h.client.retainSessionExecution('s2');
    await lease.ready;

    h.startLiveTurn('s1', 't-admit-1');
    h.failLiveTurn('s1', 't-admit-1');
    h.startLiveTurn('s2', 't-admit-2');
    h.failLiveTurn('s2', 't-admit-2');
    await flushAsync();
    expect(JSON.parse(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)!)).toMatchObject({
      sessionId: 's1',
      failedTurnId: 't-admit-1',
    });

    for (let index = 0; index < 10; index += 1) {
      const turnId = `t-later-${index}`;
      h.startLiveTurn('s2', turnId);
      h.endLiveTurn('s2', {
        turn_id: turnId,
        ordinal: index,
        kind: 'agent',
        status: 'ended',
        outcome: 'completed',
        started_at: new Date().toISOString(),
        ended_at: new Date().toISOString(),
        steps: [],
      });
      await flushAsync();
    }

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    await flushAsync();
    expect(h.submitPrompt).toHaveBeenCalledTimes(1);
    expect(h.submitPrompt.mock.calls[0]![0]).toBe('s1');
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed)).not.toBeNull();
  });

  it('refuses an unknown explicit server session model instead of falling back to the managed default', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({
      enabled: true,
      managedAuth: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    h.startLiveTurn('s1', 't-stale-catalog');
    h.failLiveTurn('s1', 't-stale-catalog');
    await flushAsync();

    vi.mocked(h.api.getSessionProfile!).mockResolvedValue(
      sessionProfileOf({ ...clientSession('s1'), model: 'custom-new-model' }),
    );
    vi.mocked(h.api.listModels!).mockResolvedValue([
      { id: 'k2', provider: MANAGED_KIMI_CODE_PROVIDER_ID, model: 'k2', maxContextSize: 200000 },
      { id: 'custom-new-model', provider: 'custom-openai', model: 'custom-new-model', maxContextSize: 128000 },
    ]);

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    await flushAsync();
    expect(h.submitPrompt).not.toHaveBeenCalled();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).toBeNull();

    const stillUnknown = await bootClient({
      enabled: true,
      managedAuth: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    stillUnknown.startLiveTurn('s1', 't-stale-catalog-2');
    stillUnknown.failLiveTurn('s1', 't-stale-catalog-2');
    await flushAsync();
    vi.mocked(stillUnknown.api.getSessionProfile!).mockResolvedValue(
      sessionProfileOf({ ...clientSession('s1'), model: 'custom-new-model' }),
    );

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    await flushAsync();
    expect(stillUnknown.submitPrompt).not.toHaveBeenCalled();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).toBeNull();
  });

  it('revalidates identity after a profile write started during the final readiness recheck settles', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({
      enabled: true,
      managedAuth: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    h.startLiveTurn('s1', 't-post-settle');
    h.failLiveTurn('s1', 't-post-settle');
    await flushAsync();

    const profileResolvers: Array<(value: AppSessionProfileUpdate) => void> = [];
    vi.mocked(h.api.updateSession!).mockImplementation(
      () =>
        new Promise<AppSessionProfileUpdate>((resolve) => {
          profileResolvers.push(resolve);
        }),
    );
    const originalGetAgentTurns = h.getAgentTurns.getMockImplementation()!;
    const turnLookupResolvers: Array<() => void> = [];
    let turnLookups = 0;
    h.getAgentTurns.mockImplementation(async (sid: string) => {
      turnLookups += 1;
      if (turnLookups === 2 || turnLookups === 3) {
        await new Promise<void>((resolve) => {
          turnLookupResolvers.push(resolve);
        });
      }
      return originalGetAgentTurns(sid);
    });

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    await vi.waitFor(() => expect(turnLookupResolvers.length).toBe(1));
    h.permissionsStore.setPermission('manual');
    await vi.waitFor(() => expect(profileResolvers.length).toBe(1));
    turnLookupResolvers[0]!();
    await flushAsync();
    expect(h.submitPrompt).not.toHaveBeenCalled();

    profileResolvers[0]!(sessionProfileOf(clientSession('s1')));
    await vi.waitFor(() => expect(turnLookupResolvers.length).toBe(2));
    h.permissionsStore.setPermission('auto');
    await vi.waitFor(() => expect(profileResolvers.length).toBe(2));
    turnLookupResolvers[1]!();
    await flushAsync();
    expect(h.submitPrompt).not.toHaveBeenCalled();

    h.setExternalUserId('u2');
    profileResolvers[1]!(sessionProfileOf(clientSession('s1')));
    await flushAsync();
    expect(h.submitPrompt).not.toHaveBeenCalled();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).toBeNull();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed)).toBeNull();
  });

  it('declines a quota failure for a turn first observed as already running on a history page', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({
      enabled: true,
      managedAuth: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    await flushAsync();
    h.setExternalUserId('u2');
    h.setAgentStatus('s1', 'running');
    h.pushTurnsPage('s1', [
      {
        turn_id: 't-historical-running',
        ordinal: 0,
        kind: 'agent',
        status: 'running',
        started_at: new Date(BASE_MS - 60_000).toISOString(),
        steps: [],
      },
    ]);
    await flushAsync();
    h.pushTurnsPage('s1', [
      {
        turn_id: 't-historical-running',
        ordinal: 0,
        kind: 'agent',
        status: 'ended',
        outcome: 'failed',
        started_at: new Date(BASE_MS - 60_000).toISOString(),
        ended_at: new Date(BASE_MS).toISOString(),
        steps: [],
        error: QUOTA_403,
      },
    ]);
    h.setAgentStatus('s1', 'idle');
    await flushAsync();

    expect(h.getUsage).not.toHaveBeenCalled();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).toBeNull();
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    expect(h.submitPrompt).not.toHaveBeenCalled();
  });

  it('retries with the same prompt id when the final identity snapshot fails transiently at fire time', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({
      enabled: true,
      managedAuth: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    h.startLiveTurn('s1', 't-transient-final-id');
    h.failLiveTurn('s1', 't-transient-final-id');
    await flushAsync();

    vi.mocked(h.api.getUserInfo!).mockResolvedValueOnce({ kind: 'error', status: 503, message: 'upstream timeout' });
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    await flushAsync();
    expect(h.submitPrompt).not.toHaveBeenCalled();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).not.toBeNull();
    expect(
      h.warningsStore.warnings.some((notice) => notice.title === 'conversation.quotaAutoResumeFailedTitle'),
    ).toBe(false);

    await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_RETRY_DELAYS_MS[0]);
    await flushAsync();
    expect(h.submitPrompt).toHaveBeenCalledTimes(1);
    expect(h.submitPrompt.mock.calls[0]![1].promptId).toBe(
      stablePromptId('kimi-quota-auto-resume:s1:t-transient-final-id'),
    );
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed)).not.toBeNull();
  });

  it('rejects a custom server main-agent model even when the wire session omits the model and the host default is managed', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({
      enabled: true,
      managedAuth: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    h.modelsStore.setModels([
      { id: 'k2', provider: MANAGED_KIMI_CODE_PROVIDER_ID, model: 'k2', maxContextSize: 200000 },
      { id: 'custom-remote', provider: 'custom-openai', model: 'custom-remote', maxContextSize: 128000 },
    ]);
    h.startLiveTurn('s1', 't-wire-model');
    h.failLiveTurn('s1', 't-wire-model');
    await flushAsync();

    vi.mocked(h.api.getSessionProfile!).mockResolvedValue({
      session: wireSessionOf(clientSession('s1', 'k2')),
      agent: {
        status: 'idle',
        compacting: false,
        model: 'custom-remote',
        planMode: false,
        swarmMode: false,
        towerMode: false,
      },
    });

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    await flushAsync();
    expect(h.api.getSessionProfile).toHaveBeenCalled();
    expect(h.submitPrompt).not.toHaveBeenCalled();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).toBeNull();
  });

  it('refreshes the server model for a restored session whose blank cached model falls back to a custom host default', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const shared = new Map<string, string>();
    const first = await bootClient({
      enabled: true,
      managedAuth: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
      storage: shared,
    });
    first.startLiveTurn('s1', 't0');
    first.failLiveTurn('s1', 't0');
    await flushAsync();
    expect(JSON.parse(shared.get(STORAGE_KEYS.quotaAutoResumePending)!)).toMatchObject({
      sessionId: 's1',
      failedTurnId: 't0',
      resetAt,
    });

    vi.clearAllTimers();
    vi.setSystemTime(BASE_MS);
    const restored = await bootClient({
      enabled: true,
      managedAuth: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
      storage: shared,
    });
    restored.modelsStore.setModels([
      { id: 'k2', provider: MANAGED_KIMI_CODE_PROVIDER_ID, model: 'k2', maxContextSize: 200000 },
      { id: 'custom-default', provider: 'custom-openai', model: 'custom-default', maxContextSize: 128000 },
    ]);
    restored.modelsStore.setDefaultModel('custom-default');
    restored.sessionsStore.updateSession('s1', (s) => ({ ...s, model: '' }));

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    await flushAsync();

    expect(restored.api.getSessionProfile).toHaveBeenCalledWith('s1', expect.objectContaining({ background: true }));
    expect(restored.submitPrompt).toHaveBeenCalledTimes(1);
    expect(shared.has(STORAGE_KEYS.quotaAutoResumePending)).toBe(false);
  });

  it('still withdraws a queued auto-resume prompt after opt-out when the first abort fails transiently', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({
      enabled: true,
      managedAuth: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    let releaseAbort!: () => void;
    h.submitPrompt.mockImplementationOnce(async (_sid, input) => ({
      promptId: input.promptId!,
      userMessageId: input.promptId!,
      status: 'queued',
    }));
    h.abortPrompt
      .mockImplementationOnce(
        () =>
          new Promise<{ aborted: boolean }>((_resolve, reject) => {
            releaseAbort = () => reject(new Error('abort transport lost'));
          }),
      )
      .mockResolvedValueOnce({ aborted: true });
    h.startLiveTurn('s1', 't-queued-optout');
    h.failLiveTurn('s1', 't-queued-optout');
    await flushAsync();

    const advance = vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    await vi.waitFor(() => expect(h.abortPrompt).toHaveBeenCalledTimes(1));
    expect(await h.configStore.setExperimentalFlag('quota_auto_resume', false)).toBe(true);
    await flushAsync();
    expect(JSON.parse(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)!)).toMatchObject({
      sessionId: 's1',
      failedTurnId: 't-queued-optout',
      dispatchedAt: expect.any(String),
    });
    releaseAbort();
    await advance;
    await flushAsync();

    expect(h.submitPrompt).toHaveBeenCalledTimes(1);
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).not.toBeNull();

    await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_RETRY_DELAYS_MS[0]);
    await flushAsync();
    expect(h.abortPrompt).toHaveBeenCalledTimes(2);
    expect(h.abortPrompt.mock.calls[1]).toEqual(h.abortPrompt.mock.calls[0]);
    expect(h.submitPrompt).toHaveBeenCalledTimes(1);
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).toBeNull();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed)).toBeNull();
  });

  it('records consumption from a live auto-resume turn event after the submit response was lost on opt-out', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({
      enabled: true,
      managedAuth: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    const resumePromptId = stablePromptId('kimi-quota-auto-resume:s1:t-lost-live');
    h.submitPrompt.mockImplementationOnce(async () => {
      expect(await h.configStore.setExperimentalFlag('quota_auto_resume', false)).toBe(true);
      throw new Error('submit response lost');
    });
    h.startLiveTurn('s1', 't-lost-live');
    h.failLiveTurn('s1', 't-lost-live');
    await flushAsync();

    const advance = vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    await vi.waitFor(() => expect(h.submitPrompt).toHaveBeenCalledTimes(1));
    h.getAgentTurns.mockRejectedValueOnce(new Error('history offline'));
    await advance;
    await flushAsync();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).not.toBeNull();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed)).toBeNull();

    h.startLiveTurn('s1', 't-resumed-live', resumePromptId, {
      kimi_quota_auto_resume: { turnId: 't-lost-live', resetAt },
    });
    await flushAsync();
    await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_RETRY_DELAYS_MS[0]);
    await flushAsync();
    expect(h.abortPrompt).not.toHaveBeenCalled();
    expect(h.submitPrompt).toHaveBeenCalledTimes(1);
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed)).not.toBeNull();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).toBeNull();
  });

  it('does not settle a restored cleanup for prompt B when a different auto-resume prompt A starts', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const promptB = stablePromptId('kimi-quota-auto-resume:s1:t-restore-b');
    const promptA = stablePromptId('kimi-quota-auto-resume:s1:t-earlier-a');
    const shared = new Map<string, string>([
      [
        STORAGE_KEYS.quotaAutoResumePending,
        JSON.stringify({
          sessionId: 's1',
          failedTurnId: 't-restore-b',
          resetAt,
          failedAt: BASE_MS,
          updatedAt: BASE_MS,
          promptId: promptB,
          dispatchedAt: new Date(BASE_MS).toISOString(),
        }),
      ],
    ]);
    const h = await bootClient({
      enabled: true,
      managedAuth: true,
      deferTurns: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
      storage: shared,
    });
    h.abortPrompt.mockRejectedValueOnce(new Error('abort transport lost'));
    h.releaseTurnLookups();
    await flushAsync();
    expect(h.abortPrompt).toHaveBeenCalledTimes(1);
    expect(h.abortPrompt).toHaveBeenCalledWith('s1', promptB);
    expect(JSON.parse(shared.get(STORAGE_KEYS.quotaAutoResumePending)!)).toMatchObject({ promptId: promptB });
    h.getAgentTurns.mockImplementation(async () => ({ turns: [], has_more: false }));

    const runningA = {
      turn_id: 't-delayed-a',
      ordinal: 1,
      kind: 'agent' as const,
      status: 'running' as const,
      started_at: new Date(BASE_MS + 1_000).toISOString(),
      steps: [],
    };
    h.emitConversation('s1', { type: 'turn.started', turn: runningA });
    h.emitConversation('s1', {
      type: 'item.started',
      turn_id: runningA.turn_id,
      item: openerItem(promptA, { kimi_quota_auto_resume: { turnId: 't-earlier-a', resetAt } }),
    });
    h.emitConversation('s1', { type: 'turn.started', turn: runningA });
    await flushAsync();

    expect(shared.has(STORAGE_KEYS.quotaAutoResumeConsumed)).toBe(false);
    expect(JSON.parse(shared.get(STORAGE_KEYS.quotaAutoResumePending)!)).toMatchObject({
      promptId: promptB,
      dispatchedAt: expect.any(String),
    });

    await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_RETRY_DELAYS_MS[0]!);
    await flushAsync();
    expect(h.abortPrompt).toHaveBeenCalledTimes(2);
    expect(h.abortPrompt.mock.calls[1]).toEqual(['s1', promptB]);
    expect(shared.has(STORAGE_KEYS.quotaAutoResumePending)).toBe(false);
    expect(shared.has(STORAGE_KEYS.quotaAutoResumeConsumed)).toBe(false);
  });

  it('releases an unadopted local reservation from another tab when the managed workspace switches', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const shared = new Map<string, string>();
    const h = await bootClient({
      enabled: true,
      managedAuth: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
      storage: shared,
    });
    await flushAsync();
    shared.set(
      STORAGE_KEYS.quotaAutoResumePending,
      JSON.stringify({
        sessionId: 's1',
        failedTurnId: 't-other-tab',
        resetAt,
        failedAt: BASE_MS,
        updatedAt: BASE_MS,
        promptId: stablePromptId('kimi-quota-auto-resume:s1:t-other-tab'),
      }),
    );

    const switched = await h.client.switchManagedWorkspace({ kind: 'business', businessId: 'b1' }, 'Biz');
    expect(switched.ok).toBe(true);
    await flushAsync();
    expect(shared.has(STORAGE_KEYS.quotaAutoResumePending)).toBe(false);

    await h.client.selectSession('s2');
    await flushAsync();
    h.startLiveTurn('s2', 't-after-switch');
    h.failLiveTurn('s2', 't-after-switch');
    await flushAsync();
    expect(JSON.parse(shared.get(STORAGE_KEYS.quotaAutoResumePending)!)).toMatchObject({
      sessionId: 's2',
      failedTurnId: 't-after-switch',
    });

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    expect(h.submitPrompt).toHaveBeenCalledTimes(1);
    expect(h.submitPrompt.mock.calls[0]![0]).toBe('s2');
  });

  it('protects an admission-in-flight identity pin from the pin cap while reservation claiming is pending', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({
      enabled: true,
      managedAuth: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    let releaseLock!: () => void;
    let lockRequested = false;
    const request = vi.fn((_name: string, _opts: unknown, fn: () => Promise<unknown>) => {
      if (!lockRequested) {
        lockRequested = true;
        return new Promise((resolve) => {
          releaseLock = () => resolve(fn());
        });
      }
      return fn();
    });
    vi.stubGlobal('navigator', { locks: { request } });

    h.startLiveTurn('s1', 't-admit-slow');
    await flushAsync();
    h.failLiveTurn('s1', 't-admit-slow');
    await vi.waitFor(() => expect(lockRequested).toBe(true));

    await h.client.selectSession('s2');
    await flushAsync();
    for (let index = 0; index < 10; index += 1) {
      h.startLiveTurn('s2', `t-running-${index}`);
    }
    await flushAsync();
    releaseLock();
    await flushAsync();

    expect(JSON.parse(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)!)).toMatchObject({
      sessionId: 's1',
      failedTurnId: 't-admit-slow',
    });
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    expect(h.submitPrompt).toHaveBeenCalledTimes(1);
    expect(h.submitPrompt.mock.calls[0]![0]).toBe('s1');
  });

  it('does not consume the reset window when a withdrawn prompt turn end frame arrives after abort resolves', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({ enabled: true, usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }) });
    h.submitPrompt.mockImplementationOnce(async (_sid, input) => ({
      promptId: input.promptId!,
      userMessageId: input.promptId!,
      status: 'queued',
    }));
    h.abortPrompt.mockImplementationOnce(async (sid, promptId) => {
      h.startLiveTurn(sid, 't-delayed-cancel', promptId);
      return { aborted: true };
    });
    h.startLiveTurn('s1', 't-held');
    h.failLiveTurn('s1', 't-held');
    await flushAsync();

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    expect(h.submitPrompt).toHaveBeenCalledTimes(1);
    expect(h.abortPrompt).toHaveBeenCalledTimes(1);
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed)).toBeNull();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).toBeNull();

    h.endLiveTurn('s1', {
      turn_id: 't-delayed-cancel',
      ordinal: 1,
      kind: 'agent',
      status: 'ended',
      outcome: 'interrupted',
      end_reason: 'user_cancelled',
      started_at: new Date(BASE_MS + 60 * 60 * 1000 + 15_000).toISOString(),
      ended_at: new Date(BASE_MS + 60 * 60 * 1000 + 15_100).toISOString(),
      steps: [],
    });
    await vi.advanceTimersByTimeAsync(10 * 60 * 1000);
    expect(h.submitPrompt).toHaveBeenCalledTimes(1);
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed)).toBeNull();
  });

  it('restores unsettled dispatch withdrawal after a renderer reload even when the lab flag is off', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const shared = new Map<string, string>();
    const first = await bootClient({
      enabled: true,
      managedAuth: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
      storage: shared,
    });
    first.submitPrompt.mockImplementationOnce(async (_sid, input) => ({
      promptId: input.promptId!,
      userMessageId: input.promptId!,
      status: 'queued',
    }));
    let rejectAbort!: (err: Error) => void;
    first.abortPrompt.mockImplementationOnce(
      () =>
        new Promise<{ aborted: boolean }>((_resolve, reject) => {
          rejectAbort = reject;
        }),
    );
    first.startLiveTurn('s1', 't-reload-off');
    first.failLiveTurn('s1', 't-reload-off');
    await flushAsync();

    const advance = vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    await vi.waitFor(() => expect(first.abortPrompt).toHaveBeenCalledTimes(1));
    expect(await first.configStore.setExperimentalFlag('quota_auto_resume', false)).toBe(true);
    await flushAsync();
    rejectAbort(new Error('abort transport lost'));
    await advance;
    await flushAsync();
    const promptId = first.submitPrompt.mock.calls[0]![1].promptId!;
    expect(JSON.parse(shared.get(STORAGE_KEYS.quotaAutoResumePending)!)).toMatchObject({
      sessionId: 's1',
      failedTurnId: 't-reload-off',
      promptId,
      dispatchedAt: expect.any(String),
    });

    const reloaded = await bootClient({
      enabled: false,
      managedAuth: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
      storage: shared,
    });
    await flushAsync();
    expect(reloaded.abortPrompt).toHaveBeenCalledWith('s1', promptId);
    expect(reloaded.submitPrompt).not.toHaveBeenCalled();
    expect(shared.has(STORAGE_KEYS.quotaAutoResumePending)).toBe(false);
    expect(shared.has(STORAGE_KEYS.quotaAutoResumeConsumed)).toBe(false);
  });

  it('persists dispatch intent before the submit request so a reload mid-request still withdraws on opt-out', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const shared = new Map<string, string>();
    const first = await bootClient({
      enabled: true,
      managedAuth: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
      storage: shared,
    });
    let capturedPromptId = '';
    let resolveSubmit!: (result: PromptSubmitResult) => void;
    first.submitPrompt.mockImplementationOnce(async (_sid, input) => {
      capturedPromptId = input.promptId!;
      expect(JSON.parse(shared.get(STORAGE_KEYS.quotaAutoResumePending)!)).toMatchObject({
        sessionId: 's1',
        failedTurnId: 't-mid-submit',
        promptId: capturedPromptId,
        dispatchedAt: expect.any(String),
      });
      return new Promise<PromptSubmitResult>((resolve) => {
        resolveSubmit = resolve;
      });
    });
    first.startLiveTurn('s1', 't-mid-submit');
    first.failLiveTurn('s1', 't-mid-submit');
    await flushAsync();

    const advance = vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    await vi.waitFor(() => expect(first.submitPrompt).toHaveBeenCalledTimes(1));

    const reloaded = await bootClient({
      enabled: false,
      managedAuth: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
      storage: shared,
    });
    await flushAsync();
    expect(reloaded.abortPrompt).toHaveBeenCalledWith('s1', capturedPromptId);
    expect(reloaded.submitPrompt).not.toHaveBeenCalled();
    expect(shared.has(STORAGE_KEYS.quotaAutoResumePending)).toBe(false);
    expect(shared.has(STORAGE_KEYS.quotaAutoResumeConsumed)).toBe(false);

    resolveSubmit({ promptId: capturedPromptId, userMessageId: capturedPromptId, status: 'running' });
    await advance;
    await flushAsync();
  });

  it('persists an ambiguous queued dispatch before retry so opt-out withdraws it while waiting', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const shared = new Map<string, string>();
    const first = await bootClient({
      enabled: true,
      managedAuth: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
      storage: shared,
    });
    first.submitPrompt.mockImplementationOnce(async (_sid, input) => ({
      promptId: input.promptId!,
      userMessageId: input.promptId!,
      status: 'queued',
    }));
    first.abortPrompt.mockRejectedValueOnce(new Error('abort transport lost'));
    first.startLiveTurn('s1', 't-ambiguous-retry');
    first.failLiveTurn('s1', 't-ambiguous-retry');
    await flushAsync();

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    await flushAsync();
    expect(first.submitPrompt).toHaveBeenCalledTimes(1);
    expect(first.abortPrompt).toHaveBeenCalledTimes(1);
    const promptId = first.submitPrompt.mock.calls[0]![1].promptId!;
    expect(JSON.parse(shared.get(STORAGE_KEYS.quotaAutoResumePending)!)).toMatchObject({
      sessionId: 's1',
      failedTurnId: 't-ambiguous-retry',
      promptId,
      dispatchedAt: expect.any(String),
    });

    expect(await first.configStore.setExperimentalFlag('quota_auto_resume', false)).toBe(true);
    await flushAsync();
    await vi.waitFor(() => expect(first.abortPrompt).toHaveBeenCalledTimes(2));
    expect(first.abortPrompt.mock.calls[1]).toEqual(['s1', promptId]);
    expect(shared.has(STORAGE_KEYS.quotaAutoResumePending)).toBe(false);
    expect(shared.has(STORAGE_KEYS.quotaAutoResumeConsumed)).toBe(false);
  });

  it('withdraws an ambiguous queued dispatch after a reload before the scheduled retry', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const shared = new Map<string, string>();
    const first = await bootClient({
      enabled: true,
      managedAuth: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
      storage: shared,
    });
    first.submitPrompt.mockImplementationOnce(async (_sid, input) => ({
      promptId: input.promptId!,
      userMessageId: input.promptId!,
      status: 'queued',
    }));
    first.abortPrompt.mockRejectedValueOnce(new Error('abort transport lost'));
    first.startLiveTurn('s1', 't-ambiguous-reload');
    first.failLiveTurn('s1', 't-ambiguous-reload');
    await flushAsync();

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    await flushAsync();
    const promptId = first.submitPrompt.mock.calls[0]![1].promptId!;
    expect(JSON.parse(shared.get(STORAGE_KEYS.quotaAutoResumePending)!)).toMatchObject({
      sessionId: 's1',
      failedTurnId: 't-ambiguous-reload',
      promptId,
      dispatchedAt: expect.any(String),
    });

    const reloaded = await bootClient({
      enabled: true,
      managedAuth: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
      storage: shared,
    });
    await flushAsync();
    expect(reloaded.abortPrompt).toHaveBeenCalledWith('s1', promptId);
    expect(reloaded.submitPrompt).not.toHaveBeenCalled();
    expect(shared.has(STORAGE_KEYS.quotaAutoResumePending)).toBe(false);
    expect(shared.has(STORAGE_KEYS.quotaAutoResumeConsumed)).toBe(false);
  });

  it('does not consume the reset window when a restored cleanup aborts a just-started turn after reload', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const shared = new Map<string, string>();
    const first = await bootClient({
      enabled: true,
      managedAuth: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
      storage: shared,
    });
    first.submitPrompt.mockImplementationOnce(async (_sid, input) => ({
      promptId: input.promptId!,
      userMessageId: input.promptId!,
      status: 'queued',
    }));
    first.abortPrompt.mockRejectedValueOnce(new Error('abort transport lost'));
    first.startLiveTurn('s1', 't-reload-race');
    first.failLiveTurn('s1', 't-reload-race');
    await flushAsync();

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    await flushAsync();
    const promptId = first.submitPrompt.mock.calls[0]![1].promptId!;
    expect(JSON.parse(shared.get(STORAGE_KEYS.quotaAutoResumePending)!)).toMatchObject({
      sessionId: 's1',
      failedTurnId: 't-reload-race',
      promptId,
      dispatchedAt: expect.any(String),
    });

    const reloaded = await bootClient({
      enabled: true,
      managedAuth: true,
      deferTurns: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
      storage: shared,
    });
    reloaded.abortPrompt.mockImplementationOnce(async (sid, pid) => {
      const runningHeader = {
        turn_id: 't-reload-cancelled',
        ordinal: 1,
        kind: 'agent' as const,
        status: 'running' as const,
        started_at: new Date(BASE_MS + 60 * 60 * 1000 + 15_000).toISOString(),
        steps: [],
      };
      reloaded.emitConversation(sid, { type: 'turn.started', turn: runningHeader });
      reloaded.emitConversation(sid, {
        type: 'item.started',
        turn_id: runningHeader.turn_id,
        item: openerItem(pid, { kimi_quota_auto_resume: { turnId: 't-reload-race', resetAt } }),
      });
      reloaded.emitConversation(sid, { type: 'turn.started', turn: runningHeader });
      reloaded.endLiveTurn(sid, {
        turn_id: 't-reload-cancelled',
        ordinal: 1,
        kind: 'agent',
        status: 'ended',
        outcome: 'interrupted',
        end_reason: 'aborted',
        started_at: new Date(BASE_MS + 60 * 60 * 1000 + 15_000).toISOString(),
        ended_at: new Date(BASE_MS + 60 * 60 * 1000 + 15_100).toISOString(),
        steps: [],
      });
      return { aborted: true };
    });
    await reloaded.client.selectSession('s1');
    reloaded.releaseTurnLookups();
    await flushAsync();
    expect(reloaded.abortPrompt).toHaveBeenCalledWith('s1', promptId);
    reloaded.releaseTurnLookups();
    await flushAsync();
    expect(shared.has(STORAGE_KEYS.quotaAutoResumePending)).toBe(false);
    expect(shared.has(STORAGE_KEYS.quotaAutoResumeConsumed)).toBe(false);
  });

  it('disables auto-resume when Web Locks are unavailable on an insecure origin', async () => {
    vi.stubGlobal('navigator', {});
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({
      enabled: true,
      managedAuth: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    h.startLiveTurn('s1', 't-no-locks');
    h.failLiveTurn('s1', 't-no-locks');
    await flushAsync();
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    await flushAsync();

    expect(h.getUsage).not.toHaveBeenCalled();
    expect(h.submitPrompt).not.toHaveBeenCalled();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).toBeNull();
  });

  it.each([
    { stage: 'recheckReady', failOnLookup: 2 },
    { stage: 'first remote snapshot', failOnLookup: 3 },
    { stage: 'second remote snapshot', failOnLookup: 4 },
  ])(
    'retries normally without marking dispatchedAt when $stage throws transiently before submit',
    async ({ failOnLookup }) => {
      const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
      const h = await bootClient({
        enabled: true,
        managedAuth: true,
        usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
      });
      h.startLiveTurn('s1', 't-precheck-transient');
      h.failLiveTurn('s1', 't-precheck-transient');
      await flushAsync();

      const baseGetAgentTurns = h.getAgentTurns.getMockImplementation()!;
      let lookups = 0;
      let failedOnce = false;
      h.getAgentTurns.mockImplementation(async (sid: string) => {
        lookups += 1;
        if (!failedOnce && lookups === failOnLookup) {
          failedOnce = true;
          throw new Error(`transient failure at ${failOnLookup}`);
        }
        return baseGetAgentTurns(sid);
      });
      h.abortPrompt.mockRejectedValue(
        new DaemonApiError({ code: 40402, msg: 'PROMPT_NOT_FOUND', requestId: 'req-missing' }),
      );

      await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
      await flushAsync();
      expect(failedOnce).toBe(true);
      expect(h.submitPrompt).not.toHaveBeenCalled();
      expect(h.abortPrompt).not.toHaveBeenCalled();
      const pendingRaw = globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending);
      expect(pendingRaw).not.toBeNull();
      expect(JSON.parse(pendingRaw!).dispatchedAt).toBeUndefined();

      await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_RETRY_DELAYS_MS[0]);
      await flushAsync();
      expect(h.abortPrompt).not.toHaveBeenCalled();
      expect(h.submitPrompt).toHaveBeenCalledTimes(1);
      expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed)).not.toBeNull();
      expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).toBeNull();
    },
  );

  it.each([
    {
      label: 'a running normal turn on reconnect',
      replayTurns: (failedAt: string): ConversationTurnHeader[] => [
        {
          turn_id: 't-fail',
          ordinal: 0,
          kind: 'agent',
          status: 'ended',
          outcome: 'failed',
          started_at: failedAt,
          ended_at: failedAt,
          steps: [],
          error: QUOTA_403,
        },
        {
          turn_id: 't-cli-running',
          ordinal: 1,
          kind: 'agent',
          status: 'running',
          started_at: new Date(BASE_MS + 5_000).toISOString(),
          steps: [],
        },
      ],
    },
    {
      label: 'an already-failed normal turn on reconnect',
      replayTurns: (failedAt: string): ConversationTurnHeader[] => [
        {
          turn_id: 't-fail',
          ordinal: 0,
          kind: 'agent',
          status: 'ended',
          outcome: 'failed',
          started_at: failedAt,
          ended_at: failedAt,
          steps: [],
          error: QUOTA_403,
        },
        {
          turn_id: 't-cli-failed',
          ordinal: 1,
          kind: 'agent',
          status: 'ended',
          outcome: 'failed',
          started_at: new Date(BASE_MS + 5_000).toISOString(),
          ended_at: new Date(BASE_MS + 6_000).toISOString(),
          steps: [],
          error: QUOTA_403,
        },
      ],
    },
    {
      label: 'a same-ordinal replacement turn after undo on reconnect',
      replayTurns: (): ConversationTurnHeader[] => [
        {
          turn_id: 't-cli-replaced',
          ordinal: 0,
          kind: 'agent',
          status: 'running',
          started_at: new Date(BASE_MS + 5_000).toISOString(),
          steps: [],
        },
      ],
    },
  ])(
    'cancels a pending reservation when replay observes $label so another session can claim the slot',
    async ({ replayTurns }) => {
      const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
      const h = await bootClient({
        enabled: true,
        managedAuth: true,
        usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
      });
      h.startLiveTurn('s1', 't-fail');
      h.failLiveTurn('s1', 't-fail');
      await flushAsync();
      expect(JSON.parse(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)!)).toMatchObject({
        sessionId: 's1',
        failedTurnId: 't-fail',
      });

      h.pushTurnsPage('s1', replayTurns(new Date(BASE_MS).toISOString()));
      await flushAsync();
      expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).toBeNull();

      await h.client.selectSession('s2');
      await flushAsync();
      h.startLiveTurn('s2', 't-s2');
      h.failLiveTurn('s2', 't-s2');
      await flushAsync();
      expect(JSON.parse(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)!)).toMatchObject({
        sessionId: 's2',
        failedTurnId: 't-s2',
      });

      await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
      await flushAsync();
      expect(h.submitPrompt).toHaveBeenCalledTimes(1);
      expect(h.submitPrompt.mock.calls[0]![0]).toBe('s2');
    },
  );

  it('keeps a pending reservation when reconnect still ends on the same failed turn, and cancels once superseded after eviction', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({
      enabled: true,
      managedAuth: true,
      sessionCount: 6,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    h.startLiveTurn('s1', 't-fail');
    h.failLiveTurn('s1', 't-fail');
    await flushAsync();

    h.pushTurnsPage('s1', [
      {
        turn_id: 't-fail',
        ordinal: 0,
        kind: 'agent',
        status: 'ended',
        outcome: 'failed',
        started_at: new Date(BASE_MS).toISOString(),
        ended_at: new Date(BASE_MS).toISOString(),
        steps: [],
        error: QUOTA_403,
      },
    ]);
    await flushAsync();
    expect(JSON.parse(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)!)).toMatchObject({
      sessionId: 's1',
      failedTurnId: 't-fail',
    });

    for (const sid of ['s2', 's3', 's4', 's5', 's6']) {
      await h.client.selectSession(sid);
      await flushAsync();
    }
    expect(h.connection.unsubscribeConversation).toHaveBeenCalledWith('s1', ['main']);

    vi.mocked(h.connection.subscribeConversation).mockImplementationOnce((sid: string) => {
      queueMicrotask(() => {
        h.emitConversation(sid, {
          type: 'turns',
          turns: [
            {
              turn_id: 't-fail',
              ordinal: 0,
              kind: 'agent',
              status: 'ended',
              outcome: 'failed',
              started_at: new Date(BASE_MS).toISOString(),
              ended_at: new Date(BASE_MS).toISOString(),
              steps: [],
              error: QUOTA_403,
              items: [],
            },
            {
              turn_id: 't-after-evict',
              ordinal: 1,
              kind: 'agent',
              status: 'running',
              started_at: new Date(BASE_MS + 10_000).toISOString(),
              steps: [],
              items: [],
            },
          ],
          has_more: false,
        });
      });
    });

    await h.client.selectSession('s1');
    await flushAsync();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).toBeNull();
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    expect(h.submitPrompt).not.toHaveBeenCalled();
  });

  it.each(['non-initial turns page replay', 'late turn_started event'] as const)(
    'preserves another tab shared reservation when observing its own failed turn via %s',
    async (delivery) => {
      const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
      const h = await bootClient({
        enabled: true,
        managedAuth: true,
        usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
      });
      const submitResume = vi.fn(async () => true);
      const tabA = createQuotaAutoResume({
        enabled: () => true,
        isManagedKimiSession: () => true,
        getUsage: async () => quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
        checkSessionReady: async () => true,
        submitResume,
        random: () => 0,
      });
      try {
        tabA.handleTurnFailed('s1', 't-shared-fail', QUOTA_403);
        await flushAsync();
        expect(JSON.parse(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)!)).toMatchObject({
          sessionId: 's1',
          failedTurnId: 't-shared-fail',
        });

        if (delivery === 'non-initial turns page replay') {
          h.pushTurnsPage('s1', [
            {
              turn_id: 't-shared-fail',
              ordinal: 0,
              kind: 'agent',
              status: 'ended',
              outcome: 'failed',
              started_at: new Date(BASE_MS).toISOString(),
              ended_at: new Date(BASE_MS).toISOString(),
              steps: [],
              error: QUOTA_403,
            },
          ]);
        } else {
          h.startLiveTurn('s1', 't-shared-fail');
        }
        await flushAsync();

        expect(JSON.parse(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)!)).toMatchObject({
          sessionId: 's1',
          failedTurnId: 't-shared-fail',
        });

        await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
        await flushAsync();
        expect(submitResume).toHaveBeenCalledTimes(1);
        expect(submitResume.mock.calls[0]?.[0]).toBe('s1');
        expect(submitResume.mock.calls[0]?.[1]).toMatchObject({ turnId: 't-shared-fail' });
      } finally {
        tabA.clearAll();
      }
    },
  );

  it.each(['aborted', 'user_cancelled', 'blocked'] as const)(
    'completes persisted dispatch cleanup without calling abort when history already has an ended %s turn',
    async (endReason) => {
      const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
      const promptId = stablePromptId('kimi-quota-auto-resume:s1:t-ended-persisted');
      const shared = new Map<string, string>();
      const h = await bootClient({
        enabled: false,
        managedAuth: true,
        usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
        storage: shared,
      });
      h.abortPrompt.mockRejectedValue(new DaemonApiError({ code: 40402, msg: 'prompt not found', requestId: 'r40402' }));
      const baseGetAgentTurns = h.getAgentTurns.getMockImplementation()!;
      h.getAgentTurns.mockImplementation(async (sid: string) => {
        if (sid !== 's1') return baseGetAgentTurns(sid);
        return {
          turns: [
            {
              turn_id: 't-ended-persisted',
              ordinal: 0,
              kind: 'agent',
              status: 'ended',
              outcome: 'failed',
              started_at: new Date(BASE_MS).toISOString(),
              ended_at: new Date(BASE_MS).toISOString(),
              steps: [],
              error: QUOTA_403,
              items: [],
            },
            {
              turn_id: 't-ended-auto',
              ordinal: 1,
              kind: 'agent',
              status: 'ended',
              outcome: endReason === 'blocked' ? 'failed' : 'interrupted',
              end_reason: endReason,
              started_at: new Date(BASE_MS + 60 * 60 * 1000 + 15_000).toISOString(),
              ended_at: new Date(BASE_MS + 60 * 60 * 1000 + 15_100).toISOString(),
              steps: [],
              items: [openerItem(promptId, { kimi_quota_auto_resume: { turnId: 't-ended-persisted', resetAt } })],
            },
          ],
          has_more: false,
        };
      });
      shared.set(
        STORAGE_KEYS.quotaAutoResumePending,
        JSON.stringify({
          sessionId: 's1',
          failedTurnId: 't-ended-persisted',
          failedAt: BASE_MS,
          resetAt,
          updatedAt: BASE_MS + 60 * 60 * 1000 + 15_000,
          promptId,
          dispatchedAt: new Date(BASE_MS + 60 * 60 * 1000 + 15_000).toISOString(),
        }),
      );

      expect(await h.configStore.setExperimentalFlag('quota_auto_resume', true)).toBe(true);
      await flushAsync();
      expect(h.abortPrompt).not.toHaveBeenCalled();
      expect(shared.has(STORAGE_KEYS.quotaAutoResumePending)).toBe(false);
      expect(shared.has(STORAGE_KEYS.quotaAutoResumeConsumed)).toBe(false);

      await h.client.selectSession('s2');
      h.startLiveTurn('s2', 't-s2-after-cleanup');
      h.failLiveTurn('s2', 't-s2-after-cleanup');
      await flushAsync();
      expect(JSON.parse(shared.get(STORAGE_KEYS.quotaAutoResumePending)!)).toMatchObject({
        sessionId: 's2',
        failedTurnId: 't-s2-after-cleanup',
      });
    },
  );

  it('rotates prompt id and retries after an uncertain submit ends in a blocked turn without calling abort', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({
      enabled: true,
      managedAuth: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    const firstPromptId = stablePromptId('kimi-quota-auto-resume:s1:t-uncertain-blocked');
    let blockedTurnPresent = false;
    h.abortPrompt.mockRejectedValue(new DaemonApiError({ code: 40402, msg: 'prompt not found', requestId: 'r40402' }));
    h.submitPrompt.mockImplementationOnce(async () => {
      blockedTurnPresent = true;
      throw new Error('network offline');
    });
    const baseGetAgentTurns = h.getAgentTurns.getMockImplementation()!;
    h.getAgentTurns.mockImplementation(async (sid: string) => {
      const base = await baseGetAgentTurns(sid);
      if (sid !== 's1' || !blockedTurnPresent) return base;
      return {
        turns: [
          ...base.turns,
          {
            turn_id: 't-blocked-auto',
            ordinal: base.turns.length,
            kind: 'agent',
            status: 'ended',
            outcome: 'failed',
            end_reason: 'blocked',
            started_at: new Date(BASE_MS + 60 * 60 * 1000 + 15_000).toISOString(),
            ended_at: new Date(BASE_MS + 60 * 60 * 1000 + 15_050).toISOString(),
            steps: [],
            items: [openerItem(firstPromptId, { kimi_quota_auto_resume: { turnId: 't-uncertain-blocked', resetAt } })],
          },
        ],
        has_more: false,
      };
    });

    h.startLiveTurn('s1', 't-uncertain-blocked');
    h.failLiveTurn('s1', 't-uncertain-blocked');
    await flushAsync();

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    await flushAsync();
    expect(h.submitPrompt).toHaveBeenCalledTimes(1);
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed)).toBeNull();

    await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_RETRY_DELAYS_MS[0]!);
    await flushAsync();
    expect(h.abortPrompt).not.toHaveBeenCalled();
    expect(h.submitPrompt).toHaveBeenCalledTimes(2);
    expect(h.submitPrompt.mock.calls[1]![1].promptId).not.toBe(firstPromptId);
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed)).not.toBeNull();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).toBeNull();
  });

  it('defers consumption settlement when a reconnected turns page arrives during running retry cleanup', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({
      enabled: true,
      managedAuth: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    const firstPromptId = stablePromptId('kimi-quota-auto-resume:s1:t-retry-cleanup-race');
    h.submitPrompt.mockImplementationOnce(async () => {
      throw new Error('network offline');
    });
    let releaseAbort!: () => void;
    const abortGate = new Promise<void>((resolve) => {
      releaseAbort = resolve;
    });
    let abortedTurnPresent = false;
    h.abortPrompt.mockImplementationOnce(async () => {
      h.emitConversation('s1', {
        type: 'turns',
        turns: [
          {
            turn_id: 't-retry-cleanup-race',
            ordinal: 0,
            kind: 'agent',
            status: 'ended',
            outcome: 'failed',
            started_at: new Date(BASE_MS).toISOString(),
            ended_at: new Date(BASE_MS).toISOString(),
            steps: [],
            error: QUOTA_403,
            items: [],
          },
          {
            turn_id: 't-auto-replayed-running',
            ordinal: 1,
            kind: 'agent',
            status: 'running',
            started_at: new Date(BASE_MS + 60 * 60 * 1000 + 15_000).toISOString(),
            steps: [],
            items: [openerItem(firstPromptId, { kimi_quota_auto_resume: { turnId: 't-retry-cleanup-race', resetAt } })],
          },
        ],
        has_more: false,
      });
      await abortGate;
      abortedTurnPresent = true;
      return { aborted: true };
    });
    const baseGetAgentTurns = h.getAgentTurns.getMockImplementation()!;
    h.getAgentTurns.mockImplementation(async (sid: string) => {
      const base = await baseGetAgentTurns(sid);
      if (sid !== 's1' || !abortedTurnPresent) return base;
      return {
        turns: [
          {
            turn_id: 't-retry-cleanup-race',
            ordinal: 0,
            kind: 'agent',
            status: 'ended',
            outcome: 'failed',
            started_at: new Date(BASE_MS).toISOString(),
            ended_at: new Date(BASE_MS).toISOString(),
            steps: [],
            error: QUOTA_403,
            items: [],
          },
          {
            turn_id: 't-auto-replayed-running',
            ordinal: 1,
            kind: 'agent',
            status: 'ended',
            outcome: 'interrupted',
            end_reason: 'aborted',
            started_at: new Date(BASE_MS + 60 * 60 * 1000 + 15_000).toISOString(),
            ended_at: new Date(BASE_MS + 60 * 60 * 1000 + 15_100).toISOString(),
            steps: [],
            items: [openerItem(firstPromptId, { kimi_quota_auto_resume: { turnId: 't-retry-cleanup-race', resetAt } })],
          },
        ],
        has_more: false,
      };
    });

    h.startLiveTurn('s1', 't-retry-cleanup-race');
    h.failLiveTurn('s1', 't-retry-cleanup-race');
    await flushAsync();

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    await flushAsync();
    expect(h.submitPrompt).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_RETRY_DELAYS_MS[0]!);
    await flushAsync();
    expect(h.abortPrompt).toHaveBeenCalledWith('s1', firstPromptId);
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed)).toBeNull();

    releaseAbort();
    await flushAsync();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed)).toBeNull();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).toBeNull();
    expect(h.submitPrompt).toHaveBeenCalledTimes(1);

    await h.client.selectSession('s2');
    h.startLiveTurn('s2', 't-s2-after-aborted-retry');
    h.failLiveTurn('s2', 't-s2-after-aborted-retry');
    await flushAsync();
    expect(JSON.parse(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)!)).toMatchObject({
      sessionId: 's2',
      failedTurnId: 't-s2-after-aborted-retry',
    });
  });

  it('defers consumption settlement when a reconnected turns page arrives during running prompt-id conflict cleanup', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({
      enabled: true,
      managedAuth: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
    });
    const conflictingPromptId = stablePromptId('kimi-quota-auto-resume:s1:t-conflict-cleanup-race');
    h.submitPrompt.mockImplementationOnce(async () => {
      throw new DaemonApiError({ code: 40927, msg: 'prompt_id already used', requestId: 'r40927' });
    });
    let releaseAbort!: () => void;
    const abortGate = new Promise<void>((resolve) => {
      releaseAbort = resolve;
    });
    let abortedTurnPresent = false;
    h.abortPrompt.mockImplementationOnce(async () => {
      h.emitConversation('s1', {
        type: 'turns',
        turns: [
          {
            turn_id: 't-conflict-cleanup-race',
            ordinal: 0,
            kind: 'agent',
            status: 'ended',
            outcome: 'failed',
            started_at: new Date(BASE_MS).toISOString(),
            ended_at: new Date(BASE_MS).toISOString(),
            steps: [],
            error: QUOTA_403,
            items: [],
          },
          {
            turn_id: 't-conflict-replayed-running',
            ordinal: 1,
            kind: 'agent',
            status: 'running',
            started_at: new Date(BASE_MS + 60 * 60 * 1000 + 15_000).toISOString(),
            steps: [],
            items: [
              openerItem(conflictingPromptId, { kimi_quota_auto_resume: { turnId: 't-conflict-cleanup-race', resetAt } }),
            ],
          },
        ],
        has_more: false,
      });
      await abortGate;
      abortedTurnPresent = true;
      return { aborted: true };
    });
    const baseGetAgentTurns = h.getAgentTurns.getMockImplementation()!;
    h.getAgentTurns.mockImplementation(async (sid: string) => {
      const base = await baseGetAgentTurns(sid);
      if (sid !== 's1' || !abortedTurnPresent) return base;
      return {
        turns: [
          {
            turn_id: 't-conflict-cleanup-race',
            ordinal: 0,
            kind: 'agent',
            status: 'ended',
            outcome: 'failed',
            started_at: new Date(BASE_MS).toISOString(),
            ended_at: new Date(BASE_MS).toISOString(),
            steps: [],
            error: QUOTA_403,
            items: [],
          },
          {
            turn_id: 't-conflict-replayed-running',
            ordinal: 1,
            kind: 'agent',
            status: 'ended',
            outcome: 'interrupted',
            end_reason: 'aborted',
            started_at: new Date(BASE_MS + 60 * 60 * 1000 + 15_000).toISOString(),
            ended_at: new Date(BASE_MS + 60 * 60 * 1000 + 15_100).toISOString(),
            steps: [],
            items: [
              openerItem(conflictingPromptId, { kimi_quota_auto_resume: { turnId: 't-conflict-cleanup-race', resetAt } }),
            ],
          },
        ],
        has_more: false,
      };
    });

    h.startLiveTurn('s1', 't-conflict-cleanup-race');
    h.failLiveTurn('s1', 't-conflict-cleanup-race');
    await flushAsync();

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    await flushAsync();
    expect(h.abortPrompt).toHaveBeenCalledWith('s1', conflictingPromptId);
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed)).toBeNull();

    releaseAbort();
    await flushAsync();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed)).toBeNull();
    const rotated = JSON.parse(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)!) as {
      promptId?: string;
      dispatchedAt?: string;
    };
    expect(rotated.promptId).not.toBe(conflictingPromptId);
    expect(rotated.dispatchedAt).toBeUndefined();

    h.emitConversation('s1', {
      type: 'turns',
      turns: [
        {
          turn_id: 't-conflict-cleanup-race',
          ordinal: 0,
          kind: 'agent',
          status: 'ended',
          outcome: 'failed',
          started_at: new Date(BASE_MS).toISOString(),
          ended_at: new Date(BASE_MS).toISOString(),
          steps: [],
          error: QUOTA_403,
          items: [],
        },
        {
          turn_id: 't-conflict-replayed-running',
          ordinal: 1,
          kind: 'agent',
          status: 'ended',
          outcome: 'interrupted',
          end_reason: 'aborted',
          started_at: new Date(BASE_MS + 60 * 60 * 1000 + 15_000).toISOString(),
          ended_at: new Date(BASE_MS + 60 * 60 * 1000 + 15_100).toISOString(),
          steps: [],
          items: [
            openerItem(conflictingPromptId, { kimi_quota_auto_resume: { turnId: 't-conflict-cleanup-race', resetAt } }),
          ],
        },
      ],
      has_more: false,
    });
    await h.client.selectSession('s2');
    h.startLiveTurn('s2', 't-s2-conflict-other');
    h.failLiveTurn('s2', 't-s2-conflict-other');
    await flushAsync();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed)).toBeNull();
    expect(JSON.parse(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)!)).toMatchObject({
      sessionId: 's2',
      failedTurnId: 't-s2-conflict-other',
    });
  });
});

describe('createQuotaAutoResume cross-window shared pending record', () => {
  let lockTail: Promise<unknown>;

  function storedPending(): {
    sessionId: string;
    failedTurnId: string;
    resetAt: string | null;
    updatedAt: number;
    promptId?: string;
    recoveredAt?: string;
    dispatchedAt?: string;
  } | null {
    const raw = globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending);
    return raw === null ? null : JSON.parse(raw);
  }

  function windowRig(usage: () => ManagedQuotaResult) {
    const submitResume = vi.fn(
      async (_sessionId: string, _input: { turnId: string; resetAt: string | null; promptId: string }) => true,
    );
    const makeTab = (sessionId: string, turnId: string) => {
      let enabled = true;
      const getUsage = vi.fn(async () => usage());
      const controller = createQuotaAutoResume({
        enabled: () => enabled,
        isManagedKimiSession: () => true,
        getUsage,
        checkSessionReady: async () => true,
        submitResume,
        random: () => 0,
      });
      return {
        controller,
        getUsage,
        arm: () => controller.handleTurnFailed(sessionId, turnId, QUOTA_403),
        disable: () => {
          enabled = false;
          controller.clearAll();
        },
      };
    };
    return { makeTab, submitResume };
  }

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(BASE_MS);
    stubStorage();
    lockTail = Promise.resolve();
    vi.stubGlobal('navigator', {
      locks: {
        request: <T,>(_name: string, _opts: { mode: string }, fn: () => Promise<T>): Promise<T> => {
          const run = lockTail.then(fn, fn);
          lockTail = run.catch(() => undefined);
          return run;
        },
      },
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it('preserves a newer cross-tab dispatch when a stale schedule refresh resumes', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const promptA = stablePromptId('kimi-quota-auto-resume:s1:t1');
    const promptB = `${promptA}:rotated`;
    const dispatchedB = new Date(BASE_MS + 5_000).toISOString();
    let releaseUsage!: () => void;
    const usageGate = new Promise<void>((resolve) => {
      releaseUsage = resolve;
    });
    const onGiveUp = vi.fn();
    const controllerA = createQuotaAutoResume({
      enabled: () => true,
      isManagedKimiSession: () => true,
      getUsage: async () => {
        await usageGate;
        return quotaOk({ limit5h: { usedRatio: 1, resetAt } });
      },
      checkSessionReady: async () => true,
      submitResume: async () => true,
      onGiveUp,
      random: () => 0,
    });
    controllerA.handleTurnFailed('s1', 't1', QUOTA_403);
    await flushAsync();
    expect(storedPending()).toMatchObject({ sessionId: 's1', failedTurnId: 't1', promptId: promptA, resetAt: null });

    const baseGetItem = globalThis.localStorage.getItem.bind(globalThis.localStorage);
    const baseSetItem = globalThis.localStorage.setItem.bind(globalThis.localStorage);
    let pendingReads = 0;
    const getItemSpy = vi.spyOn(globalThis.localStorage, 'getItem').mockImplementation((key: string) => {
      if (key === STORAGE_KEYS.quotaAutoResumePending) {
        pendingReads += 1;
        if (pendingReads === 3) {
          baseSetItem(
            key,
            JSON.stringify({
              ...JSON.parse(baseGetItem(key)!),
              promptId: promptB,
              dispatchedAt: dispatchedB,
            }),
          );
        }
      }
      return baseGetItem(key);
    });
    releaseUsage();
    await flushAsync();
    getItemSpy.mockRestore();

    expect(pendingReads).toBeGreaterThanOrEqual(3);
    expect(storedPending()).toMatchObject({ promptId: promptB, dispatchedAt: dispatchedB });
    expect(controllerA.hasPending()).toBe(false);
    expect(onGiveUp).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('reserves the slot for the first failed session and fires only that session', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const { makeTab, submitResume } = windowRig(() => quotaOk({ limit5h: { usedRatio: 1, resetAt } }));
    const tabA = makeTab('s1', 't1');
    const tabB = makeTab('s2', 't2');

    tabA.arm();
    await flushAsync();
    tabB.arm();
    await flushAsync();

    expect(tabA.controller.hasPending()).toBe(true);
    expect(tabB.controller.hasPending()).toBe(false);
    expect(storedPending()).toMatchObject({ sessionId: 's1', failedTurnId: 't1', resetAt });
    expect(tabB.getUsage).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    await flushAsync();
    expect(submitResume).toHaveBeenCalledTimes(1);
    expect(submitResume.mock.calls[0]![0]).toBe('s1');
    expect(tabA.controller.hasPending()).toBe(false);
    expect(storedPending()).toBeNull();
  });

  it('clears the shared reservation on cancel or opt-out without promoting a standby queue', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const { makeTab, submitResume } = windowRig(() => quotaOk({ limit5h: { usedRatio: 1, resetAt } }));
    const tabA = makeTab('s1', 't1');
    const tabB = makeTab('s2', 't2');

    tabA.arm();
    await flushAsync();
    tabB.arm();
    await flushAsync();
    expect(tabA.controller.hasPending()).toBe(true);
    expect(tabB.controller.hasPending()).toBe(false);

    tabA.controller.cancelSession('s1');
    await flushAsync();
    expect(tabA.controller.hasPending()).toBe(false);
    expect(tabB.controller.hasPending()).toBe(false);
    expect(storedPending()).toBeNull();

    tabA.arm();
    await flushAsync();
    expect(storedPending()?.sessionId).toBe('s1');
    tabB.disable();
    await flushAsync();
    expect(storedPending()).toBeNull();

    const tabC = makeTab('s3', 't3');
    tabC.arm();
    await flushAsync();
    expect(tabC.controller.hasPending()).toBe(true);
    expect(storedPending()).toMatchObject({ sessionId: 's3', failedTurnId: 't3', resetAt });

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    await flushAsync();
    expect(submitResume).toHaveBeenCalledTimes(1);
    expect(submitResume.mock.calls[0]![0]).toBe('s3');
  });

  it('ignores and removes expired stored reservations on startup', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    safeSetJson(STORAGE_KEYS.quotaAutoResumePending, {
      sessionId: 's-old',
      failedTurnId: 't-old',
      resetAt: new Date(BASE_MS - 60 * 60 * 1000).toISOString(),
      updatedAt: BASE_MS - 60 * 60 * 1000,
    });
    const { makeTab, submitResume } = windowRig(() => quotaOk({ limit5h: { usedRatio: 1, resetAt } }));
    const tabA = makeTab('s1', 't1');
    expect(storedPending()).toBeNull();

    safeSetJson(STORAGE_KEYS.quotaAutoResumePending, {
      sessionId: 's-far',
      failedTurnId: 't-far',
      resetAt: new Date(BASE_MS + QUOTA_AUTO_RESUME_MAX_WAIT_MS + 60_000).toISOString(),
      updatedAt: BASE_MS,
    });
    makeTab('s2', 't2');
    expect(storedPending()).toBeNull();

    tabA.arm();
    await flushAsync();
    expect(storedPending()).toMatchObject({ sessionId: 's1', failedTurnId: 't1', resetAt });
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    await flushAsync();
    expect(submitResume).toHaveBeenCalledTimes(1);
    expect(submitResume.mock.calls[0]![0]).toBe('s1');
  });

  it('restores an unconsumed stored reservation on startup but leaves consumed markers untouched', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    safeSetJson(STORAGE_KEYS.quotaAutoResumePending, {
      sessionId: 's1',
      failedTurnId: 't1',
      resetAt,
      updatedAt: BASE_MS,
    });
    const { makeTab, submitResume } = windowRig(() => quotaOk({ limit5h: { usedRatio: 0.1, resetAt } }));
    const tab = makeTab('s1', 't1');
    tab.controller.restore();
    expect(tab.controller.hasPending()).toBe(true);
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    await flushAsync();
    expect(submitResume).toHaveBeenCalledTimes(1);
    expect(submitResume.mock.calls[0]![0]).toBe('s1');
    expect(storedPending()).toBeNull();

    safeSetJson(STORAGE_KEYS.quotaAutoResumePending, {
      sessionId: 's2',
      failedTurnId: 't2',
      resetAt,
      updatedAt: BASE_MS,
      consumedAt: new Date(BASE_MS).toISOString(),
    });
    const consumedTab = makeTab('s2', 't2');
    consumedTab.controller.restore();
    expect(consumedTab.controller.hasPending()).toBe(false);
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    await flushAsync();
    expect(submitResume).toHaveBeenCalledTimes(1);
    expect(storedPending()).toMatchObject({ sessionId: 's2', consumedAt: new Date(BASE_MS).toISOString() });
  });

  it('confirms an already-launched prompt on restore before releasing the shared window', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    safeSetJson(STORAGE_KEYS.quotaAutoResumePending, {
      sessionId: 's1',
      failedTurnId: 't1',
      resetAt,
      updatedAt: BASE_MS,
      failedAt: BASE_MS,
    });
    const submitResume = vi.fn(async () => true);
    const confirmSessionResumed = vi.fn(async () => true);
    const restored = createQuotaAutoResume({
      enabled: () => true,
      isManagedKimiSession: () => true,
      getUsage: async () => quotaOk({ limit5h: { usedRatio: 0.1, resetAt } }),
      checkSessionReady: async () => false,
      confirmSessionResumed,
      submitResume,
      random: () => 0,
    });
    restored.restore();
    await flushAsync();
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    await flushAsync();

    expect(confirmSessionResumed).toHaveBeenCalledWith('s1', 't1', stablePromptId('kimi-quota-auto-resume:s1:t1'));
    expect(submitResume).not.toHaveBeenCalled();
    expect(storedPending()).toBeNull();

    const { makeTab, submitResume: otherSubmit } = windowRig(() => quotaOk({ limit5h: { usedRatio: 1, resetAt } }));
    const other = makeTab('s2', 't2');
    other.arm();
    await flushAsync();
    await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    await flushAsync();
    expect(other.controller.hasPending()).toBe(false);
    expect(otherSubmit).not.toHaveBeenCalled();
  });

  it('preserves the original failure time across fallback lease refreshes and reloads', async () => {
    stubStorage();
    vi.setSystemTime(BASE_MS);
    const first = controllerRig({ usages: [quotaOk({})] });
    first.controller.handleTurnFailed('s1', 't1', QUOTA_403);
    await flushAsync();
    expect(storedPending()).toMatchObject({ sessionId: 's1', failedTurnId: 't1', resetAt: null, failedAt: BASE_MS });

    const nearCutoff = BASE_MS + QUOTA_AUTO_RESUME_MAX_WAIT_MS - 60_000;
    safeSetJson(STORAGE_KEYS.quotaAutoResumePending, {
      sessionId: 's1',
      failedTurnId: 't1',
      resetAt: null,
      updatedAt: nearCutoff,
      failedAt: BASE_MS,
    });
    vi.setSystemTime(nearCutoff);
    const reloaded = controllerRig({
      usages: [quotaOk({}), quotaOk({ limit5h: { usedRatio: 0.2 } })],
    });
    reloaded.controller.restore();
    await flushAsync();
    expect(reloaded.controller.hasPending()).toBe(true);

    await vi.advanceTimersByTimeAsync(61_000 + QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    await flushAsync();
    expect(reloaded.controller.hasPending()).toBe(false);
    expect(reloaded.submitResume).not.toHaveBeenCalled();
    expect(storedPending()).toBeNull();
  });

  it('keeps a near-24h resetAt reservation until the jittered fire past the cutoff', async () => {
    const resetAt = new Date(BASE_MS + QUOTA_AUTO_RESUME_MAX_WAIT_MS - 2_000).toISOString();
    const { makeTab, submitResume } = windowRig(() => quotaOk({ limit7d: { usedRatio: 1, resetAt } }));
    const tabA = makeTab('s1', 't1');
    tabA.arm();
    await flushAsync();
    expect(storedPending()).toMatchObject({ sessionId: 's1', failedTurnId: 't1', resetAt });

    await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_MAX_WAIT_MS + 1_000);
    makeTab('s2', 't2');
    expect(storedPending()).toMatchObject({ sessionId: 's1', failedTurnId: 't1', resetAt });

    await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    await flushAsync();
    expect(submitResume).toHaveBeenCalledTimes(1);
    expect(submitResume.mock.calls[0]![0]).toBe('s1');
    expect(storedPending()).toBeNull();
  });

  it('does not submit if the stored reservation was replaced before firing', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const { makeTab, submitResume } = windowRig(() => quotaOk({ limit5h: { usedRatio: 1, resetAt } }));
    const tabA = makeTab('s1', 't1');
    tabA.arm();
    await flushAsync();
    expect(tabA.controller.hasPending()).toBe(true);

    safeSetJson(STORAGE_KEYS.quotaAutoResumePending, {
      sessionId: 's2',
      failedTurnId: 't2',
      resetAt,
      updatedAt: BASE_MS,
    });
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    await flushAsync();
    expect(submitResume).not.toHaveBeenCalled();
    expect(tabA.controller.hasPending()).toBe(false);
  });

  it('fires only once when two windows hold the same failed session', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const { makeTab, submitResume } = windowRig(() => quotaOk({ limit5h: { usedRatio: 1, resetAt } }));
    const tabA1 = makeTab('s1', 't1');
    const tabA2 = makeTab('s1', 't1');

    tabA1.arm();
    await flushAsync();
    tabA2.arm();
    await flushAsync();
    expect(tabA1.controller.hasPending()).toBe(true);
    expect(tabA2.controller.hasPending()).toBe(true);

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    await flushAsync();
    expect(submitResume).toHaveBeenCalledTimes(1);
    expect(tabA1.controller.hasPending()).toBe(false);
    expect(tabA2.controller.hasPending()).toBe(false);
    expect(storedPending()).toBeNull();
  });

  it('honours a shared reservation cancellation from another tab for the same failed turn', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const { makeTab, submitResume } = windowRig(() => quotaOk({ limit5h: { usedRatio: 1, resetAt } }));
    const tabA1 = makeTab('s1', 't1');
    const tabA2 = makeTab('s1', 't1');

    tabA1.arm();
    await flushAsync();
    tabA2.arm();
    await flushAsync();
    expect(tabA1.controller.hasPending()).toBe(true);
    expect(tabA2.controller.hasPending()).toBe(true);

    tabA1.controller.cancelSession('s1');
    expect(storedPending()).toBeNull();

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    await flushAsync();
    expect(submitResume).not.toHaveBeenCalled();
    expect(tabA2.controller.hasPending()).toBe(false);
  });

  it('rechecks the shared reservation after the readiness lookup before submitting', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const { makeTab, submitResume } = windowRig(() => quotaOk({ limit5h: { usedRatio: 1, resetAt } }));
    let releaseReady!: () => void;
    const tabA1 = makeTab('s1', 't1');
    const tabA2 = createQuotaAutoResume({
      enabled: () => true,
      isManagedKimiSession: () => true,
      getUsage: async () => quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
      checkSessionReady: () =>
        new Promise<boolean>((resolve) => {
          releaseReady = () => resolve(true);
        }),
      submitResume,
      random: () => 0,
    });
    tabA2.handleTurnFailed('s1', 't1', QUOTA_403);
    await flushAsync();
    tabA1.arm();
    await flushAsync();

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    tabA1.controller.cancelSession('s1');
    releaseReady();
    await flushAsync();
    expect(submitResume).not.toHaveBeenCalled();
    expect(tabA2.hasPending()).toBe(false);
  });

  it('exposes a post-await recheck that rejects a reservation revoked during submission', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    stubStorage();
    const rig = controllerRig({
      usages: [quotaOk({ limit5h: { usedRatio: 1, resetAt } })],
      submit: async (_sid, _input, options) => {
        globalThis.localStorage.removeItem(STORAGE_KEYS.quotaAutoResumePending);
        return (await options?.recheckReady?.()) ?? false;
      },
    });
    rig.controller.handleTurnFailed('s1', 't1', QUOTA_403);
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    await flushAsync();
    expect(rig.checkSessionReady).toHaveBeenCalledTimes(1);
    expect(rig.submitResume).toHaveBeenCalledTimes(1);
    expect(rig.controller.hasPending()).toBe(false);
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed)).toBeNull();
  });

  it('shares the null-reset cooldown across windows so only one session fires without a resetAt', async () => {
    const { makeTab, submitResume } = windowRig(() => quotaOk({ limit5h: { usedRatio: 0.2 } }));
    const tabA1 = makeTab('s1', 't1');
    const tabA2 = makeTab('s1', 't1');

    tabA1.arm();
    await flushAsync();
    tabA2.arm();
    await flushAsync();

    await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    await flushAsync();
    expect(submitResume).toHaveBeenCalledTimes(1);
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeNullResetAt)).not.toBeNull();

    const tabB = makeTab('s2', 't2');
    tabB.arm();
    await flushAsync();
    await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    await flushAsync();
    expect(tabB.controller.hasPending()).toBe(false);
    expect(submitResume).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_NULL_RESET_COOLDOWN_MS);
    tabB.arm();
    await flushAsync();
    await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    await flushAsync();
    expect(submitResume).toHaveBeenCalledTimes(2);
    expect(submitResume.mock.calls[1]![0]).toBe('s2');
  });

  it('does not arm or fire when shared reservation persistence fails', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: () => {
        throw new DOMException('denied', 'QuotaExceededError');
      },
      removeItem: () => {},
    });
    const { makeTab, submitResume } = windowRig(() => quotaOk({ limit5h: { usedRatio: 1, resetAt } }));
    const tabA = makeTab('s1', 't1');
    const tabB = makeTab('s2', 't2');

    expect(tabA.arm()).toBe(true);
    expect(tabB.arm()).toBe(true);
    await flushAsync();
    expect(tabA.controller.hasPending()).toBe(false);
    expect(tabB.controller.hasPending()).toBe(false);
    expect(tabA.getUsage).not.toHaveBeenCalled();
    expect(tabB.getUsage).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    await flushAsync();
    expect(submitResume).not.toHaveBeenCalled();
  });

  it('retains the shared reservation when consumed-window persistence fails after firing', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const { makeTab, submitResume } = windowRig(() => quotaOk({ limit5h: { usedRatio: 1, resetAt } }));
    const tabA = makeTab('s1', 't1');
    tabA.arm();
    await flushAsync();

    const baseSetItem = globalThis.localStorage.setItem.bind(globalThis.localStorage);
    vi.spyOn(globalThis.localStorage, 'setItem').mockImplementation((key: string, value: string) => {
      if (key === STORAGE_KEYS.quotaAutoResumeConsumed) throw new DOMException('full', 'QuotaExceededError');
      baseSetItem(key, value);
    });

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    await flushAsync();
    expect(submitResume).toHaveBeenCalledTimes(1);
    expect(storedPending()).toMatchObject({ sessionId: 's1', failedTurnId: 't1' });

    const tabB = makeTab('s2', 't2');
    tabB.arm();
    await flushAsync();
    await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    await flushAsync();
    expect(tabB.controller.hasPending()).toBe(false);
    expect(submitResume).toHaveBeenCalledTimes(1);
  });

  it('keeps an unverified consumed reservation across cancellation until the marker persists', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const { makeTab, submitResume } = windowRig(() => quotaOk({ limit5h: { usedRatio: 1, resetAt } }));
    const tabA = makeTab('s1', 't1');
    tabA.arm();
    await flushAsync();

    const baseSetItem = globalThis.localStorage.setItem.bind(globalThis.localStorage);
    let blockWrites = true;
    vi.spyOn(globalThis.localStorage, 'setItem').mockImplementation((key: string, value: string) => {
      if (blockWrites && (key === STORAGE_KEYS.quotaAutoResumeConsumed || key === STORAGE_KEYS.quotaAutoResumePending)) {
        throw new DOMException('full', 'QuotaExceededError');
      }
      baseSetItem(key, value);
    });

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    await flushAsync();
    expect(submitResume).toHaveBeenCalledTimes(1);
    expect(storedPending()).toMatchObject({ sessionId: 's1', failedTurnId: 't1' });

    tabA.controller.cancelSession('s1');
    expect(storedPending()).toMatchObject({ sessionId: 's1', failedTurnId: 't1' });

    const tabB = makeTab('s2', 't2');
    tabB.arm();
    await flushAsync();
    await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    await flushAsync();
    expect(tabB.controller.hasPending()).toBe(false);
    expect(submitResume).toHaveBeenCalledTimes(1);

    blockWrites = false;
    await vi.advanceTimersByTimeAsync(60 * 1000);
    await flushAsync();
    expect(storedPending()).toBeNull();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed)).not.toBeNull();
  });

  it('verifies the fallback consumedAt marker by reading the stored reservation back', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const { makeTab, submitResume } = windowRig(() => quotaOk({ limit5h: { usedRatio: 1, resetAt } }));
    const tabA = makeTab('s1', 't1');
    tabA.arm();
    await flushAsync();

    const baseSetItem = globalThis.localStorage.setItem.bind(globalThis.localStorage);
    vi.spyOn(globalThis.localStorage, 'setItem').mockImplementation((key: string, value: string) => {
      if (key === STORAGE_KEYS.quotaAutoResumeConsumed) throw new DOMException('full', 'QuotaExceededError');
      baseSetItem(key, value);
    });

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    await flushAsync();
    expect(submitResume).toHaveBeenCalledTimes(1);
    expect(storedPending()).toMatchObject({ sessionId: 's1', failedTurnId: 't1' });

    tabA.controller.cancelSession('s1');
    const tabB = makeTab('s2', 't2');
    tabB.arm();
    await flushAsync();
    await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    await flushAsync();
    expect(tabB.controller.hasPending()).toBe(false);
    expect(submitResume).toHaveBeenCalledTimes(1);
  });

  it('preserves a known shared resetAt when another tab falls back to polling and later closes', async () => {
    const resetAt = new Date(BASE_MS + 3 * 60 * 60 * 1000).toISOString();
    const { makeTab, submitResume } = windowRig(() => quotaOk({ limit5h: { usedRatio: 1, resetAt } }));
    const tabA = makeTab('s1', 't1');
    const tabB = createQuotaAutoResume({
      enabled: () => true,
      isManagedKimiSession: () => true,
      getUsage: async () => ({ kind: 'error' as const, message: 'usage offline' }),
      checkSessionReady: async () => true,
      submitResume,
      random: () => 0,
    });

    tabA.arm();
    await flushAsync();
    expect(storedPending()).toMatchObject({ sessionId: 's1', failedTurnId: 't1', resetAt });

    tabB.handleTurnFailed('s1', 't1', QUOTA_403);
    await flushAsync();
    expect(storedPending()).toMatchObject({ sessionId: 's1', failedTurnId: 't1', resetAt });

    await vi.advanceTimersByTimeAsync(3 * 60 * 60 * 1000 + QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    await flushAsync();
    expect(submitResume).toHaveBeenCalledTimes(1);
    expect(submitResume.mock.calls[0]![0]).toBe('s1');
    expect(submitResume.mock.calls[0]![1].resetAt).toBe(resetAt);
    expect(storedPending()).toBeNull();
  });

  it('rechecks reservation revocation after the post-profile readiness await', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    let releaseRecheck!: (value: boolean) => void;
    let readyCalls = 0;
    const rig = controllerRig({
      usages: [quotaOk({ limit5h: { usedRatio: 1, resetAt } })],
      ready: () => {
        readyCalls += 1;
        if (readyCalls === 1) return Promise.resolve(true);
        return new Promise<boolean>((resolve) => {
          releaseRecheck = resolve;
        });
      },
      submit: async (_sid, _input, options) => {
        if (options?.isCancelled?.() === true) return false;
        if (!(await options?.recheckReady?.())) return false;
        return options?.isCancelled?.() !== true;
      },
    });
    rig.controller.handleTurnFailed('s1', 't1', QUOTA_403);
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    await flushAsync();
    expect(readyCalls).toBe(2);

    globalThis.localStorage.removeItem(STORAGE_KEYS.quotaAutoResumePending);
    releaseRecheck(true);
    await flushAsync();
    expect(rig.controller.hasPending()).toBe(false);
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed)).toBeNull();
  });

  it('revokes another tab shared reservation when an unarmed tab cancels the session', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const { makeTab, submitResume } = windowRig(() => quotaOk({ limit5h: { usedRatio: 1, resetAt } }));
    const tabB = makeTab('s1', 't1');
    tabB.arm();
    await flushAsync();
    expect(tabB.controller.hasPending()).toBe(true);
    expect(storedPending()).toMatchObject({ sessionId: 's1', failedTurnId: 't1' });

    const tabA = makeTab('s2', 't2');
    expect(tabA.controller.hasPending()).toBe(false);
    tabA.controller.cancelSession('s1');
    expect(storedPending()).toBeNull();

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    await flushAsync();
    expect(submitResume).not.toHaveBeenCalled();
    expect(tabB.controller.hasPending()).toBe(false);
  });

  it('rejects admission before claiming the shared slot when identity capture returns undefined', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    let identity: string | undefined = undefined;
    const getUsage = vi.fn(async () => quotaOk({ limit5h: { usedRatio: 1, resetAt } }));
    const submitResume = vi.fn(async () => true);
    const onAdmissionSettled = vi.fn();
    const onGiveUp = vi.fn();
    const controller = createQuotaAutoResume({
      enabled: () => true,
      isManagedKimiSession: () => true,
      captureIdentity: async () => identity,
      getUsage,
      checkSessionReady: async () => true,
      submitResume,
      onAdmissionSettled,
      onGiveUp,
      random: () => 0,
    });

    expect(controller.handleTurnFailed('s1', 't1', QUOTA_403)).toBe(true);
    await flushAsync();
    expect(onAdmissionSettled).toHaveBeenCalledWith('s1', 't1', false);
    expect(onGiveUp).toHaveBeenCalledTimes(1);
    expect(controller.hasPending()).toBe(false);
    expect(storedPending()).toBeNull();
    expect(getUsage).not.toHaveBeenCalled();

    identity = JSON.stringify(['user-a', 'personal', 'k2']);
    expect(controller.handleTurnFailed('s2', 't2', QUOTA_403)).toBe(true);
    await flushAsync();
    expect(onAdmissionSettled).toHaveBeenCalledWith('s2', 't2', true);
    expect(controller.hasPending()).toBe(true);
    expect(storedPending()).toMatchObject({ sessionId: 's2', failedTurnId: 't2', identity });

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    await flushAsync();
    expect(submitResume).toHaveBeenCalledTimes(1);
    expect(submitResume.mock.calls[0]![0]).toBe('s2');
  });

  it('records consumption when cancellation or opt-out happens before an accepted submit response arrives', async () => {
    for (const mode of ['disable', 'cancel'] as const) {
      stubStorage();
      vi.setSystemTime(BASE_MS);
      const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
      const rig = controllerRig({
        usages: [
          quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
          quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
        ],
        submit: async () => {
          if (mode === 'disable') {
            rig.setEnabled(false);
            rig.controller.clearAll();
          } else {
            rig.controller.cancelSession('s1');
          }
          return true;
        },
      });
      rig.controller.handleTurnFailed('s1', 't1', QUOTA_403);
      await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + QUOTA_AUTO_RESUME_MIN_JITTER_MS);
      await flushAsync();
      expect(rig.submitResume).toHaveBeenCalledTimes(1);
      expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed)).not.toBeNull();

      rig.setEnabled(true);
      rig.controller.handleTurnFailed('s2', 't2', QUOTA_403);
      await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_MIN_JITTER_MS);
      await flushAsync();
      expect(rig.submitResume).toHaveBeenCalledTimes(1);
    }
  });

  it('records consumption for a confirmed ambiguous launch even when cancelled while the submit was in flight', async () => {
    for (const mode of ['disable', 'cancel'] as const) {
      stubStorage();
      vi.setSystemTime(BASE_MS);
      const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
      const rig = controllerRig({
        usages: [
          quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
          quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
        ],
        confirmResumed: async () => true,
        submit: async (_sid, _input, options) => {
          options?.onBeforeSubmit?.();
          if (mode === 'disable') {
            rig.setEnabled(false);
            rig.controller.clearAll();
          } else {
            rig.controller.cancelSession('s1');
          }
          throw new Error('network response lost');
        },
      });
      rig.controller.handleTurnFailed('s1', 't1', QUOTA_403);
      await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + QUOTA_AUTO_RESUME_MIN_JITTER_MS);
      await flushAsync();
      expect(rig.submitResume).toHaveBeenCalledTimes(1);
      expect(rig.confirmSessionResumed).toHaveBeenCalledTimes(1);
      expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed)).not.toBeNull();
      expect(rig.onGiveUp).not.toHaveBeenCalled();

      rig.setEnabled(true);
      rig.controller.handleTurnFailed('s2', 't2', QUOTA_403);
      await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_MIN_JITTER_MS);
      await flushAsync();
      expect(rig.submitResume).toHaveBeenCalledTimes(1);
    }
  });

  it('reclaims an expired null-reset reservation after renderer suspension while the slot stays free', async () => {
    stubStorage();
    vi.setSystemTime(BASE_MS);
    const wakeMs = BASE_MS + 45 * 60 * 1000;
    const resetAt = new Date(wakeMs + 10 * 60 * 1000).toISOString();
    const rig = controllerRig({
      usages: [
        quotaOk({}),
        { kind: 'error', message: 'network offline on wake' },
        quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
      ],
    });
    rig.controller.handleTurnFailed('s1', 't1', QUOTA_403);
    await flushAsync();
    expect(storedPending()).toMatchObject({ sessionId: 's1', failedTurnId: 't1', resetAt: null });

    vi.setSystemTime(wakeMs);
    await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_FALLBACK_DELAYS_MS[0]);
    await flushAsync();
    expect(rig.getUsage).toHaveBeenCalledTimes(2);
    expect(rig.controller.hasPending()).toBe(true);
    expect(storedPending()).toMatchObject({ sessionId: 's1', failedTurnId: 't1' });

    await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_FALLBACK_DELAYS_MS[1]);
    await flushAsync();
    expect(rig.getUsage).toHaveBeenCalledTimes(3);

    await vi.advanceTimersByTimeAsync(10 * 60 * 1000 + QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    await flushAsync();
    expect(rig.submitResume).toHaveBeenCalledTimes(1);
    expect(storedPending()).toBeNull();
  });

  it('yields an expired null-reset reservation after suspension when another session claimed the slot', async () => {
    stubStorage();
    vi.setSystemTime(BASE_MS);
    const resetAt = new Date(BASE_MS + 90 * 60 * 1000).toISOString();
    const rig = controllerRig({
      usages: [quotaOk({}), quotaOk({ limit5h: { usedRatio: 1, resetAt } })],
    });
    rig.controller.handleTurnFailed('s1', 't1', QUOTA_403);
    await flushAsync();
    expect(storedPending()).toMatchObject({ sessionId: 's1', failedTurnId: 't1', resetAt: null });

    vi.setSystemTime(BASE_MS + 45 * 60 * 1000);
    safeSetJson(STORAGE_KEYS.quotaAutoResumePending, {
      sessionId: 's2',
      failedTurnId: 't2',
      resetAt,
      updatedAt: BASE_MS + 45 * 60 * 1000,
    });
    await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_FALLBACK_DELAYS_MS[0]);
    await flushAsync();
    expect(rig.controller.hasPending()).toBe(false);
    expect(storedPending()).toMatchObject({ sessionId: 's2', failedTurnId: 't2' });

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
    expect(rig.submitResume).not.toHaveBeenCalled();
  });

  it('cleans up another tab dispatched reservation when a suspended tab with an expired pending task cancels', async () => {
    stubStorage();
    vi.setSystemTime(BASE_MS);
    const resetA = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const cleanupResume = vi.fn(async () => false);
    const suspendedTab = createQuotaAutoResume({
      enabled: () => true,
      isManagedKimiSession: () => true,
      getUsage: async () => quotaOk({ limit5h: { usedRatio: 1, resetAt: resetA } }),
      checkSessionReady: async () => true,
      submitResume: async () => true,
      cleanupResume,
      random: () => 0,
    });
    suspendedTab.handleTurnFailed('s1', 't1', QUOTA_403);
    await flushAsync();
    expect(suspendedTab.hasPending()).toBe(true);

    const wakeMs = BASE_MS + 95 * 60 * 1000;
    const resetB = new Date(wakeMs + 60 * 60 * 1000).toISOString();
    const dispatchedB = new Date(wakeMs + 60 * 60 * 1000 + 5_000).toISOString();
    const promptB = stablePromptId('kimi-quota-auto-resume:s2:t2');
    vi.setSystemTime(wakeMs + 60 * 60 * 1000 + 10_000);
    safeSetJson(STORAGE_KEYS.quotaAutoResumePending, {
      sessionId: 's2',
      failedTurnId: 't2',
      resetAt: resetB,
      failedAt: wakeMs,
      updatedAt: wakeMs + 60 * 60 * 1000 + 5_000,
      recoveredAt: dispatchedB,
      promptId: promptB,
      dispatchedAt: dispatchedB,
    });

    suspendedTab.cancelSession('s2');
    await flushAsync();

    expect(suspendedTab.hasPending()).toBe(true);
    expect(cleanupResume).toHaveBeenCalledWith(
      's2',
      { turnId: 't2', resetAt: resetB, promptId: promptB },
      { mayBeInFlight: true },
    );
    expect(storedPending()).toBeNull();
  });

  it('rejects a second tab claiming the same reservation with a different captured identity', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const identityA = JSON.stringify(['user-a', 'personal']);
    const identityB = JSON.stringify(['user-b', 'personal']);
    const submitA = vi.fn(async () => true);
    const submitB = vi.fn(async () => true);
    const makeTab = (identity: string, submitResume: () => Promise<boolean>) =>
      createQuotaAutoResume({
        enabled: () => true,
        isManagedKimiSession: () => true,
        captureIdentity: async () => identity,
        getUsage: async () => quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
        checkSessionReady: async () => true,
        submitResume,
        random: () => 0,
      });

    const tabA = makeTab(identityA, submitA);
    const tabB = makeTab(identityB, submitB);
    expect(tabA.handleTurnFailed('s1', 't1', QUOTA_403)).toBe(true);
    await flushAsync();
    expect(storedPending()).toMatchObject({ sessionId: 's1', failedTurnId: 't1', identity: identityA });

    expect(tabB.handleTurnFailed('s1', 't1', QUOTA_403)).toBe(true);
    await flushAsync();
    expect(tabB.hasPending()).toBe(false);
    expect(storedPending()).toMatchObject({ sessionId: 's1', failedTurnId: 't1', identity: identityA });

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    await flushAsync();
    expect(submitA).toHaveBeenCalledTimes(1);
    expect(submitB).not.toHaveBeenCalled();
  });

  it('persists a rotated retry prompt id and confirms that launch after a renderer reload', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    let rotatedPromptId: string | undefined;
    let attempts = 0;
    const first = createQuotaAutoResume({
      enabled: () => true,
      isManagedKimiSession: () => true,
      getUsage: async () => quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
      checkSessionReady: async () => true,
      confirmSessionResumed: async () => false,
      submitResume: async (_sessionId, input) => {
        attempts += 1;
        if (attempts === 1) throw new QuotaAutoResumeTerminalError('Quota auto-resume prompt blocked');
        rotatedPromptId = input.promptId;
        throw new Error('response lost after launch');
      },
      random: () => 0,
    });
    first.handleTurnFailed('s1', 't1', QUOTA_403);
    await flushAsync();
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    await flushAsync();
    await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_RETRY_DELAYS_MS[0]);
    await flushAsync();

    expect(rotatedPromptId).toBeDefined();
    expect(rotatedPromptId).not.toBe(stablePromptId('kimi-quota-auto-resume:s1:t1'));
    expect(storedPending()).toMatchObject({ sessionId: 's1', failedTurnId: 't1', promptId: rotatedPromptId });

    const confirmSessionResumed = vi.fn(async (_sid: string, _tid: string, pid: string) => pid === rotatedPromptId);
    const submitResume = vi.fn(async () => true);
    const restored = createQuotaAutoResume({
      enabled: () => true,
      isManagedKimiSession: () => true,
      getUsage: async () => quotaOk({ limit5h: { usedRatio: 0.1, resetAt } }),
      checkSessionReady: async () => false,
      confirmSessionResumed,
      submitResume,
      random: () => 0,
    });
    restored.restore();
    await flushAsync();
    await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    await flushAsync();

    expect(confirmSessionResumed).toHaveBeenCalledWith('s1', 't1', rotatedPromptId);
    expect(submitResume).not.toHaveBeenCalled();
    expect(storedPending()).toBeNull();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed)).not.toBeNull();
  });

  it('restores persisted unsettled dispatch cleanup independently of the flag and readiness gate', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const recoveredAt = new Date(BASE_MS + 60 * 60 * 1000 + 5_000).toISOString();
    const promptId = stablePromptId('kimi-quota-auto-resume:s1:t1');
    const storedRecord = {
      sessionId: 's1',
      failedTurnId: 't1',
      resetAt,
      failedAt: BASE_MS,
      updatedAt: BASE_MS + 60 * 60 * 1000 + 5_000,
      recoveredAt,
      promptId,
      dispatchedAt: recoveredAt,
    };
    vi.setSystemTime(BASE_MS + 60 * 60 * 1000 + 10_000);
    safeSetJson(STORAGE_KEYS.quotaAutoResumePending, storedRecord);

    for (const enabled of [false, true]) {
      const cleanupResume = vi.fn(async () => false);
      const submitResume = vi.fn(async () => true);
      const checkSessionReady = vi.fn(async () => false);
      const controller = createQuotaAutoResume({
        enabled: () => enabled,
        isManagedKimiSession: async () => true,
        getUsage: async () => quotaOk({ limit5h: { usedRatio: 0.1, resetAt } }),
        checkSessionReady,
        confirmSessionResumed: async () => false,
        submitResume,
        cleanupResume,
        random: () => 0,
      });
      controller.restore();
      await flushAsync();
      expect(cleanupResume).toHaveBeenCalledWith('s1', { turnId: 't1', resetAt, promptId }, { mayBeInFlight: true });
      expect(checkSessionReady).not.toHaveBeenCalled();
      expect(submitResume).not.toHaveBeenCalled();
      expect(controller.hasPending()).toBe(false);
      expect(storedPending()).toBeNull();
      expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed)).toBeNull();
      safeSetJson(STORAGE_KEYS.quotaAutoResumePending, storedRecord);
    }

    const submitLaunched = vi.fn(async () => true);
    const confirmLaunched = createQuotaAutoResume({
      enabled: () => false,
      isManagedKimiSession: async () => true,
      getUsage: async () => quotaOk({ limit5h: { usedRatio: 0.1, resetAt } }),
      checkSessionReady: async () => false,
      submitResume: submitLaunched,
      cleanupResume: async () => true,
      random: () => 0,
    });
    confirmLaunched.restore();
    await flushAsync();
    expect(submitLaunched).not.toHaveBeenCalled();
    expect(storedPending()).toBeNull();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed)).not.toBeNull();
  });

  it('reschedules an older timer when another window persists a later shared reset', async () => {
    const reset5h = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const reset7d = new Date(BASE_MS + 3 * 60 * 60 * 1000).toISOString();
    const { makeTab, submitResume } = windowRig(() => quotaOk({ limit5h: { usedRatio: 1, resetAt: reset5h } }));
    const tabA = makeTab('s1', 't1');
    tabA.arm();
    await flushAsync();
    expect(storedPending()).toMatchObject({ sessionId: 's1', failedTurnId: 't1', resetAt: reset5h });

    const tabB = createQuotaAutoResume({
      enabled: () => true,
      isManagedKimiSession: () => true,
      getUsage: async () =>
        quotaOk({ limit5h: { usedRatio: 1, resetAt: reset5h }, limit7d: { usedRatio: 1, resetAt: reset7d } }),
      checkSessionReady: async () => true,
      submitResume,
      random: () => 0,
    });
    tabB.handleTurnFailed('s1', 't1', QUOTA_403);
    await flushAsync();
    expect(storedPending()).toMatchObject({ sessionId: 's1', failedTurnId: 't1', resetAt: reset7d });

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    await flushAsync();
    expect(submitResume).not.toHaveBeenCalled();
    expect(tabA.controller.hasPending()).toBe(true);
    expect(storedPending()).toMatchObject({ sessionId: 's1', failedTurnId: 't1', resetAt: reset7d });

    await vi.advanceTimersByTimeAsync(2 * 60 * 60 * 1000);
    await flushAsync();
    expect(submitResume).toHaveBeenCalledTimes(1);
    expect(submitResume.mock.calls[0]![1].resetAt).toBe(reset7d);
    expect(storedPending()).toBeNull();
  });

  it('rechecks a newer shared reset written during the readiness await without overwriting it', async () => {
    const reset5h = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const reset7d = new Date(BASE_MS + 3 * 60 * 60 * 1000).toISOString();
    const submitResume = vi.fn(async () => true);
    let releaseReady!: () => void;
    let releaseUsage!: (usage: ManagedQuotaResult) => void;
    const tabA = createQuotaAutoResume({
      enabled: () => true,
      isManagedKimiSession: () => true,
      getUsage: async () => quotaOk({ limit5h: { usedRatio: 1, resetAt: reset5h } }),
      checkSessionReady: () =>
        new Promise<boolean>((resolve) => {
          releaseReady = () => resolve(true);
        }),
      submitResume,
      random: () => 0,
    });
    const tabB = createQuotaAutoResume({
      enabled: () => true,
      isManagedKimiSession: () => true,
      getUsage: () =>
        new Promise<ManagedQuotaResult>((resolve) => {
          releaseUsage = resolve;
        }),
      checkSessionReady: async () => true,
      submitResume,
      random: () => 0,
    });
    tabA.handleTurnFailed('s1', 't1', QUOTA_403);
    await flushAsync();
    tabB.handleTurnFailed('s1', 't1', QUOTA_403);
    await flushAsync();
    expect(storedPending()).toMatchObject({ sessionId: 's1', failedTurnId: 't1', resetAt: reset5h });

    const advance = vi.advanceTimersByTimeAsync(60 * 60 * 1000 + QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    await vi.waitFor(() => expect(releaseReady).toBeDefined());

    releaseUsage(
      quotaOk({ limit5h: { usedRatio: 1, resetAt: reset5h }, limit7d: { usedRatio: 1, resetAt: reset7d } }),
    );
    await flushAsync();
    expect(storedPending()).toMatchObject({ sessionId: 's1', failedTurnId: 't1', resetAt: reset7d });

    releaseReady();
    await advance;
    await flushAsync();
    expect(submitResume).not.toHaveBeenCalled();
    expect(storedPending()).toMatchObject({ sessionId: 's1', failedTurnId: 't1', resetAt: reset7d });

    await vi.advanceTimersByTimeAsync(2 * 60 * 60 * 1000);
    await flushAsync();
    expect(submitResume).toHaveBeenCalledTimes(1);
    expect(submitResume.mock.calls[0]![1].resetAt).toBe(reset7d);
    expect(storedPending()).toBeNull();
  });

  it('keeps queued cleanup retrying past the initial backoff schedule until withdrawal settles', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    let enabled = true;
    let cleanupCalls = 0;
    const cleanupResume = vi.fn(async () => {
      cleanupCalls += 1;
      if (cleanupCalls <= QUOTA_AUTO_RESUME_RETRY_DELAYS_MS.length + 1) {
        throw new Error('network still offline');
      }
      return false;
    });
    const controller = createQuotaAutoResume({
      enabled: () => enabled,
      isManagedKimiSession: () => true,
      getUsage: async () => quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
      checkSessionReady: async () => true,
      confirmSessionResumed: async () => false,
      submitResume: async (_sid, _input, options) => {
        options?.onBeforeSubmit?.();
        enabled = false;
        controller.clearAll();
        throw new Error('submit response lost after queueing');
      },
      cleanupResume,
      random: () => 0,
    });
    controller.handleTurnFailed('s1', 't1', QUOTA_403);
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    await flushAsync();

    for (const delay of QUOTA_AUTO_RESUME_RETRY_DELAYS_MS) {
      await vi.advanceTimersByTimeAsync(delay);
      await flushAsync();
    }
    expect(cleanupResume).toHaveBeenCalledTimes(QUOTA_AUTO_RESUME_RETRY_DELAYS_MS.length);
    expect(storedPending()).toMatchObject({ sessionId: 's1', failedTurnId: 't1', dispatchedAt: expect.any(String) });
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed)).toBeNull();

    const tailDelay = QUOTA_AUTO_RESUME_RETRY_DELAYS_MS[QUOTA_AUTO_RESUME_RETRY_DELAYS_MS.length - 1]!;
    await vi.advanceTimersByTimeAsync(tailDelay);
    await flushAsync();
    expect(cleanupResume).toHaveBeenCalledTimes(QUOTA_AUTO_RESUME_RETRY_DELAYS_MS.length + 1);
    expect(storedPending()).toMatchObject({ sessionId: 's1', failedTurnId: 't1', dispatchedAt: expect.any(String) });
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed)).toBeNull();

    await vi.advanceTimersByTimeAsync(tailDelay);
    await flushAsync();
    expect(cleanupResume).toHaveBeenCalledTimes(QUOTA_AUTO_RESUME_RETRY_DELAYS_MS.length + 2);
    expect(storedPending()).toBeNull();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed)).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not consume the quota window when unsettled dispatch cleanup expires offline', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const dispatchedAt = new Date(BASE_MS + 60 * 60 * 1000 + 5_000).toISOString();
    safeSetJson(STORAGE_KEYS.quotaAutoResumePending, {
      sessionId: 's1',
      failedTurnId: 't1',
      resetAt,
      failedAt: BASE_MS,
      updatedAt: BASE_MS + 60 * 60 * 1000 + 5_000,
      promptId: stablePromptId('kimi-quota-auto-resume:s1:t1'),
      dispatchedAt,
    });
    vi.setSystemTime(BASE_MS + 60 * 60 * 1000 + 10_000);
    const cleanupResume = vi.fn(async () => {
      throw new Error('offline');
    });
    const controller = createQuotaAutoResume({
      enabled: () => false,
      isManagedKimiSession: () => true,
      getUsage: async () => quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
      checkSessionReady: async () => true,
      submitResume: async () => true,
      cleanupResume,
      random: () => 0,
    });
    controller.restore();
    await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_GRACE_MS + 60_000);
    await flushAsync();
    expect(cleanupResume).toHaveBeenCalled();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed)).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('caps unsettled dispatch cleanup delay to make a final attempt before the grace deadline', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const dispatchedAtMs = BASE_MS + 60 * 60 * 1000 + 5_000;
    safeSetJson(STORAGE_KEYS.quotaAutoResumePending, {
      sessionId: 's1',
      failedTurnId: 't1',
      resetAt,
      failedAt: BASE_MS,
      updatedAt: dispatchedAtMs,
      promptId: stablePromptId('kimi-quota-auto-resume:s1:t1'),
      dispatchedAt: new Date(dispatchedAtMs).toISOString(),
    });
    vi.setSystemTime(dispatchedAtMs + 27 * 60 * 1000 + 30 * 1000);
    let calls = 0;
    const callOffsets: number[] = [];
    const cleanupResume = vi.fn(async () => {
      calls += 1;
      callOffsets.push(Date.now() - dispatchedAtMs);
      if (calls <= 3) throw new Error('offline');
      return false;
    });
    const controller = createQuotaAutoResume({
      enabled: () => false,
      isManagedKimiSession: () => true,
      getUsage: async () => quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
      checkSessionReady: async () => true,
      submitResume: async () => true,
      cleanupResume,
      random: () => 0,
    });
    controller.restore();
    await flushAsync();
    expect(calls).toBe(1);

    await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_RETRY_DELAYS_MS[0]);
    await flushAsync();
    expect(calls).toBe(2);

    await vi.advanceTimersByTimeAsync(2 * 60 * 1000 + 5_000);
    await flushAsync();
    expect(calls).toBe(4);
    expect(callOffsets[3]).toBeLessThan(QUOTA_AUTO_RESUME_GRACE_MS);
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumePending)).toBeNull();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed)).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('makes one final unsettled cleanup attempt near the deadline instead of millisecond retries', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const dispatchedAtMs = BASE_MS + 60 * 60 * 1000 + 5_000;
    safeSetJson(STORAGE_KEYS.quotaAutoResumePending, {
      sessionId: 's1',
      failedTurnId: 't1',
      resetAt,
      failedAt: BASE_MS,
      updatedAt: dispatchedAtMs,
      promptId: stablePromptId('kimi-quota-auto-resume:s1:t1'),
      dispatchedAt: new Date(dispatchedAtMs).toISOString(),
    });
    vi.setSystemTime(dispatchedAtMs + QUOTA_AUTO_RESUME_GRACE_MS - 900);
    const cleanupResume = vi.fn(async () => {
      throw new Error('offline');
    });
    const controller = createQuotaAutoResume({
      enabled: () => false,
      isManagedKimiSession: () => true,
      getUsage: async () => quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
      checkSessionReady: async () => true,
      submitResume: async () => true,
      cleanupResume,
      random: () => 0,
    });
    controller.restore();
    await flushAsync();
    expect(cleanupResume).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(60_000);
    await flushAsync();
    expect(cleanupResume).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed)).toBeNull();
  });

  it('verifies the persisted dispatch marker and drops a stale record when the marker cannot be stored', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const backing = new Map<string, string>();
    let dropNextDispatchMarker = true;
    let rejectDispatchMarker = false;
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => backing.get(key) ?? null,
      setItem: (key: string, value: string) => {
        if (key === STORAGE_KEYS.quotaAutoResumePending && value.includes('"dispatchedAt"')) {
          if (rejectDispatchMarker) throw new Error('storage full');
          if (dropNextDispatchMarker) {
            dropNextDispatchMarker = false;
            const stripped = JSON.parse(value) as Record<string, unknown>;
            delete stripped.dispatchedAt;
            backing.set(key, JSON.stringify(stripped));
            return;
          }
        }
        backing.set(key, value);
      },
      removeItem: (key: string) => void backing.delete(key),
    });

    const boot = (rejectMarker: boolean) => {
      let enabled = true;
      rejectDispatchMarker = rejectMarker;
      const cleanupResume = vi.fn(async () => false);
      const controller = createQuotaAutoResume({
        enabled: () => enabled,
        isManagedKimiSession: () => true,
        getUsage: async () => quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
        checkSessionReady: async () => true,
        confirmSessionResumed: async () => false,
        submitResume: async (_sid, _input, options) => {
          if (!rejectMarker) {
            options?.onBeforeSubmit?.();
          } else {
            rejectDispatchMarker = false;
            options?.onBeforeSubmit?.();
            const raw = backing.get(STORAGE_KEYS.quotaAutoResumePending);
            if (raw !== undefined) {
              const stripped = JSON.parse(raw) as Record<string, unknown>;
              delete stripped.dispatchedAt;
              backing.set(STORAGE_KEYS.quotaAutoResumePending, JSON.stringify(stripped));
            }
            rejectDispatchMarker = true;
          }
          enabled = false;
          controller.clearAll();
          throw new Error('submit response lost');
        },
        cleanupResume,
        random: () => 0,
      });
      return { controller, cleanupResume };
    };

    const first = boot(false);
    first.controller.handleTurnFailed('s1', 't1', QUOTA_403);
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    await flushAsync();
    expect(dropNextDispatchMarker).toBe(false);
    expect(storedPending()?.dispatchedAt).toBeDefined();
    first.controller.clearAll();
    await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_GRACE_MS + 60_000);
    await flushAsync();

    dropNextDispatchMarker = false;
    const second = boot(true);
    second.controller.handleTurnFailed('s1', 't1', QUOTA_403);
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    await flushAsync();
    expect(storedPending()).toBeNull();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed)).toBeNull();
    second.controller.clearAll();
  });

  it('preserves a rotated shared prompt id when an older usage poll finishes afterwards', async () => {
    const resetAt = new Date(BASE_MS + 60 * 1000).toISOString();
    let releaseUsageA!: (usage: ManagedQuotaResult) => void;
    let rotatedPromptId: string | undefined;
    const submitResume = vi.fn(
      async (_sessionId: string, input: { turnId: string; resetAt: string | null; promptId: string }) => {
        if (rotatedPromptId === undefined) {
          rotatedPromptId = input.promptId;
          throw new QuotaAutoResumeTerminalError('blocked');
        }
        return true;
      },
    );
    const tabA = createQuotaAutoResume({
      enabled: () => true,
      isManagedKimiSession: () => true,
      getUsage: () =>
        new Promise<ManagedQuotaResult>((resolve) => {
          releaseUsageA = resolve;
        }),
      checkSessionReady: async () => true,
      confirmSessionResumed: async () => false,
      submitResume,
      random: () => 0,
    });
    const tabB = createQuotaAutoResume({
      enabled: () => true,
      isManagedKimiSession: () => true,
      getUsage: async () => quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
      checkSessionReady: async () => true,
      confirmSessionResumed: async () => false,
      submitResume,
      random: () => 0,
    });
    tabA.handleTurnFailed('s1', 't1', QUOTA_403);
    await flushAsync();
    tabB.handleTurnFailed('s1', 't1', QUOTA_403);
    await flushAsync();

    await vi.advanceTimersByTimeAsync(60 * 1000 + QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    await flushAsync();
    expect(rotatedPromptId).toBeDefined();
    expect(storedPending()?.promptId).not.toBe(rotatedPromptId!);
    const persistedRotatedId = storedPending()!.promptId!;

    releaseUsageA(quotaOk({ limit5h: { usedRatio: 1, resetAt } }));
    await flushAsync();
    expect(storedPending()?.promptId).toBe(persistedRotatedId);

    await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_RETRY_DELAYS_MS[0]!);
    await flushAsync();
    expect(submitResume).toHaveBeenCalledTimes(2);
    expect(submitResume.mock.calls[1]![1].promptId).toBe(persistedRotatedId);
  });

  it('re-arms queued cleanup when opt-out races a dispatched retry waiting for the scheduler lock', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    let enabled = true;
    const cleanupResume = vi.fn(async () => false);
    const controller = createQuotaAutoResume({
      enabled: () => enabled,
      isManagedKimiSession: () => true,
      getUsage: async () => quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
      checkSessionReady: async () => true,
      confirmSessionResumed: async () => false,
      submitResume: async (_sid, _input, options) => {
        options?.onBeforeSubmit?.();
        throw new Error('submit response lost after queueing');
      },
      cleanupResume,
      random: () => 0,
    });
    controller.handleTurnFailed('s1', 't1', QUOTA_403);
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    await flushAsync();
    expect(storedPending()?.dispatchedAt).toBeDefined();

    let releaseLock!: () => void;
    lockTail = new Promise<void>((resolve) => {
      releaseLock = resolve;
    });
    const retry = vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_RETRY_DELAYS_MS[0]!);
    await flushAsync();
    expect(controller.hasPending()).toBe(true);

    enabled = false;
    controller.clearAll();
    expect(storedPending()?.dispatchedAt).toBeDefined();
    expect(cleanupResume).not.toHaveBeenCalled();

    releaseLock();
    await retry;
    await flushAsync();
    await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_RETRY_DELAYS_MS[1]!);
    await flushAsync();
    expect(cleanupResume).toHaveBeenCalledTimes(1);
    expect(storedPending()).toBeNull();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed)).toBeNull();
  });

  it('clears pre-submit dispatch intent when the queued prompt is withdrawn without launching', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const cleanupResume = vi.fn(async () => false);
    const submitResume = vi.fn(
      async (
        _sid: string,
        _input: { turnId: string; resetAt: string | null; promptId: string },
        options?: { onBeforeSubmit?: () => void },
      ) => {
        options?.onBeforeSubmit?.();
        expect(storedPending()?.dispatchedAt).toBeDefined();
        return false;
      },
    );
    const controller = createQuotaAutoResume({
      enabled: () => true,
      isManagedKimiSession: () => true,
      getUsage: async () => quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
      checkSessionReady: async () => true,
      confirmSessionResumed: async () => false,
      submitResume,
      cleanupResume,
      random: () => 0,
    });
    controller.handleTurnFailed('s1', 't1', QUOTA_403);
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    await flushAsync();
    expect(submitResume).toHaveBeenCalledTimes(1);
    expect(storedPending()).toBeNull();
    expect(cleanupResume).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('adopts a stored rotated prompt id before retaining another tab dispatch cleanup', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const cleanupResume = vi.fn(async () => false);
    const submitResume = vi.fn(async () => true);
    const controller = createQuotaAutoResume({
      enabled: () => true,
      isManagedKimiSession: () => true,
      getUsage: async () => quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
      checkSessionReady: async () => true,
      confirmSessionResumed: async () => false,
      submitResume,
      cleanupResume,
      random: () => 0,
    });
    controller.handleTurnFailed('s1', 't1', QUOTA_403);
    await flushAsync();
    const rotatedPromptId = stablePromptId('kimi-quota-auto-resume:s1:t1:rotated');
    safeSetJson(STORAGE_KEYS.quotaAutoResumePending, {
      ...storedPending(),
      promptId: rotatedPromptId,
      dispatchedAt: new Date(BASE_MS + 60 * 60 * 1000 + 1_000).toISOString(),
    });

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    await flushAsync();
    expect(storedPending()?.promptId).toBe(rotatedPromptId);
    await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_RETRY_DELAYS_MS[0]!);
    await flushAsync();
    expect(cleanupResume).toHaveBeenCalledWith(
      's1',
      { turnId: 't1', resetAt, promptId: rotatedPromptId },
      { mayBeInFlight: true },
    );
    expect(submitResume).not.toHaveBeenCalled();
    expect(storedPending()).toBeNull();
  });

  it('rotates the prompt id before resubmitting after a retry withdraws a queued dispatch', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const cleanupResume = vi.fn(async () => false);
    const submitResume = vi.fn(
      async (_sid: string, _input: { promptId: string }, options?: { onBeforeSubmit?: () => void }) => {
        if (submitResume.mock.calls.length === 1) {
          options?.onBeforeSubmit?.();
          throw new Error('submit response lost after queueing');
        }
        return true;
      },
    );
    const controller = createQuotaAutoResume({
      enabled: () => true,
      isManagedKimiSession: () => true,
      getUsage: async () => quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
      checkSessionReady: async () => true,
      confirmSessionResumed: async () => false,
      submitResume,
      cleanupResume,
      random: () => 0,
    });
    controller.handleTurnFailed('s1', 't1', QUOTA_403);
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    await flushAsync();
    expect(submitResume).toHaveBeenCalledTimes(1);
    const firstPromptId = submitResume.mock.calls[0]![1].promptId;
    expect(storedPending()).toMatchObject({ promptId: firstPromptId, dispatchedAt: expect.any(String) });

    await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_RETRY_DELAYS_MS[0]!);
    await flushAsync();
    expect(cleanupResume).toHaveBeenCalledWith(
      's1',
      { turnId: 't1', resetAt, promptId: firstPromptId },
      { mayBeInFlight: true },
    );
    expect(submitResume).toHaveBeenCalledTimes(2);
    const retryPromptId = submitResume.mock.calls[1]![1].promptId;
    expect(retryPromptId).not.toBe(firstPromptId);
    expect(storedPending()).toBeNull();
  });

  it('rechecks before pruning an expired reservation so a fresh replacement is not removed', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const expiredRaw = JSON.stringify({
      sessionId: 's-old',
      failedTurnId: 't-old',
      resetAt,
      failedAt: BASE_MS - QUOTA_AUTO_RESUME_MAX_WAIT_MS - 60_000,
      updatedAt: BASE_MS - QUOTA_AUTO_RESUME_MAX_WAIT_MS - 60_000,
    });
    const replacement = {
      sessionId: 's-new',
      failedTurnId: 't-new',
      resetAt,
      failedAt: BASE_MS,
      updatedAt: BASE_MS,
    };
    let reads = 0;
    const backing = new Map<string, string>([[STORAGE_KEYS.quotaAutoResumePending, expiredRaw]]);
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => {
        const current = backing.get(key) ?? null;
        if (key === STORAGE_KEYS.quotaAutoResumePending) {
          reads += 1;
          if (reads === 1) backing.set(key, JSON.stringify(replacement));
        }
        return current;
      },
      setItem: (key: string, value: string) => void backing.set(key, value),
      removeItem: (key: string) => void backing.delete(key),
    });
    const controller = createQuotaAutoResume({
      enabled: () => true,
      isManagedKimiSession: () => true,
      getUsage: async () => quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
      checkSessionReady: async () => true,
      submitResume: async () => true,
      random: () => 0,
    });
    controller.restore();
    await flushAsync();
    expect(JSON.parse(backing.get(STORAGE_KEYS.quotaAutoResumePending)!)).toMatchObject({
      sessionId: 's-new',
      failedTurnId: 't-new',
    });
    controller.clearAll();
  });

  it('preserves a future shared reset when a stale usage poll reports no exhausted windows', async () => {
    const reset7d = new Date(BASE_MS + 3 * 60 * 60 * 1000).toISOString();
    let releaseUsageA!: (usage: ManagedQuotaResult) => void;
    const submitResume = vi.fn(async () => true);
    const tabA = createQuotaAutoResume({
      enabled: () => true,
      isManagedKimiSession: () => true,
      getUsage: () =>
        new Promise<ManagedQuotaResult>((resolve) => {
          releaseUsageA = resolve;
        }),
      checkSessionReady: async () => true,
      submitResume,
      random: () => 0,
    });
    const tabB = createQuotaAutoResume({
      enabled: () => true,
      isManagedKimiSession: () => true,
      getUsage: async () => quotaOk({ limit7d: { usedRatio: 1, resetAt: reset7d } }),
      checkSessionReady: async () => true,
      submitResume,
      random: () => 0,
    });
    tabA.handleTurnFailed('s1', 't1', QUOTA_403);
    await flushAsync();
    tabB.handleTurnFailed('s1', 't1', QUOTA_403);
    await flushAsync();
    expect(storedPending()).toMatchObject({ sessionId: 's1', failedTurnId: 't1', resetAt: reset7d });

    releaseUsageA(quotaOk({ limit5h: { usedRatio: 0.2 } }));
    await flushAsync();
    expect(storedPending()).toMatchObject({ sessionId: 's1', failedTurnId: 't1', resetAt: reset7d });
    expect(storedPending()?.recoveredAt).toBeUndefined();

    await vi.advanceTimersByTimeAsync(60 * 1000);
    await flushAsync();
    expect(submitResume).not.toHaveBeenCalled();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeNullResetAt)).toBeNull();

    await vi.advanceTimersByTimeAsync(3 * 60 * 60 * 1000);
    await flushAsync();
    expect(submitResume).toHaveBeenCalledTimes(1);
    expect(submitResume.mock.calls[0]![1].resetAt).toBe(reset7d);
  });

  it('keeps the shared dispatch marker when a lock-waiting tab cancels after another tab dispatched', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const promptId = stablePromptId('kimi-quota-auto-resume:s1:t1');
    let releaseSubmit!: () => void;
    let submitStarted!: () => void;
    const submitPending = new Promise<void>((resolve) => {
      submitStarted = resolve;
    });
    const cleanupResume = vi.fn(async () => false);
    const submitResume = vi.fn(
      async (_sid: string, _input: { promptId: string }, options?: { onBeforeSubmit?: () => void }) => {
        options?.onBeforeSubmit?.();
        submitStarted();
        await new Promise<void>((resolve) => {
          releaseSubmit = resolve;
        });
        return true;
      },
    );
    const makeTab = (jitter: number) =>
      createQuotaAutoResume({
        enabled: () => true,
        isManagedKimiSession: () => true,
        getUsage: async () => quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
        checkSessionReady: async () => true,
        confirmSessionResumed: async () => false,
        submitResume,
        cleanupResume,
        random: () => jitter,
      });
    const tabA = makeTab(0);
    const tabB = makeTab(0.1);
    tabA.handleTurnFailed('s1', 't1', QUOTA_403);
    await flushAsync();
    tabB.handleTurnFailed('s1', 't1', QUOTA_403);
    await flushAsync();

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    await submitPending;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(storedPending()).toMatchObject({ promptId, dispatchedAt: expect.any(String) });

    tabB.cancelSession('s1');
    await flushAsync();
    expect(storedPending()).toMatchObject({ promptId, dispatchedAt: expect.any(String) });
    expect(cleanupResume).not.toHaveBeenCalled();

    releaseSubmit();
    await flushAsync();
    await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_RETRY_DELAYS_MS[0]);
    await flushAsync();
    expect(cleanupResume).toHaveBeenCalledWith('s1', { turnId: 't1', resetAt, promptId }, { mayBeInFlight: true });
    expect(storedPending()).toBeNull();
  });

  it('revalidates the shared dispatch marker before removing a cancelled reservation', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const promptId = stablePromptId('kimi-quota-auto-resume:s1:t1');
    let releaseSubmit!: () => void;
    let submitStarted!: () => void;
    const submitPending = new Promise<void>((resolve) => {
      submitStarted = resolve;
    });
    let markerPresentAtCleanup = false;
    const cleanupResume = vi.fn(async () => {
      markerPresentAtCleanup = storedPending()?.dispatchedAt !== undefined;
      return false;
    });
    const tabBRef: { current?: { cancelSession: (sessionId: string) => void } } = {};
    const makeTab = () =>
      createQuotaAutoResume({
        enabled: () => true,
        isManagedKimiSession: () => true,
        getUsage: async () => quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
        checkSessionReady: async () => true,
        confirmSessionResumed: async () => false,
        submitResume: async (
          _sid: string,
          _input: { promptId: string },
          options?: { onBeforeSubmit?: () => void },
        ) => {
          let writeMarker!: () => void;
          const markerWritten = new Promise<void>((resolve) => {
            writeMarker = () => {
              options?.onBeforeSubmit?.();
              resolve();
            };
          });
          const baseGetItem = globalThis.localStorage.getItem.bind(globalThis.localStorage);
          let cancellationReadStale = false;
          const getItemSpy = vi.spyOn(globalThis.localStorage, 'getItem').mockImplementation((key: string) => {
            const raw = baseGetItem(key);
            if (!cancellationReadStale && key === STORAGE_KEYS.quotaAutoResumePending) {
              cancellationReadStale = true;
              writeMarker();
            }
            return raw;
          });
          tabBRef.current!.cancelSession('s1');
          getItemSpy.mockRestore();
          if (!cancellationReadStale) writeMarker();
          await markerWritten;
          submitStarted();
          await new Promise<void>((resolve) => {
            releaseSubmit = resolve;
          });
          return false;
        },
        cleanupResume,
        random: () => 0,
      });
    const tabA = makeTab();
    tabBRef.current = makeTab();
    tabA.handleTurnFailed('s1', 't1', QUOTA_403);
    await flushAsync();

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    await submitPending;
    expect(cleanupResume).toHaveBeenCalledWith('s1', { turnId: 't1', resetAt, promptId }, { mayBeInFlight: true });
    expect(markerPresentAtCleanup).toBe(true);

    releaseSubmit();
    await flushAsync();
    expect(storedPending()).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('surfaces pre-submit dispatch persistence failures instead of silently dropping the reservation', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const backing = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => backing.get(key) ?? null,
      setItem: (key: string, value: string) => {
        if (key === STORAGE_KEYS.quotaAutoResumePending && value.includes('"dispatchedAt"')) {
          throw new Error('storage full');
        }
        backing.set(key, value);
      },
      removeItem: (key: string) => void backing.delete(key),
    });
    const cleanupResume = vi.fn(async () => false);
    const onGiveUp = vi.fn();
    const submitResume = vi.fn(
      async (_sid: string, _input: { promptId: string }, options?: { onBeforeSubmit?: () => void }) => {
        options?.onBeforeSubmit?.();
        return true;
      },
    );
    const controller = createQuotaAutoResume({
      enabled: () => true,
      isManagedKimiSession: () => true,
      getUsage: async () => quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
      checkSessionReady: async () => true,
      confirmSessionResumed: async () => false,
      submitResume,
      cleanupResume,
      onGiveUp,
      random: () => 0,
    });
    controller.handleTurnFailed('s1', 't1', QUOTA_403);
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    for (const delay of QUOTA_AUTO_RESUME_RETRY_DELAYS_MS) {
      await vi.advanceTimersByTimeAsync(delay);
    }
    await flushAsync();
    expect(submitResume).toHaveBeenCalledTimes(1 + QUOTA_AUTO_RESUME_RETRY_DELAYS_MS.length);
    expect(onGiveUp).toHaveBeenCalledTimes(1);
    expect(cleanupResume).not.toHaveBeenCalled();
    expect(storedPending()).toBeNull();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed)).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps unsettled dispatch cleanup alive when jitter pushes dispatch just past the 24h cutoff', async () => {
    const resetAt = new Date(BASE_MS + QUOTA_AUTO_RESUME_MAX_WAIT_MS - 2_000).toISOString();
    let enabled = true;
    const cleanupResume = vi.fn(async () => {
      throw new Error('offline');
    });
    const controller = createQuotaAutoResume({
      enabled: () => enabled,
      isManagedKimiSession: () => true,
      getUsage: async () => quotaOk({ limit7d: { usedRatio: 1, resetAt } }),
      checkSessionReady: async () => true,
      confirmSessionResumed: async () => false,
      submitResume: async (_sid, _input, options?: { onBeforeSubmit?: () => void }) => {
        options?.onBeforeSubmit?.();
        enabled = false;
        controller.clearAll();
        throw new Error('submit response lost after queueing');
      },
      cleanupResume,
      random: () => 0,
    });
    controller.handleTurnFailed('s1', 't1', QUOTA_403);
    await flushAsync();

    await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_MAX_WAIT_MS - 2_000 + QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    await flushAsync();
    expect(Date.now() - BASE_MS).toBeGreaterThan(QUOTA_AUTO_RESUME_MAX_WAIT_MS);
    expect(storedPending()).toMatchObject({
      sessionId: 's1',
      failedTurnId: 't1',
      resetAt,
      dispatchedAt: expect.any(String),
    });

    await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_RETRY_DELAYS_MS[0]!);
    await flushAsync();
    expect(cleanupResume).toHaveBeenCalledTimes(1);
    expect(storedPending()?.dispatchedAt).toBeDefined();

    const restoredCleanup = vi.fn(async () => false);
    const restored = createQuotaAutoResume({
      enabled: () => false,
      isManagedKimiSession: () => true,
      getUsage: async () => quotaOk({ limit7d: { usedRatio: 1, resetAt } }),
      checkSessionReady: async () => true,
      submitResume: async () => true,
      cleanupResume: restoredCleanup,
      random: () => 0,
    });
    restored.restore();
    await flushAsync();
    expect(restoredCleanup).toHaveBeenCalledWith(
      's1',
      {
        turnId: 't1',
        resetAt,
        promptId: stablePromptId('kimi-quota-auto-resume:s1:t1'),
      },
      { mayBeInFlight: true },
    );
    expect(storedPending()).toBeNull();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed)).toBeNull();
    vi.clearAllTimers();
  });

  it('keeps a rotated dispatch marker when an older unsettled cleanup finishes without launching', async () => {
    const resetAt = new Date(BASE_MS + 60_000).toISOString();
    const promptA = stablePromptId('kimi-quota-auto-resume:s1:t1');
    let lockChain: Promise<unknown> = Promise.resolve();
    const withLock = <T>(fn: () => Promise<T>): Promise<T> => {
      const next = lockChain.then(fn, fn);
      lockChain = next.catch(() => {});
      return next;
    };
    let releaseCleanupA!: () => void;
    const submitResume = vi.fn(
      async (_sid: string, _input: { promptId: string }, options?: { onBeforeSubmit?: () => void }) => {
        options?.onBeforeSubmit?.();
        throw new Error('submit response lost');
      },
    );
    const cleanupB = vi.fn(async () => false);
    const tabB = createQuotaAutoResume({
      enabled: () => true,
      isManagedKimiSession: () => true,
      getUsage: async () => quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
      checkSessionReady: async () => true,
      confirmSessionResumed: async () => false,
      submitResume,
      cleanupResume: cleanupB,
      withLock,
      random: () => 0,
    });
    tabB.handleTurnFailed('s1', 't1', QUOTA_403);
    await vi.advanceTimersByTimeAsync(60_000 + QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    await flushAsync();
    expect(storedPending()).toMatchObject({ promptId: promptA, dispatchedAt: expect.any(String) });

    let startedA!: () => void;
    const cleanupAPending = new Promise<void>((resolve) => {
      startedA = resolve;
    });
    const cleanupA = vi.fn(async () => {
      startedA();
      await new Promise<void>((resolve) => {
        releaseCleanupA = resolve;
      });
      return false;
    });
    const tabA = createQuotaAutoResume({
      enabled: () => false,
      isManagedKimiSession: () => true,
      getUsage: async () => quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
      checkSessionReady: async () => true,
      submitResume: async () => true,
      cleanupResume: cleanupA,
      withLock,
      random: () => 0,
    });
    tabA.restore();
    await cleanupAPending;
    expect(cleanupA).toHaveBeenCalledWith('s1', { turnId: 't1', resetAt, promptId: promptA }, { mayBeInFlight: true });

    await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_RETRY_DELAYS_MS[0]!);
    await flushAsync();
    expect(cleanupB).toHaveBeenCalledWith(
      's1',
      { turnId: 't1', resetAt, promptId: promptA },
      { mayBeInFlight: true },
    );
    expect(submitResume).toHaveBeenCalledTimes(2);
    const promptB = submitResume.mock.calls[1]![1].promptId;
    expect(promptB).not.toBe(promptA);
    expect(storedPending()).toMatchObject({ promptId: promptB, dispatchedAt: expect.any(String) });

    releaseCleanupA();
    await flushAsync();
    expect(storedPending()).toMatchObject({ promptId: promptB, dispatchedAt: expect.any(String) });

    const cleanupC = vi.fn(async () => false);
    const tabC = createQuotaAutoResume({
      enabled: () => false,
      isManagedKimiSession: () => true,
      getUsage: async () => quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
      checkSessionReady: async () => true,
      submitResume: async () => true,
      cleanupResume: cleanupC,
      withLock,
      random: () => 0,
    });
    tabC.restore();
    await flushAsync();
    expect(cleanupC).toHaveBeenCalledWith('s1', { turnId: 't1', resetAt, promptId: promptB }, { mayBeInFlight: true });
    expect(storedPending()).toBeNull();
    tabB.clearAll();
    vi.clearAllTimers();
  });

  it('keeps a rotated dispatch marker when an older unsettled cleanup confirms prompt A launched', async () => {
    const resetAt = new Date(BASE_MS + 60_000).toISOString();
    const promptA = stablePromptId('kimi-quota-auto-resume:s1:t1');
    let lockChain: Promise<unknown> = Promise.resolve();
    const withLock = <T>(fn: () => Promise<T>): Promise<T> => {
      const next = lockChain.then(fn, fn);
      lockChain = next.catch(() => {});
      return next;
    };
    const submitResume = vi.fn(
      async (_sid: string, _input: { promptId: string }, options?: { onBeforeSubmit?: () => void }) => {
        options?.onBeforeSubmit?.();
        throw new Error('submit response lost');
      },
    );
    const cleanupB = vi.fn(async () => false);
    const tabB = createQuotaAutoResume({
      enabled: () => true,
      isManagedKimiSession: () => true,
      getUsage: async () => quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
      checkSessionReady: async () => true,
      confirmSessionResumed: async () => false,
      submitResume,
      cleanupResume: cleanupB,
      withLock,
      random: () => 0,
    });
    tabB.handleTurnFailed('s1', 't1', QUOTA_403);
    await vi.advanceTimersByTimeAsync(60_000 + QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    await flushAsync();
    expect(storedPending()).toMatchObject({ promptId: promptA, dispatchedAt: expect.any(String) });

    let releaseCleanupA!: () => void;
    let startedA!: () => void;
    const cleanupAPending = new Promise<void>((resolve) => {
      startedA = resolve;
    });
    const cleanupA = vi.fn(async () => {
      startedA();
      await new Promise<void>((resolve) => {
        releaseCleanupA = resolve;
      });
      return true;
    });
    const tabA = createQuotaAutoResume({
      enabled: () => false,
      isManagedKimiSession: () => true,
      getUsage: async () => quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
      checkSessionReady: async () => true,
      submitResume: async () => true,
      cleanupResume: cleanupA,
      withLock,
      random: () => 0,
    });
    tabA.restore();
    await cleanupAPending;

    await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_RETRY_DELAYS_MS[0]!);
    await flushAsync();
    expect(cleanupB).toHaveBeenCalledWith(
      's1',
      { turnId: 't1', resetAt, promptId: promptA },
      { mayBeInFlight: true },
    );
    expect(submitResume).toHaveBeenCalledTimes(2);
    const promptB = submitResume.mock.calls[1]![1].promptId;
    expect(promptB).not.toBe(promptA);
    expect(storedPending()).toMatchObject({ promptId: promptB, dispatchedAt: expect.any(String) });

    releaseCleanupA();
    await flushAsync();
    expect(storedPending()).toMatchObject({ promptId: promptB, dispatchedAt: expect.any(String) });
    expect(JSON.parse(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed) ?? '[]')).toHaveLength(1);

    const cleanupC = vi.fn(async () => false);
    const tabC = createQuotaAutoResume({
      enabled: () => false,
      isManagedKimiSession: () => true,
      getUsage: async () => quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
      checkSessionReady: async () => true,
      submitResume: async () => true,
      cleanupResume: cleanupC,
      withLock,
      random: () => 0,
    });
    tabC.restore();
    await flushAsync();
    expect(cleanupC).toHaveBeenCalledWith('s1', { turnId: 't1', resetAt, promptId: promptB }, { mayBeInFlight: true });
    expect(storedPending()).toBeNull();
    tabB.clearAll();
    vi.clearAllTimers();
  });

  it('preserves a newer dispatch marker while an older cross-tab cleanup is still in flight', async () => {
    for (const launchedA of [false, true]) {
      stubStorage();
      vi.clearAllTimers();
      const resetA = new Date(BASE_MS + 60_000).toISOString();
      const resetB = new Date(BASE_MS + 120_000).toISOString();
      const promptA = stablePromptId('kimi-quota-auto-resume:s1:t1');
      const promptB = stablePromptId('kimi-quota-auto-resume:s2:t2');
      const dispatchedA = new Date(BASE_MS + 65_000).toISOString();
      const dispatchedB = new Date(BASE_MS + 125_000).toISOString();
      vi.setSystemTime(BASE_MS + 66_000);
      safeSetJson(STORAGE_KEYS.quotaAutoResumePending, {
        sessionId: 's1',
        failedTurnId: 't1',
        resetAt: resetA,
        failedAt: BASE_MS,
        updatedAt: BASE_MS + 65_000,
        promptId: promptA,
        dispatchedAt: dispatchedA,
      });

      let releaseSlowA!: () => void;
      let startedSlowA!: () => void;
      const slowAStarted = new Promise<void>((resolve) => {
        startedSlowA = resolve;
      });
      const cleanupResume = vi.fn(async (sessionId: string) => {
        if (sessionId === 's1') {
          startedSlowA();
          await new Promise<void>((resolve) => {
            releaseSlowA = resolve;
          });
          return launchedA;
        }
        return false;
      });
      const slowTab = createQuotaAutoResume({
        enabled: () => false,
        isManagedKimiSession: () => true,
        getUsage: async () => quotaOk({ limit5h: { usedRatio: 1, resetAt: resetB } }),
        checkSessionReady: async () => true,
        submitResume: async () => true,
        cleanupResume,
        random: () => 0,
      });
      slowTab.restore();
      await slowAStarted;

      vi.setSystemTime(BASE_MS + 126_000);
      safeSetJson(STORAGE_KEYS.quotaAutoResumePending, {
        sessionId: 's2',
        failedTurnId: 't2',
        resetAt: resetB,
        failedAt: BASE_MS + 60_000,
        updatedAt: BASE_MS + 125_000,
        promptId: promptB,
        dispatchedAt: dispatchedB,
      });

      slowTab.cancelSession('s2');
      slowTab.clearAll();
      await flushAsync();
      expect(storedPending()).toMatchObject({
        sessionId: 's2',
        failedTurnId: 't2',
        promptId: promptB,
        dispatchedAt: dispatchedB,
      });
      expect(cleanupResume).toHaveBeenCalledTimes(1);

      releaseSlowA();
      await flushAsync();
      expect(cleanupResume).toHaveBeenCalledWith(
        's2',
        { turnId: 't2', resetAt: resetB, promptId: promptB },
        { mayBeInFlight: true },
      );
      expect(storedPending()).toBeNull();
      expect(vi.getTimerCount()).toBe(0);
    }
  });

  it('drops an undispatched stored reservation when restoring with the feature disabled', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    let enabled = false;
    const submitResume = vi.fn(async () => true);
    const validateRestoredIdentity = vi.fn(async () => true);
    safeSetJson(STORAGE_KEYS.quotaAutoResumePending, {
      sessionId: 's1',
      failedTurnId: 't1',
      resetAt,
      failedAt: BASE_MS,
      updatedAt: BASE_MS,
    });
    const controller = createQuotaAutoResume({
      enabled: () => enabled,
      isManagedKimiSession: () => true,
      getUsage: async () => quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
      checkSessionReady: async () => true,
      submitResume,
      validateRestoredIdentity,
      random: () => 0,
    });

    controller.restore();
    await flushAsync();
    expect(storedPending()).toBeNull();
    expect(validateRestoredIdentity).not.toHaveBeenCalled();

    enabled = true;
    controller.restore();
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    await flushAsync();
    expect(controller.hasPending()).toBe(false);
    expect(submitResume).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('surfaces schedule persistence failures when storage rejects the larger reset or recovery update', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    for (const blockedField of ['"resetAt":"2026', '"recoveredAt"']) {
      stubStorage();
      vi.clearAllTimers();
      vi.setSystemTime(BASE_MS);
      const backing = new Map<string, string>();
      vi.stubGlobal('localStorage', {
        getItem: (key: string) => backing.get(key) ?? null,
        setItem: (key: string, value: string) => {
          if (key === STORAGE_KEYS.quotaAutoResumePending && value.includes(blockedField)) {
            throw new DOMException('full', 'QuotaExceededError');
          }
          backing.set(key, value);
        },
        removeItem: (key: string) => void backing.delete(key),
      });
      const onGiveUp = vi.fn();
      const submitResume = vi.fn(async () => true);
      const controller = createQuotaAutoResume({
        enabled: () => true,
        isManagedKimiSession: () => true,
        getUsage: async () =>
          blockedField === '"recoveredAt"'
            ? quotaOk({ limit5h: { usedRatio: 0.2, resetAt } })
            : quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
        checkSessionReady: async () => true,
        submitResume,
        onGiveUp,
        random: () => 0,
      });

      controller.handleTurnFailed('s1', 't1', QUOTA_403);
      await flushAsync();
      expect(onGiveUp).toHaveBeenCalledTimes(1);
      expect(onGiveUp).toHaveBeenCalledWith('s1', expect.any(Error));
      expect(controller.hasPending()).toBe(false);
      expect(backing.has(STORAGE_KEYS.quotaAutoResumePending)).toBe(false);
      expect(vi.getTimerCount()).toBe(0);

      await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + QUOTA_AUTO_RESUME_MIN_JITTER_MS);
      expect(submitResume).not.toHaveBeenCalled();
      expect(onGiveUp).toHaveBeenCalledTimes(1);
    }
  });

  it('reports admission storage failures via onGiveUp while keeping contention silent', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const onGiveUp = vi.fn();
    const submitResume = vi.fn(async () => true);
    const getUsage = vi.fn(async () => quotaOk({ limit5h: { usedRatio: 1, resetAt } }));
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: () => {
        throw new DOMException('full', 'QuotaExceededError');
      },
      removeItem: () => {},
    });
    const denied = createQuotaAutoResume({
      enabled: () => true,
      isManagedKimiSession: () => true,
      getUsage,
      checkSessionReady: async () => true,
      submitResume,
      onGiveUp,
      random: () => 0,
    });
    expect(denied.handleTurnFailed('s1', 't1', QUOTA_403)).toBe(true);
    await flushAsync();
    expect(denied.hasPending()).toBe(false);
    expect(getUsage).not.toHaveBeenCalled();
    expect(onGiveUp).toHaveBeenCalledTimes(1);
    expect(onGiveUp).toHaveBeenCalledWith('s1', expect.any(Error));

    stubStorage();
    onGiveUp.mockClear();
    safeSetJson(STORAGE_KEYS.quotaAutoResumePending, {
      sessionId: 's2',
      failedTurnId: 't2',
      resetAt,
      failedAt: BASE_MS,
      updatedAt: BASE_MS,
    });
    const contender = createQuotaAutoResume({
      enabled: () => true,
      isManagedKimiSession: () => true,
      getUsage,
      checkSessionReady: async () => true,
      submitResume,
      onGiveUp,
      random: () => 0,
    });
    expect(contender.handleTurnFailed('s1', 't1', QUOTA_403)).toBe(true);
    await flushAsync();
    expect(contender.hasPending()).toBe(false);
    expect(onGiveUp).not.toHaveBeenCalled();
    expect(storedPending()).toMatchObject({ sessionId: 's2', failedTurnId: 't2' });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('defers restored turn-start consumption until cleanup classifies the turn', async () => {
    for (const launched of [false, true]) {
      stubStorage();
      vi.clearAllTimers();
      vi.setSystemTime(BASE_MS + 65_000);
      const resetAt = new Date(BASE_MS + 60_000).toISOString();
      const promptId = stablePromptId('kimi-quota-auto-resume:s1:t1');
      safeSetJson(STORAGE_KEYS.quotaAutoResumePending, {
        sessionId: 's1',
        failedTurnId: 't1',
        resetAt,
        failedAt: BASE_MS,
        updatedAt: BASE_MS + 65_000,
        promptId,
        dispatchedAt: new Date(BASE_MS + 65_000).toISOString(),
      });

      let releaseCleanup!: () => void;
      let startedCleanup!: () => void;
      const cleanupStarted = new Promise<void>((resolve) => {
        startedCleanup = resolve;
      });
      const cleanupResume = vi.fn(async () => {
        startedCleanup();
        await new Promise<void>((resolve) => {
          releaseCleanup = resolve;
        });
        return launched;
      });
      const controller = createQuotaAutoResume({
        enabled: () => false,
        isManagedKimiSession: () => true,
        getUsage: async () => quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
        checkSessionReady: async () => true,
        submitResume: async () => true,
        cleanupResume,
        random: () => 0,
      });
      controller.restore();
      await cleanupStarted;

      controller.markTurnStarted('s1');
      await flushAsync();
      expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed)).toBeNull();

      releaseCleanup();
      await flushAsync();
      expect(storedPending()).toBeNull();
      const consumed = JSON.parse(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed) ?? '[]');
      expect(consumed).toEqual(launched ? [Date.parse(resetAt)] : []);
      expect(vi.getTimerCount()).toBe(0);
    }
  });

  it('serializes concurrent cross-tab consumed-window writes under the scheduler lock', async () => {
    const resetA = new Date(BASE_MS + 60_000).toISOString();
    const resetB = new Date(BASE_MS + 120_000).toISOString();
    const promptA = stablePromptId('kimi-quota-auto-resume:s1:t1');
    let lockChain: Promise<unknown> = Promise.resolve();
    const withLock = <T>(fn: () => Promise<T>): Promise<T> => {
      const next = lockChain.then(fn, fn);
      lockChain = next.catch(() => {});
      return next;
    };

    vi.setSystemTime(BASE_MS + 65_000);
    safeSetJson(STORAGE_KEYS.quotaAutoResumePending, {
      sessionId: 's1',
      failedTurnId: 't1',
      resetAt: resetA,
      failedAt: BASE_MS,
      updatedAt: BASE_MS + 65_000,
      promptId: promptA,
      dispatchedAt: new Date(BASE_MS + 65_000).toISOString(),
    });

    let releaseCleanupA!: () => void;
    let startedCleanupA!: () => void;
    const cleanupAStarted = new Promise<void>((resolve) => {
      startedCleanupA = resolve;
    });
    const tabA = createQuotaAutoResume({
      enabled: () => false,
      isManagedKimiSession: () => true,
      getUsage: async () => quotaOk({ limit5h: { usedRatio: 1, resetAt: resetA } }),
      checkSessionReady: async () => true,
      submitResume: async () => true,
      cleanupResume: async () => {
        startedCleanupA();
        await new Promise<void>((resolve) => {
          releaseCleanupA = resolve;
        });
        return true;
      },
      withLock,
      random: () => 0,
    });
    tabA.restore();
    await cleanupAStarted;

    vi.setSystemTime(BASE_MS + 120_000);
    globalThis.localStorage.removeItem(STORAGE_KEYS.quotaAutoResumePending);
    let releaseSubmitB!: () => void;
    let startedSubmitB!: () => void;
    const submitBStarted = new Promise<void>((resolve) => {
      startedSubmitB = resolve;
    });
    const tabB = createQuotaAutoResume({
      enabled: () => true,
      isManagedKimiSession: () => true,
      getUsage: async () => quotaOk({ limit5h: { usedRatio: 1, resetAt: resetB } }),
      checkSessionReady: async () => true,
      submitResume: async () => {
        startedSubmitB();
        await new Promise<void>((resolve) => {
          releaseSubmitB = resolve;
        });
        tabB.markTurnStarted('s2');
        return true;
      },
      withLock,
      random: () => 0,
    });
    expect(tabB.handleTurnFailed('s2', 't2', QUOTA_403)).toBe(true);
    await flushAsync();
    await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    await submitBStarted;

    releaseCleanupA();
    await flushAsync();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed)).toBeNull();

    releaseSubmitB();
    await flushAsync();
    const consumed = JSON.parse(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed) ?? '[]');
    expect(consumed).toHaveLength(2);
    expect(consumed).toEqual(expect.arrayContaining([Date.parse(resetA), Date.parse(resetB)]));
    expect(storedPending()).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('adopts a rotated shared dispatch after the earlier launched prompt settles consumption', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const promptA = stablePromptId('kimi-quota-auto-resume:s1:t1');
    const promptB = `${promptA}:rotated`;
    let startedSubmit!: () => void;
    let releaseSubmit!: () => void;
    const submitStarted = new Promise<void>((resolve) => {
      startedSubmit = resolve;
    });
    const cleanupResume = vi.fn(async (_sessionId: string, input: { promptId: string }) => input.promptId === promptA);
    const controller = createQuotaAutoResume({
      enabled: () => true,
      isManagedKimiSession: () => true,
      getUsage: async () => quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
      checkSessionReady: async () => true,
      confirmSessionResumed: async () => false,
      submitResume: async (_sessionId, _input, options) => {
        options?.onBeforeSubmit?.();
        startedSubmit();
        await new Promise<void>((resolve) => {
          releaseSubmit = resolve;
        });
        throw new Error('submit response lost');
      },
      cleanupResume,
      random: () => 0,
    });

    controller.handleTurnFailed('s1', 't1', QUOTA_403);
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    await submitStarted;
    controller.cancelSession('s1');
    releaseSubmit();
    await flushAsync();

    const dispatchedB = new Date(BASE_MS + 60 * 60 * 1000 + 6_000).toISOString();
    safeSetJson(STORAGE_KEYS.quotaAutoResumePending, {
      ...storedPending(),
      promptId: promptB,
      dispatchedAt: dispatchedB,
    });

    await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_RETRY_DELAYS_MS[0]!);
    await flushAsync();

    expect(cleanupResume).toHaveBeenCalledWith(
      's1',
      { turnId: 't1', resetAt, promptId: promptA },
      { mayBeInFlight: true },
    );
    expect(cleanupResume).toHaveBeenCalledWith(
      's1',
      { turnId: 't1', resetAt, promptId: promptB },
      { mayBeInFlight: true },
    );
    expect(storedPending()).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('prunes a pending task revoked in another tab before rejecting a new live failure', async () => {
    const resetA = new Date(BASE_MS + 5 * 60 * 60 * 1000).toISOString();
    const resetB = new Date(BASE_MS + 6 * 60 * 60 * 1000).toISOString();
    const submitResume = vi.fn(async () => true);
    const makeTab = () =>
      createQuotaAutoResume({
        enabled: () => true,
        isManagedKimiSession: () => true,
        getUsage: async (sessionId: string) =>
          quotaOk({ limit5h: { usedRatio: 1, resetAt: sessionId === 's2' ? resetB : resetA } }),
        checkSessionReady: async () => true,
        submitResume,
        random: () => 0,
      });
    const tabA = makeTab();
    const tabB = makeTab();
    tabA.handleTurnFailed('s1', 't1', QUOTA_403);
    await flushAsync();
    tabB.handleTurnFailed('s1', 't1', QUOTA_403);
    await flushAsync();
    expect(tabB.hasPending()).toBe(true);

    tabA.cancelSession('s1');
    expect(storedPending()).toBeNull();
    expect(tabB.hasPending()).toBe(true);

    expect(tabB.handleTurnFailed('s2', 't2', QUOTA_403)).toBe(true);
    await flushAsync();
    expect(storedPending()).toMatchObject({ sessionId: 's2', failedTurnId: 't2', resetAt: resetB });

    await vi.advanceTimersByTimeAsync(6 * 60 * 60 * 1000 + QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    await flushAsync();
    expect(submitResume).toHaveBeenCalledTimes(1);
    expect(submitResume.mock.calls[0]![0]).toBe('s2');
    expect(storedPending()).toBeNull();
  });

  it('treats an absent prompt as still in flight when retrying an ambiguous dispatch', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const cleanupResume = vi.fn(async () => {
      throw new Error('Quota auto-resume prompt has not reached the server yet');
    });
    const submitResume = vi.fn(
      async (_sid: string, _input: { promptId: string }, options?: { onBeforeSubmit?: () => void }) => {
        options?.onBeforeSubmit?.();
        throw new Error('submit response lost before server registration');
      },
    );
    const controller = createQuotaAutoResume({
      enabled: () => true,
      isManagedKimiSession: () => true,
      getUsage: async () => quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
      checkSessionReady: async () => true,
      confirmSessionResumed: async () => false,
      submitResume,
      cleanupResume,
      random: () => 0,
    });
    controller.handleTurnFailed('s1', 't1', QUOTA_403);
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    await flushAsync();
    expect(submitResume).toHaveBeenCalledTimes(1);
    const promptA = submitResume.mock.calls[0]![1].promptId;

    await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_RETRY_DELAYS_MS[0]!);
    await flushAsync();
    expect(cleanupResume).toHaveBeenCalledWith(
      's1',
      { turnId: 't1', resetAt, promptId: promptA },
      { mayBeInFlight: true },
    );
    expect(submitResume).toHaveBeenCalledTimes(1);
    expect(storedPending()).toMatchObject({ promptId: promptA, dispatchedAt: expect.any(String) });

    cleanupResume.mockImplementationOnce(async () => true);
    await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_RETRY_DELAYS_MS[1]!);
    await flushAsync();
    expect(submitResume).toHaveBeenCalledTimes(1);
    expect(storedPending()).toBeNull();
    expect(JSON.parse(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed) ?? '[]')).toHaveLength(1);
  });

  it('starts unsettled cleanup immediately when cancelling a hung dispatched submit', async () => {
    for (const mode of ['cancel', 'disable'] as const) {
      stubStorage();
      vi.setSystemTime(BASE_MS);
      const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
      const promptA = stablePromptId('kimi-quota-auto-resume:s1:t1');
      let enabled = true;
      let startedSubmit!: () => void;
      let releaseSubmit!: (value: boolean) => void;
      const submitStarted = new Promise<void>((resolve) => {
        startedSubmit = resolve;
      });
      const cleanupResume = vi.fn(async () => false);
      const controller = createQuotaAutoResume({
        enabled: () => enabled,
        isManagedKimiSession: () => true,
        getUsage: async () => quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
        checkSessionReady: async () => true,
        submitResume: (_sid, _input, options) => {
          options?.onBeforeSubmit?.();
          startedSubmit();
          return new Promise<boolean>((resolve) => {
            releaseSubmit = resolve;
          });
        },
        cleanupResume,
        random: () => 0,
      });
      controller.handleTurnFailed('s1', 't1', QUOTA_403);
      await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + QUOTA_AUTO_RESUME_MIN_JITTER_MS);
      await submitStarted;
      expect(storedPending()).toMatchObject({ promptId: promptA, dispatchedAt: expect.any(String) });

      if (mode === 'disable') {
        enabled = false;
        controller.clearAll();
      } else {
        controller.cancelSession('s1');
      }
      expect(controller.hasPending()).toBe(false);
      expect(storedPending()).toMatchObject({ promptId: promptA, dispatchedAt: expect.any(String) });

      await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_RETRY_DELAYS_MS[0]!);
      await flushAsync();
      expect(cleanupResume).toHaveBeenCalledWith(
        's1',
        { turnId: 't1', resetAt, promptId: promptA },
        { mayBeInFlight: true },
      );
      expect(storedPending()).toBeNull();

      releaseSubmit(false);
      await flushAsync();
      expect(storedPending()).toBeNull();
      expect(vi.getTimerCount()).toBe(0);
      enabled = true;
    }
  });

  it('adopts a rotated shared dispatch while the earlier launched prompt consumption is still retrying', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const promptA = stablePromptId('kimi-quota-auto-resume:s1:t1');
    const promptB = `${promptA}:rotated`;
    let blockConsumedWrite = true;
    const backing = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => backing.get(key) ?? null,
      setItem: (key: string, value: string) => {
        if (key === STORAGE_KEYS.quotaAutoResumeConsumed && blockConsumedWrite) {
          throw new Error('storage full');
        }
        backing.set(key, value);
      },
      removeItem: (key: string) => void backing.delete(key),
    });
    let startedSubmit!: () => void;
    let releaseSubmit!: () => void;
    const submitStarted = new Promise<void>((resolve) => {
      startedSubmit = resolve;
    });
    const cleanupResume = vi.fn(async (_sessionId: string, input: { promptId: string }) => input.promptId === promptA);
    const controller = createQuotaAutoResume({
      enabled: () => true,
      isManagedKimiSession: () => true,
      getUsage: async () => quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
      checkSessionReady: async () => true,
      confirmSessionResumed: async () => false,
      submitResume: async (_sessionId, _input, options) => {
        options?.onBeforeSubmit?.();
        startedSubmit();
        await new Promise<void>((resolve) => {
          releaseSubmit = resolve;
        });
        throw new Error('submit response lost');
      },
      cleanupResume,
      random: () => 0,
    });

    controller.handleTurnFailed('s1', 't1', QUOTA_403);
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    await submitStarted;
    controller.cancelSession('s1');
    releaseSubmit();
    await flushAsync();

    const dispatchedB = new Date(BASE_MS + 60 * 60 * 1000 + 6_000).toISOString();
    safeSetJson(STORAGE_KEYS.quotaAutoResumePending, {
      ...storedPending(),
      promptId: promptB,
      dispatchedAt: dispatchedB,
    });

    await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_RETRY_DELAYS_MS[0]!);
    await flushAsync();

    expect(cleanupResume).toHaveBeenCalledWith(
      's1',
      { turnId: 't1', resetAt, promptId: promptA },
      { mayBeInFlight: true },
    );
    expect(cleanupResume).toHaveBeenCalledWith(
      's1',
      { turnId: 't1', resetAt, promptId: promptB },
      { mayBeInFlight: true },
    );
    expect(storedPending()).toBeNull();

    blockConsumedWrite = false;
    await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_TICK_MS);
    await flushAsync();
    expect(JSON.parse(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed) ?? '[]')).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('adopts a newer shared reset instead of deleting it when a suspended local task expires', async () => {
    for (const wakeBy of ['watchdog', 'live-failure'] as const) {
      stubStorage();
      vi.setSystemTime(BASE_MS);
      const resetA = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
      const submitResume = vi.fn(async () => true);
      const suspendedTab = createQuotaAutoResume({
        enabled: () => true,
        isManagedKimiSession: () => true,
        getUsage: async () => quotaOk({ limit5h: { usedRatio: 1, resetAt: resetA } }),
        checkSessionReady: async () => true,
        submitResume,
        random: () => 0,
      });
      suspendedTab.handleTurnFailed('s1', 't1', QUOTA_403);
      await flushAsync();
      expect(suspendedTab.hasPending()).toBe(true);
      expect(storedPending()).toMatchObject({ sessionId: 's1', failedTurnId: 't1', resetAt: resetA });

      const resetB = new Date(BASE_MS + 6 * 60 * 60 * 1000).toISOString();
      safeSetJson(STORAGE_KEYS.quotaAutoResumePending, {
        ...storedPending(),
        resetAt: resetB,
        updatedAt: BASE_MS + 50 * 60 * 1000,
      });

      if (wakeBy === 'watchdog') {
        await vi.advanceTimersByTimeAsync(95 * 60 * 1000);
      } else {
        vi.setSystemTime(BASE_MS + 95 * 60 * 1000);
        suspendedTab.handleTurnFailed('s2', 't2', QUOTA_403);
      }
      await flushAsync();
      expect(storedPending()).toMatchObject({ sessionId: 's1', failedTurnId: 't1', resetAt: resetB });
      expect(suspendedTab.hasPending()).toBe(true);

      await vi.advanceTimersByTimeAsync(6 * 60 * 60 * 1000 - 95 * 60 * 1000 + QUOTA_AUTO_RESUME_MIN_JITTER_MS);
      await flushAsync();
      expect(submitResume).toHaveBeenCalledTimes(1);
      expect(submitResume.mock.calls[0]![0]).toBe('s1');
      expect(storedPending()).toBeNull();
      suspendedTab.clearAll();
      vi.clearAllTimers();
    }
  });

  it('does not recreate or dispatch a reservation cancelled in another tab right before submit', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    let sentRequest = false;
    const cleanupResume = vi.fn(async () => false);
    const onGiveUp = vi.fn();
    const submitResume = vi.fn(
      async (
        _sid: string,
        _input: { turnId: string; resetAt: string | null; promptId: string },
        options?: { isCancelled?: () => boolean; recheckReady?: () => Promise<boolean>; onBeforeSubmit?: () => void },
      ) => {
        if (options?.isCancelled?.() === true) return false;
        if (options?.recheckReady !== undefined && !(await options.recheckReady())) return false;
        tabB.cancelSession('s1');
        expect(storedPending()).toBeNull();
        options?.onBeforeSubmit?.();
        sentRequest = true;
        return true;
      },
    );
    const tabA = createQuotaAutoResume({
      enabled: () => true,
      isManagedKimiSession: () => true,
      getUsage: async () => quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
      checkSessionReady: async () => true,
      submitResume,
      cleanupResume,
      onGiveUp,
      random: () => 0,
    });
    const tabB = createQuotaAutoResume({
      enabled: () => true,
      isManagedKimiSession: () => true,
      getUsage: async () => quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
      checkSessionReady: async () => true,
      submitResume: async () => true,
      random: () => 0,
    });
    tabA.handleTurnFailed('s1', 't1', QUOTA_403);
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    await flushAsync();

    expect(submitResume).toHaveBeenCalledTimes(1);
    expect(sentRequest).toBe(false);
    expect(storedPending()).toBeNull();
    expect(onGiveUp).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_GRACE_MS);
    await flushAsync();
    expect(submitResume).toHaveBeenCalledTimes(1);
    expect(cleanupResume).not.toHaveBeenCalled();
    expect(storedPending()).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('refuses dispatch when the grace window expires during the final readiness recheck', async () => {
    let currentNow = BASE_MS;
    let readyCalls = 0;
    const submitResume = vi.fn(
      async (
        _sid: string,
        _input: { turnId: string; resetAt: string | null; promptId: string },
        options?: { isCancelled?: () => boolean; recheckReady?: () => Promise<boolean>; onBeforeSubmit?: () => void },
      ) => {
        if (options?.isCancelled?.() === true) return false;
        if (options?.recheckReady !== undefined && !(await options.recheckReady())) return false;
        options?.onBeforeSubmit?.();
        return true;
      },
    );
    const controller = createQuotaAutoResume({
      enabled: () => true,
      isManagedKimiSession: () => true,
      getUsage: async () => quotaOk({ limit5h: { usedRatio: 0.2 } }),
      checkSessionReady: async () => {
        readyCalls += 1;
        if (readyCalls === 2) {
          currentNow = BASE_MS + QUOTA_AUTO_RESUME_GRACE_MS + 10_000;
          safeSetJson(STORAGE_KEYS.quotaAutoResumePending, {
            ...storedPending(),
            recoveredAt: undefined,
            updatedAt: currentNow,
          });
        }
        return true;
      },
      submitResume,
      now: () => currentNow,
      random: () => 0,
    });
    controller.handleTurnFailed('s1', 't1', QUOTA_403);
    await flushAsync();
    currentNow = BASE_MS + QUOTA_AUTO_RESUME_MIN_JITTER_MS;
    await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    await flushAsync();

    expect(readyCalls).toBe(2);
    expect(submitResume).toHaveBeenCalledTimes(1);
    expect(storedPending()).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not reclaim a cancelled reservation when an in-flight usage refresh resolves in another tab', async () => {
    const resetAt = new Date(BASE_MS + 60_000).toISOString();
    let resolveUsageB!: (result: ManagedQuotaResult) => void;
    const submitB = vi.fn(async () => true);
    const tabA = createQuotaAutoResume({
      enabled: () => true,
      isManagedKimiSession: () => true,
      getUsage: async () => quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
      checkSessionReady: async () => true,
      submitResume: async () => true,
      random: () => 0,
    });
    const tabB = createQuotaAutoResume({
      enabled: () => true,
      isManagedKimiSession: () => true,
      getUsage: () =>
        new Promise<ManagedQuotaResult>((resolve) => {
          resolveUsageB = resolve;
        }),
      checkSessionReady: async () => true,
      submitResume: submitB,
      random: () => 0,
    });

    tabA.handleTurnFailed('s1', 't1', QUOTA_403);
    tabB.handleTurnFailed('s1', 't1', QUOTA_403);
    await flushAsync();
    expect(storedPending()).toMatchObject({ sessionId: 's1', failedTurnId: 't1', resetAt });
    expect(tabB.hasPending()).toBe(true);

    tabA.cancelSession('s1');
    expect(storedPending()).toBeNull();

    resolveUsageB(quotaOk({ limit5h: { usedRatio: 1, resetAt } }));
    await flushAsync();
    expect(tabB.hasPending()).toBe(false);
    expect(storedPending()).toBeNull();

    await vi.advanceTimersByTimeAsync(60_000 + QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    await flushAsync();
    expect(submitB).not.toHaveBeenCalled();
    expect(storedPending()).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not reclaim a cancelled reservation when an in-flight usage refresh throws in another tab', async () => {
    const resetAt = new Date(BASE_MS + 60_000).toISOString();
    let rejectUsageB!: (err: Error) => void;
    let callsB = 0;
    const submitB = vi.fn(async () => true);
    const tabA = createQuotaAutoResume({
      enabled: () => true,
      isManagedKimiSession: () => true,
      getUsage: async () => quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
      checkSessionReady: async () => true,
      submitResume: async () => true,
      random: () => 0,
    });
    const tabB = createQuotaAutoResume({
      enabled: () => true,
      isManagedKimiSession: () => true,
      getUsage: () => {
        callsB += 1;
        if (callsB === 1) {
          return new Promise<ManagedQuotaResult>((_resolve, reject) => {
            rejectUsageB = reject;
          });
        }
        return Promise.resolve(quotaOk({ limit5h: { usedRatio: 1, resetAt } }));
      },
      checkSessionReady: async () => true,
      submitResume: submitB,
      random: () => 0,
    });

    tabA.handleTurnFailed('s1', 't1', QUOTA_403);
    tabB.handleTurnFailed('s1', 't1', QUOTA_403);
    await flushAsync();
    expect(storedPending()).toMatchObject({ sessionId: 's1', failedTurnId: 't1', resetAt });

    tabA.clearAll();
    expect(storedPending()).toBeNull();

    rejectUsageB(new Error('network blip'));
    await flushAsync();
    expect(tabB.hasPending()).toBe(false);
    expect(storedPending()).toBeNull();

    await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_FALLBACK_DELAYS_MS[0] + 60_000 + QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    await flushAsync();
    expect(callsB).toBe(1);
    expect(submitB).not.toHaveBeenCalled();
    expect(storedPending()).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([false, true] as const)(
    'keeps an in-flight unsettled cleanup bound to prompt A when cancelled after another tab dispatches prompt B (launched=%s)',
    async (launchedA) => {
      const resetAt = new Date(BASE_MS + 60_000).toISOString();
      const promptA = stablePromptId('kimi-quota-auto-resume:s1:t1');
      let lockChain: Promise<unknown> = Promise.resolve();
      const withLock = <T>(fn: () => Promise<T>): Promise<T> => {
        const next = lockChain.then(fn, fn);
        lockChain = next.catch(() => {});
        return next;
      };
      const submitResume = vi.fn(
        async (_sid: string, _input: { promptId: string }, options?: { onBeforeSubmit?: () => void }) => {
          options?.onBeforeSubmit?.();
          throw new Error('submit response lost');
        },
      );
      const cleanupB = vi.fn(async () => false);
      const tabB = createQuotaAutoResume({
        enabled: () => true,
        isManagedKimiSession: () => true,
        getUsage: async () => quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
        checkSessionReady: async () => true,
        confirmSessionResumed: async () => false,
        submitResume,
        cleanupResume: cleanupB,
        withLock,
        random: () => 0,
      });
      tabB.handleTurnFailed('s1', 't1', QUOTA_403);
      await vi.advanceTimersByTimeAsync(60_000 + QUOTA_AUTO_RESUME_MIN_JITTER_MS);
      await flushAsync();
      expect(storedPending()).toMatchObject({ promptId: promptA, dispatchedAt: expect.any(String) });

      let releaseCleanupA!: () => void;
      let startedA!: () => void;
      const cleanupAPending = new Promise<void>((resolve) => {
        startedA = resolve;
      });
      const cleanupA = vi.fn(async (_sid: string, input: { promptId: string }) => {
        if (input.promptId === promptA) {
          startedA();
          await new Promise<void>((resolve) => {
            releaseCleanupA = resolve;
          });
          return launchedA;
        }
        return false;
      });
      const tabA = createQuotaAutoResume({
        enabled: () => false,
        isManagedKimiSession: () => true,
        getUsage: async () => quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
        checkSessionReady: async () => true,
        submitResume: async () => true,
        cleanupResume: cleanupA,
        withLock,
        random: () => 0,
      });
      tabA.restore();
      await cleanupAPending;
      expect(cleanupA).toHaveBeenCalledTimes(1);
      expect(cleanupA).toHaveBeenCalledWith('s1', { turnId: 't1', resetAt, promptId: promptA }, { mayBeInFlight: true });

      await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_RETRY_DELAYS_MS[0]!);
      await flushAsync();
      expect(submitResume).toHaveBeenCalledTimes(2);
      const promptB = submitResume.mock.calls[1]![1].promptId;
      expect(promptB).not.toBe(promptA);
      expect(storedPending()).toMatchObject({ promptId: promptB, dispatchedAt: expect.any(String) });

      tabA.cancelSession('s1');
      tabA.clearAll();
      expect(storedPending()).toMatchObject({ promptId: promptB, dispatchedAt: expect.any(String) });

      releaseCleanupA();
      await flushAsync();
      expect(cleanupA).toHaveBeenCalledTimes(2);
      expect(cleanupA).toHaveBeenNthCalledWith(
        2,
        's1',
        { turnId: 't1', resetAt, promptId: promptB },
        { mayBeInFlight: true },
      );
      expect(storedPending()).toBeNull();
      expect(JSON.parse(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed) ?? '[]')).toHaveLength(
        launchedA ? 1 : 0,
      );
      tabB.clearAll();
      vi.clearAllTimers();
    },
  );

  it('blocks a delayed-admission null-reset resume after a known resetAt window was already consumed', async () => {
    const resetAtMs = BASE_MS + 60_000;
    const resetAt = new Date(resetAtMs).toISOString();
    let releaseLookupB!: (managed: boolean) => void;
    const submitResume = vi.fn(async () => true);
    const controller = createQuotaAutoResume({
      enabled: () => true,
      isManagedKimiSession: (sid) =>
        sid === 'sA'
          ? true
          : new Promise<boolean>((resolve) => {
              releaseLookupB = resolve;
            }),
      getUsage: async () =>
        Date.now() < resetAtMs
          ? quotaOk({ limit5h: { usedRatio: 1, resetAt } })
          : quotaOk({ limit5h: { usedRatio: 0.1 } }),
      checkSessionReady: async () => true,
      submitResume,
      random: () => 0,
    });

    expect(controller.handleTurnFailed('sA', 'tA', QUOTA_403)).toBe(true);
    expect(controller.handleTurnFailed('sB', 'tB', QUOTA_403)).toBe(true);
    await flushAsync();

    await vi.advanceTimersByTimeAsync(60_000 + QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    await flushAsync();
    expect(submitResume).toHaveBeenCalledTimes(1);
    expect(submitResume.mock.calls[0]![0]).toBe('sA');

    releaseLookupB(true);
    await flushAsync();
    await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    await flushAsync();
    expect(submitResume).toHaveBeenCalledTimes(1);
    expect(controller.hasPending()).toBe(false);
    expect(storedPending()).toBeNull();
  });

  it('blocks a delayed-admission null-reset even past 1h while allowing a fresh failure after cooldown', async () => {
    const resetAtMs = BASE_MS + 60_000;
    const resetAt = new Date(resetAtMs).toISOString();
    let releaseIdentityB!: (identity: string | undefined) => void;
    const submitResume = vi.fn(async () => true);
    const baseSetItem = globalThis.localStorage.setItem.bind(globalThis.localStorage);
    vi.spyOn(globalThis.localStorage, 'setItem').mockImplementation((key: string, value: string) => {
      if (key === STORAGE_KEYS.quotaAutoResumeNullResetAt) throw new DOMException('full', 'QuotaExceededError');
      baseSetItem(key, value);
    });
    const controller = createQuotaAutoResume({
      enabled: () => true,
      isManagedKimiSession: () => true,
      captureIdentity: (sid) =>
        sid === 'sA'
          ? Promise.resolve('acct-1')
          : new Promise<string | undefined>((resolve) => {
              releaseIdentityB = resolve;
            }),
      getUsage: async () =>
        Date.now() < resetAtMs
          ? quotaOk({ limit5h: { usedRatio: 1, resetAt } })
          : quotaOk({ limit5h: { usedRatio: 0.1 } }),
      checkSessionReady: async () => true,
      submitResume,
      random: () => 0,
    });

    expect(controller.handleTurnFailed('sA', 'tA', QUOTA_403)).toBe(true);
    expect(controller.handleTurnFailed('sB', 'tB', QUOTA_403)).toBe(true);
    await flushAsync();

    await vi.advanceTimersByTimeAsync(60_000 + QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    await flushAsync();
    expect(submitResume).toHaveBeenCalledTimes(1);
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeNullResetAt)).toBeNull();

    await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_NULL_RESET_COOLDOWN_MS + 5 * 60_000);
    releaseIdentityB('acct-1');
    await flushAsync();
    await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    await flushAsync();
    expect(submitResume).toHaveBeenCalledTimes(1);
    expect(controller.hasPending()).toBe(false);

    expect(controller.handleTurnFailed('sA', 'tC', QUOTA_403)).toBe(true);
    await flushAsync();
    await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    await flushAsync();
    expect(submitResume).toHaveBeenCalledTimes(2);
    expect(submitResume.mock.calls[1]![1].turnId).toBe('tC');
  });

  it('blocks a stale known resetAt after a null-reset resume while still allowing a future resetAt', async () => {
    const resetAtMs = BASE_MS;
    const staleResetAt = new Date(resetAtMs).toISOString();
    const futureResetAt = new Date(BASE_MS + 5 * 60 * 60 * 1000).toISOString();
    let releaseLookupB!: (managed: boolean) => void;
    const submitResume = vi.fn(async () => true);
    const controller = createQuotaAutoResume({
      enabled: () => true,
      isManagedKimiSession: (sid) =>
        sid === 'sB'
          ? new Promise<boolean>((resolve) => {
              releaseLookupB = resolve;
            })
          : true,
      getUsage: async (sid) => {
        if (sid === 'sA') return quotaOk({ limit5h: { usedRatio: 0.1 } });
        if (sid === 'sB') return quotaOk({ limit5h: { usedRatio: 1, resetAt: staleResetAt } });
        return quotaOk({ limit5h: { usedRatio: 1, resetAt: futureResetAt } });
      },
      checkSessionReady: async () => true,
      submitResume,
      random: () => 0,
    });

    expect(controller.handleTurnFailed('sA', 'tA', QUOTA_403)).toBe(true);
    expect(controller.handleTurnFailed('sB', 'tB', QUOTA_403)).toBe(true);
    await flushAsync();

    await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    await flushAsync();
    expect(submitResume).toHaveBeenCalledTimes(1);
    expect(submitResume.mock.calls[0]![0]).toBe('sA');

    releaseLookupB(true);
    await flushAsync();
    await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    await flushAsync();
    expect(submitResume).toHaveBeenCalledTimes(1);
    expect(controller.hasPending()).toBe(false);

    expect(controller.handleTurnFailed('sC', 'tC', QUOTA_403)).toBe(true);
    await flushAsync();
    expect(controller.hasPending()).toBe(true);
    await vi.advanceTimersByTimeAsync(5 * 60 * 60 * 1000);
    await flushAsync();
    expect(submitResume).toHaveBeenCalledTimes(2);
    expect(submitResume.mock.calls[1]![0]).toBe('sC');
  });

  it.each([
    { firstKind: 'known' as const, blockedKey: STORAGE_KEYS.quotaAutoResumeConsumed },
    { firstKind: 'null' as const, blockedKey: STORAGE_KEYS.quotaAutoResumeNullResetAt },
  ])(
    'cross-blocks via fallback consumedAt reservation when $firstKind consumption storage fails',
    async ({ firstKind, blockedKey }) => {
      const resetAt = new Date(BASE_MS + 60_000).toISOString();
      const submitResume = vi.fn(async () => true);
      const tabA = createQuotaAutoResume({
        enabled: () => true,
        isManagedKimiSession: () => true,
        getUsage: async () =>
          firstKind === 'known'
            ? quotaOk({ limit5h: { usedRatio: 1, resetAt } })
            : quotaOk({ limit5h: { usedRatio: 0.1 } }),
        checkSessionReady: async () => true,
        submitResume,
        random: () => 0,
      });
      const baseSetItem = globalThis.localStorage.setItem.bind(globalThis.localStorage);
      vi.spyOn(globalThis.localStorage, 'setItem').mockImplementation((key: string, value: string) => {
        if (key === blockedKey) throw new DOMException('full', 'QuotaExceededError');
        baseSetItem(key, value);
      });

      if (firstKind === 'null') vi.setSystemTime(BASE_MS + 60_000);
      expect(tabA.handleTurnFailed('sA', 'tA', QUOTA_403)).toBe(true);
      await flushAsync();
      await vi.advanceTimersByTimeAsync((firstKind === 'known' ? 60_000 : 0) + QUOTA_AUTO_RESUME_MIN_JITTER_MS);
      await flushAsync();
      expect(submitResume).toHaveBeenCalledTimes(1);
      expect(storedPending()).toMatchObject({ sessionId: 'sA', consumedAt: expect.any(String) });

      const tabB = createQuotaAutoResume({
        enabled: () => true,
        isManagedKimiSession: () => true,
        getUsage: async () =>
          firstKind === 'known'
            ? quotaOk({ limit5h: { usedRatio: 0.1 } })
            : quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
        checkSessionReady: async () => true,
        submitResume,
        random: () => 0,
      });
      expect(tabB.handleTurnFailed('sB', 'tB', QUOTA_403)).toBe(true);
      await flushAsync();
      await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_MIN_JITTER_MS);
      await flushAsync();
      expect(submitResume).toHaveBeenCalledTimes(1);
      expect(tabB.hasPending()).toBe(false);
      tabA.clearAll();
      tabB.clearAll();
      vi.clearAllTimers();
    },
  );

  it('disables arming and restore when Web Locks are unavailable and no custom lock is injected', async () => {
    vi.stubGlobal('navigator', {});
    const resetAt = new Date(BASE_MS + 60_000).toISOString();
    const submitResume = vi.fn(async () => true);
    const getUsage = vi.fn(async () => quotaOk({ limit5h: { usedRatio: 1, resetAt } }));
    const cleanupResume = vi.fn(async () => false);
    const makeUnlockedTab = () =>
      createQuotaAutoResume({
        enabled: () => true,
        isManagedKimiSession: () => true,
        getUsage,
        checkSessionReady: async () => true,
        submitResume,
        cleanupResume,
        random: () => 0,
      });

    const tabA = makeUnlockedTab();
    const tabB = makeUnlockedTab();
    expect(tabA.handleTurnFailed('sA', 'tA', QUOTA_403)).toBe(false);
    expect(tabB.handleTurnFailed('sB', 'tB', QUOTA_403)).toBe(false);
    await flushAsync();
    await vi.advanceTimersByTimeAsync(60_000 + QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    await flushAsync();
    expect(getUsage).not.toHaveBeenCalled();
    expect(submitResume).not.toHaveBeenCalled();
    expect(storedPending()).toBeNull();

    safeSetJson(STORAGE_KEYS.quotaAutoResumePending, {
      sessionId: 'sA',
      failedTurnId: 'tA',
      resetAt,
      updatedAt: BASE_MS,
      failedAt: BASE_MS,
      promptId: stablePromptId('kimi-quota-auto-resume:sA:tA'),
    });
    tabA.restore();
    await flushAsync();
    await vi.advanceTimersByTimeAsync(60_000 + QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    await flushAsync();
    expect(submitResume).not.toHaveBeenCalled();
    expect(cleanupResume).not.toHaveBeenCalled();
    expect(tabA.hasPending()).toBe(false);
  });

  it('retries pre-submit exceptions normally without entering ambiguous dispatch cleanup', async () => {
    const resetAt = new Date(BASE_MS + 60_000).toISOString();
    const confirmSessionResumed = vi.fn(async () => false);
    const cleanupResume = vi.fn(async () => {
      throw new Error('PROMPT_NOT_FOUND');
    });
    let attempts = 0;
    const submitResume = vi.fn(
      async (
        _sid: string,
        _input: { promptId: string },
        options?: { recheckReady?: () => Promise<boolean>; onBeforeSubmit?: () => void },
      ) => {
        attempts += 1;
        if (attempts === 1) {
          throw new Error('transient snapshot error before onBeforeSubmit');
        }
        options?.onBeforeSubmit?.();
        return true;
      },
    );
    const controller = createQuotaAutoResume({
      enabled: () => true,
      isManagedKimiSession: () => true,
      getUsage: async () => quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
      checkSessionReady: async () => true,
      confirmSessionResumed,
      cleanupResume,
      submitResume,
      random: () => 0,
    });

    expect(controller.handleTurnFailed('s1', 't1', QUOTA_403)).toBe(true);
    await flushAsync();
    await vi.advanceTimersByTimeAsync(60_000 + QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    await flushAsync();
    expect(submitResume).toHaveBeenCalledTimes(1);
    expect(confirmSessionResumed).not.toHaveBeenCalled();
    expect(cleanupResume).not.toHaveBeenCalled();
    expect(storedPending()?.dispatchedAt).toBeUndefined();

    await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_RETRY_DELAYS_MS[0]);
    await flushAsync();
    expect(cleanupResume).not.toHaveBeenCalled();
    expect(submitResume).toHaveBeenCalledTimes(2);
    expect(controller.hasPending()).toBe(false);
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed)).not.toBeNull();
  });

  it.each([
    {
      kind: 'known' as const,
      blockedKey: STORAGE_KEYS.quotaAutoResumeConsumed,
      waitAfterResumeMs: QUOTA_AUTO_RESUME_GRACE_MS + 60_000,
    },
    {
      kind: 'null' as const,
      blockedKey: STORAGE_KEYS.quotaAutoResumeNullResetAt,
      waitAfterResumeMs: QUOTA_AUTO_RESUME_NULL_RESET_COOLDOWN_MS + 60_000,
    },
  ])(
    'keeps fallback consumedAt credentials for 24h against delayed $kind admission and promotes once storage recovers',
    async ({ kind, blockedKey, waitAfterResumeMs }) => {
      const resetAtMs = BASE_MS + 60_000;
      const resetAt = new Date(resetAtMs).toISOString();
      let blockWrites = true;
      const baseSetItem = globalThis.localStorage.setItem.bind(globalThis.localStorage);
      vi.spyOn(globalThis.localStorage, 'setItem').mockImplementation((key: string, value: string) => {
        if (blockWrites && key === blockedKey) throw new DOMException('full', 'QuotaExceededError');
        baseSetItem(key, value);
      });
      let releaseLookupB!: (managed: boolean) => void;
      let releaseLookupB2!: (managed: boolean) => void;
      let lookupBCalls = 0;
      let lookupB2Calls = 0;
      const submitResume = vi.fn(async () => true);
      const getUsage = async () => {
        if (kind === 'known' && Date.now() < resetAtMs) {
          return quotaOk({ limit5h: { usedRatio: 1, resetAt } });
        }
        return quotaOk({ limit5h: { usedRatio: 0.1 } });
      };
      const tabA = createQuotaAutoResume({
        enabled: () => true,
        isManagedKimiSession: () => true,
        getUsage,
        checkSessionReady: async () => true,
        submitResume,
        random: () => 0,
      });
      const tabB = createQuotaAutoResume({
        enabled: () => true,
        isManagedKimiSession: () => {
          lookupBCalls += 1;
          return lookupBCalls === 1
            ? new Promise<boolean>((resolve) => {
                releaseLookupB = resolve;
              })
            : true;
        },
        getUsage,
        checkSessionReady: async () => true,
        submitResume,
        random: () => 0,
      });
      const tabB2 = createQuotaAutoResume({
        enabled: () => true,
        isManagedKimiSession: () => {
          lookupB2Calls += 1;
          return lookupB2Calls === 1
            ? new Promise<boolean>((resolve) => {
                releaseLookupB2 = resolve;
              })
            : true;
        },
        getUsage,
        checkSessionReady: async () => true,
        submitResume,
        random: () => 0,
      });

      expect(tabA.handleTurnFailed('sA', 'tA', QUOTA_403)).toBe(true);
      expect(tabB.handleTurnFailed('sB', 'tB', QUOTA_403)).toBe(true);
      expect(tabB2.handleTurnFailed('sB2', 'tB2', QUOTA_403)).toBe(true);
      await flushAsync();

      await vi.advanceTimersByTimeAsync((kind === 'known' ? 60_000 : 0) + QUOTA_AUTO_RESUME_MIN_JITTER_MS);
      await flushAsync();
      expect(submitResume).toHaveBeenCalledTimes(1);
      expect(globalThis.localStorage.getItem(blockedKey)).toBeNull();
      expect(storedPending()).toMatchObject({ sessionId: 'sA', consumedAt: expect.any(String) });

      await vi.advanceTimersByTimeAsync(waitAfterResumeMs);
      releaseLookupB(true);
      await flushAsync();
      await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_MIN_JITTER_MS);
      await flushAsync();
      expect(submitResume).toHaveBeenCalledTimes(1);
      expect(tabB.hasPending()).toBe(false);
      expect(storedPending()).toMatchObject({ sessionId: 'sA', consumedAt: expect.any(String) });

      blockWrites = false;
      releaseLookupB2(true);
      await flushAsync();
      await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_MIN_JITTER_MS);
      await flushAsync();
      expect(submitResume).toHaveBeenCalledTimes(1);
      expect(tabB2.hasPending()).toBe(false);
      expect(globalThis.localStorage.getItem(blockedKey)).not.toBeNull();

      await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_NULL_RESET_COOLDOWN_MS + 60_000);
      expect(tabA.handleTurnFailed('sC', 'tC', QUOTA_403)).toBe(true);
      await flushAsync();
      await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_MIN_JITTER_MS);
      await flushAsync();
      expect(submitResume).toHaveBeenCalledTimes(2);
      expect(submitResume.mock.calls[1]![0]).toBe('sC');

      tabA.clearAll();
      tabB.clearAll();
      tabB2.clearAll();
      vi.clearAllTimers();
    },
  );

  it('expires fallback consumedAt credentials after 24h even while dedicated storage stays full', async () => {
    const baseSetItem = globalThis.localStorage.setItem.bind(globalThis.localStorage);
    vi.spyOn(globalThis.localStorage, 'setItem').mockImplementation((key: string, value: string) => {
      if (key === STORAGE_KEYS.quotaAutoResumeNullResetAt) throw new DOMException('full', 'QuotaExceededError');
      baseSetItem(key, value);
    });
    const submitResume = vi.fn(async () => true);
    const controller = createQuotaAutoResume({
      enabled: () => true,
      isManagedKimiSession: () => true,
      getUsage: async () => quotaOk({ limit5h: { usedRatio: 0.1 } }),
      checkSessionReady: async () => true,
      submitResume,
      random: () => 0,
    });

    expect(controller.handleTurnFailed('sA', 'tA', QUOTA_403)).toBe(true);
    await flushAsync();
    await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    await flushAsync();
    expect(submitResume).toHaveBeenCalledTimes(1);
    expect(storedPending()).toMatchObject({ sessionId: 'sA', consumedAt: expect.any(String) });

    await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_MAX_WAIT_MS + 60_000);
    expect(controller.handleTurnFailed('sB', 'tB', QUOTA_403)).toBe(true);
    await flushAsync();
    await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    await flushAsync();
    expect(submitResume).toHaveBeenCalledTimes(2);
    expect(submitResume.mock.calls[1]![0]).toBe('sB');
  });

  it.each(['isManagedKimiSession', 'captureIdentity'] as const)(
    'does not let a tab finishing %s reclaim a session cancelled by another tab',
    async (suspendedStep) => {
      const resetAt = new Date(BASE_MS + 60_000).toISOString();
      let releaseManagedB!: (managed: boolean) => void;
      let releaseIdentityB!: (identity: string | undefined) => void;
      const submitA = vi.fn(async () => true);
      const submitB = vi.fn(async () => true);
      const settledB = vi.fn();
      const tabA = createQuotaAutoResume({
        enabled: () => true,
        isManagedKimiSession: () => true,
        captureIdentity: async () => 'acct-1',
        getUsage: async () => quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
        checkSessionReady: async () => true,
        submitResume: submitA,
        random: () => 0,
      });
      const tabB = createQuotaAutoResume({
        enabled: () => true,
        isManagedKimiSession: () =>
          suspendedStep === 'isManagedKimiSession'
            ? new Promise<boolean>((resolve) => {
                releaseManagedB = resolve;
              })
            : true,
        captureIdentity: () =>
          suspendedStep === 'captureIdentity'
            ? new Promise<string | undefined>((resolve) => {
                releaseIdentityB = resolve;
              })
            : Promise.resolve('acct-1'),
        getUsage: async () => quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
        checkSessionReady: async () => true,
        submitResume: submitB,
        onAdmissionSettled: settledB,
        random: () => 0,
      });

      expect(tabA.handleTurnFailed('s1', 't1', QUOTA_403)).toBe(true);
      expect(tabB.handleTurnFailed('s1', 't1', QUOTA_403)).toBe(true);
      await flushAsync();
      expect(storedPending()).toMatchObject({ sessionId: 's1', failedTurnId: 't1', resetAt });
      expect(tabB.hasPending()).toBe(false);

      tabA.cancelSession('s1');
      expect(storedPending()).toBeNull();

      if (suspendedStep === 'isManagedKimiSession') releaseManagedB(true);
      else releaseIdentityB('acct-1');
      await flushAsync();
      expect(tabB.hasPending()).toBe(false);
      expect(storedPending()).toBeNull();
      expect(settledB).toHaveBeenCalledWith('s1', 't1', false);

      await vi.advanceTimersByTimeAsync(60_000 + QUOTA_AUTO_RESUME_MIN_JITTER_MS);
      await flushAsync();
      expect(submitA).not.toHaveBeenCalled();
      expect(submitB).not.toHaveBeenCalled();

      expect(tabA.handleTurnFailed('s1', 't2', QUOTA_403)).toBe(true);
      await flushAsync();
      expect(tabA.hasPending()).toBe(true);
      expect(storedPending()).toMatchObject({ sessionId: 's1', failedTurnId: 't2' });
      tabA.clearAll();
      tabB.clearAll();
      vi.clearAllTimers();
    },
  );

  it('rejects an in-flight admission when another tab cancels via clearAll or while waiting for the claim lock', async () => {
    const resetAt = new Date(BASE_MS + 60_000).toISOString();
    let releaseLockB!: () => void;
    const lockEnteredB = new Promise<void>((resolve) => {
      releaseLockB = resolve;
    });
    let resumeLockB!: () => void;
    const lockGateB = new Promise<void>((resolve) => {
      resumeLockB = resolve;
    });
    const submitB = vi.fn(async () => true);
    const tabA = createQuotaAutoResume({
      enabled: () => true,
      isManagedKimiSession: () => true,
      getUsage: async () => quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
      checkSessionReady: async () => true,
      submitResume: async () => true,
      random: () => 0,
    });
    const tabB = createQuotaAutoResume({
      enabled: () => true,
      isManagedKimiSession: () => true,
      getUsage: async () => quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
      checkSessionReady: async () => true,
      submitResume: submitB,
      withLock: async <T>(fn: () => Promise<T>): Promise<T> => {
        releaseLockB();
        await lockGateB;
        return fn();
      },
      random: () => 0,
    });

    expect(tabA.handleTurnFailed('s1', 't1', QUOTA_403)).toBe(true);
    expect(tabB.handleTurnFailed('s1', 't1', QUOTA_403)).toBe(true);
    await lockEnteredB;
    await flushAsync();
    expect(storedPending()).toMatchObject({ sessionId: 's1', failedTurnId: 't1' });

    tabA.clearAll();
    expect(storedPending()).toBeNull();

    resumeLockB();
    await flushAsync();
    expect(tabB.hasPending()).toBe(false);
    expect(storedPending()).toBeNull();

    await vi.advanceTimersByTimeAsync(60_000 + QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    await flushAsync();
    expect(submitB).not.toHaveBeenCalled();
    vi.clearAllTimers();
  });

  it('keeps filtered clearAll scoped to matching sessions while rejecting their in-flight cross-tab admissions', async () => {
    const resetAt = new Date(BASE_MS + 60_000).toISOString();
    let releaseManagedS1!: (managed: boolean) => void;
    let releaseManagedS2!: (managed: boolean) => void;
    const submitS1 = vi.fn(async () => true);
    const submitS2 = vi.fn(async () => true);
    const tabA = createQuotaAutoResume({
      enabled: () => true,
      isManagedKimiSession: () => true,
      getUsage: async () => quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
      checkSessionReady: async () => true,
      submitResume: async () => true,
      random: () => 0,
    });
    let firstS1 = true;
    let firstS2 = true;
    const tabBLocal = createQuotaAutoResume({
      enabled: () => true,
      isManagedKimiSession: () => {
        if (firstS1) {
          firstS1 = false;
          return new Promise<boolean>((resolve) => {
            releaseManagedS1 = resolve;
          });
        }
        return true;
      },
      getUsage: async () => quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
      checkSessionReady: async () => true,
      submitResume: submitS1,
      random: () => 0,
    });
    const tabBSsh = createQuotaAutoResume({
      enabled: () => true,
      isManagedKimiSession: () => {
        if (firstS2) {
          firstS2 = false;
          return new Promise<boolean>((resolve) => {
            releaseManagedS2 = resolve;
          });
        }
        return true;
      },
      getUsage: async () => quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
      checkSessionReady: async () => true,
      submitResume: submitS2,
      random: () => 0,
    });

    expect(tabA.handleTurnFailed('s1', 't1', QUOTA_403)).toBe(true);
    expect(tabBLocal.handleTurnFailed('s1', 't1', QUOTA_403)).toBe(true);
    expect(tabBSsh.handleTurnFailed('ssh:s2', 't2', QUOTA_403)).toBe(true);
    await flushAsync();
    expect(storedPending()).toMatchObject({ sessionId: 's1', failedTurnId: 't1' });

    tabA.clearAll((sid) => !sid.startsWith('ssh:'));
    expect(storedPending()).toBeNull();

    releaseManagedS1(true);
    await flushAsync();
    expect(tabBLocal.hasPending()).toBe(false);
    expect(storedPending()).toBeNull();

    releaseManagedS2(true);
    await flushAsync();
    expect(tabBSsh.hasPending()).toBe(true);
    expect(storedPending()).toMatchObject({ sessionId: 'ssh:s2', failedTurnId: 't2' });

    await vi.advanceTimersByTimeAsync(60_000 + QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    await flushAsync();
    expect(submitS1).not.toHaveBeenCalled();
    expect(submitS2).toHaveBeenCalledTimes(1);
    tabA.clearAll();
    tabBLocal.clearAll();
    tabBSsh.clearAll();
    vi.clearAllTimers();
  });

  it('preserves both cancellations when two tabs cancel different sessions with interleaved storage access', async () => {
    const resetAt = new Date(BASE_MS + 60_000).toISOString();
    let releaseManagedS1!: (managed: boolean) => void;
    let releaseManagedS2!: (managed: boolean) => void;
    let releaseManagedS3!: (managed: boolean) => void;
    const submitS1 = vi.fn(async () => true);
    const submitS2 = vi.fn(async () => true);
    const submitS3 = vi.fn(async () => true);
    const tabCancelS1 = createQuotaAutoResume({
      enabled: () => true,
      isManagedKimiSession: () => true,
      getUsage: async () => quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
      checkSessionReady: async () => true,
      submitResume: async () => true,
      random: () => 0,
    });
    const tabCancelS2 = createQuotaAutoResume({
      enabled: () => true,
      isManagedKimiSession: () => true,
      getUsage: async () => quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
      checkSessionReady: async () => true,
      submitResume: async () => true,
      random: () => 0,
    });
    const tabAdmitS1 = createQuotaAutoResume({
      enabled: () => true,
      isManagedKimiSession: () =>
        new Promise<boolean>((resolve) => {
          releaseManagedS1 = resolve;
        }),
      getUsage: async () => quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
      checkSessionReady: async () => true,
      submitResume: submitS1,
      random: () => 0,
    });
    const tabAdmitS2 = createQuotaAutoResume({
      enabled: () => true,
      isManagedKimiSession: () =>
        new Promise<boolean>((resolve) => {
          releaseManagedS2 = resolve;
        }),
      getUsage: async () => quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
      checkSessionReady: async () => true,
      submitResume: submitS2,
      random: () => 0,
    });
    let firstS3 = true;
    const tabAdmitS3 = createQuotaAutoResume({
      enabled: () => true,
      isManagedKimiSession: () => {
        if (firstS3) {
          firstS3 = false;
          return new Promise<boolean>((resolve) => {
            releaseManagedS3 = resolve;
          });
        }
        return true;
      },
      getUsage: async () => quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
      checkSessionReady: async () => true,
      submitResume: submitS3,
      random: () => 0,
    });

    expect(tabAdmitS1.handleTurnFailed('s1', 't1', QUOTA_403)).toBe(true);
    expect(tabAdmitS2.handleTurnFailed('s2', 't2', QUOTA_403)).toBe(true);
    expect(tabAdmitS3.handleTurnFailed('s3', 't3', QUOTA_403)).toBe(true);
    await flushAsync();

    const baseGetItem = globalThis.localStorage.getItem.bind(globalThis.localStorage);
    let interleaved = false;
    vi.spyOn(globalThis.localStorage, 'getItem').mockImplementation((key: string) => {
      const value = baseGetItem(key);
      if (!interleaved && key.startsWith(STORAGE_KEYS.quotaAutoResumeCancel)) {
        interleaved = true;
        tabCancelS1.cancelSession('s1');
      }
      return value;
    });

    tabCancelS2.cancelSession('s2');
    expect(interleaved).toBe(true);

    releaseManagedS1(true);
    releaseManagedS2(true);
    await flushAsync();
    expect(tabAdmitS1.hasPending()).toBe(false);
    expect(tabAdmitS2.hasPending()).toBe(false);
    expect(storedPending()).toBeNull();

    releaseManagedS3(true);
    await flushAsync();
    expect(tabAdmitS3.hasPending()).toBe(true);
    expect(storedPending()).toMatchObject({ sessionId: 's3', failedTurnId: 't3' });

    await vi.advanceTimersByTimeAsync(60_000 + QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    await flushAsync();
    expect(submitS1).not.toHaveBeenCalled();
    expect(submitS2).not.toHaveBeenCalled();
    expect(submitS3).toHaveBeenCalledTimes(1);

    tabCancelS1.clearAll();
    tabCancelS2.clearAll();
    tabAdmitS3.clearAll();
    vi.clearAllTimers();
  });

  it('preserves concurrent cancellations across storage-full fallback and global clearAll', async () => {
    const resetAt = new Date(BASE_MS + 60_000).toISOString();
    let releaseManagedS1!: (managed: boolean) => void;
    let releaseManagedS2!: (managed: boolean) => void;
    const submitS1 = vi.fn(async () => true);
    const submitS2 = vi.fn(async () => true);
    const tabCancelS1 = createQuotaAutoResume({
      enabled: () => true,
      isManagedKimiSession: () => true,
      getUsage: async () => quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
      checkSessionReady: async () => true,
      submitResume: async () => true,
      random: () => 0,
    });
    const tabCancelS2 = createQuotaAutoResume({
      enabled: () => true,
      isManagedKimiSession: () => true,
      getUsage: async () => quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
      checkSessionReady: async () => true,
      submitResume: async () => true,
      random: () => 0,
    });
    const tabAdmitS1 = createQuotaAutoResume({
      enabled: () => true,
      isManagedKimiSession: () =>
        new Promise<boolean>((resolve) => {
          releaseManagedS1 = resolve;
        }),
      getUsage: async () => quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
      checkSessionReady: async () => true,
      submitResume: submitS1,
      random: () => 0,
    });
    const tabAdmitS2 = createQuotaAutoResume({
      enabled: () => true,
      isManagedKimiSession: () =>
        new Promise<boolean>((resolve) => {
          releaseManagedS2 = resolve;
        }),
      getUsage: async () => quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
      checkSessionReady: async () => true,
      submitResume: submitS2,
      random: () => 0,
    });

    expect(tabAdmitS1.handleTurnFailed('s1', 't1', QUOTA_403)).toBe(true);
    expect(tabAdmitS2.handleTurnFailed('s2', 't2', QUOTA_403)).toBe(true);
    await flushAsync();

    const baseSetItem = globalThis.localStorage.setItem.bind(globalThis.localStorage);
    const baseGetItem = globalThis.localStorage.getItem.bind(globalThis.localStorage);
    let interleavedFallback = false;
    vi.spyOn(globalThis.localStorage, 'setItem').mockImplementation((key: string, value: string) => {
      if (key.startsWith(`${STORAGE_KEYS.quotaAutoResumeCancel}.s.`)) {
        throw new DOMException('full', 'QuotaExceededError');
      }
      baseSetItem(key, value);
    });
    vi.spyOn(globalThis.localStorage, 'getItem').mockImplementation((key: string) => {
      const value = baseGetItem(key);
      if (!interleavedFallback && key === STORAGE_KEYS.quotaAutoResumeCancel) {
        interleavedFallback = true;
        tabCancelS1.cancelSession('s1');
      }
      return value;
    });

    tabCancelS2.cancelSession('s2');
    expect(interleavedFallback).toBe(true);

    releaseManagedS1(true);
    releaseManagedS2(true);
    await flushAsync();
    expect(tabAdmitS1.hasPending()).toBe(false);
    expect(tabAdmitS2.hasPending()).toBe(false);
    expect(storedPending()).toBeNull();

    await vi.advanceTimersByTimeAsync(60_000 + QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    await flushAsync();
    expect(submitS1).not.toHaveBeenCalled();
    expect(submitS2).not.toHaveBeenCalled();

    tabCancelS1.clearAll();
    tabCancelS2.clearAll();
    vi.clearAllTimers();
  });

  it('prunes excess per-session cancel keys under lock while fencing in-flight admissions', async () => {
    const resetAt = new Date(BASE_MS + 60_000).toISOString();
    let releaseManagedS0!: (managed: boolean) => void;
    const submitS0 = vi.fn(async () => true);
    const tabCancel = createQuotaAutoResume({
      enabled: () => true,
      isManagedKimiSession: () => true,
      getUsage: async () => quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
      checkSessionReady: async () => true,
      submitResume: async () => true,
      random: () => 0,
    });
    const tabAdmitS0 = createQuotaAutoResume({
      enabled: () => true,
      isManagedKimiSession: () =>
        new Promise<boolean>((resolve) => {
          releaseManagedS0 = resolve;
        }),
      getUsage: async () => quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
      checkSessionReady: async () => true,
      submitResume: submitS0,
      random: () => 0,
    });

    expect(tabAdmitS0.handleTurnFailed('s0', 't0', QUOTA_403)).toBe(true);
    await flushAsync();

    tabCancel.cancelSession('s0');
    for (let i = 1; i <= 70; i += 1) {
      vi.advanceTimersByTime(10);
      tabCancel.cancelSession(`s-other-${i}`);
    }
    await flushAsync();

    let sessionCancelKeys = 0;
    for (let i = 0; i < globalThis.localStorage.length; i += 1) {
      const key = globalThis.localStorage.key(i);
      if (key !== null && key.startsWith(`${STORAGE_KEYS.quotaAutoResumeCancel}.s.`)) {
        sessionCancelKeys += 1;
      }
    }
    expect(sessionCancelKeys).toBe(64);

    releaseManagedS0(true);
    await flushAsync();
    expect(tabAdmitS0.hasPending()).toBe(false);
    expect(storedPending()).toBeNull();
    expect(submitS0).not.toHaveBeenCalled();

    tabCancel.clearAll();
    vi.clearAllTimers();
  });

  it('blocks a late quota turn.ended delivered after user stop and still allows a subsequent turn', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const h = await bootClient({ enabled: true, usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }) });
    h.startLiveTurn('s1', 't1');
    await flushAsync();

    const endedAt = new Date(BASE_MS + 1_000).toISOString();
    vi.setSystemTime(BASE_MS + 2_000);
    await expect(h.client.abortCurrentPrompt()).resolves.toBe(true);
    await flushAsync();

    vi.setSystemTime(BASE_MS + 3_000);
    h.failLiveTurn('s1', 't1', QUOTA_403, endedAt);
    await flushAsync();
    expect(h.storage.get(STORAGE_KEYS.quotaAutoResumePending)).toBeUndefined();

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    await flushAsync();
    expect(h.submitPrompt).not.toHaveBeenCalled();

    const nextResetAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    h.getUsage.mockResolvedValue(quotaOk({ limit5h: { usedRatio: 1, resetAt: nextResetAt } }));
    h.startLiveTurn('s1', 't2');
    await flushAsync();
    h.failLiveTurn('s1', 't2', QUOTA_403, new Date(Date.now()).toISOString());
    await flushAsync();
    expect(h.storage.get(STORAGE_KEYS.quotaAutoResumePending)).toBeDefined();

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    await flushAsync();
    expect(h.submitPrompt).toHaveBeenCalledTimes(1);
  });

  it('rejects late handleTurnFailed after cross-tab or timestamp-prior cancelSession', async () => {
    const resetAt = new Date(BASE_MS + 60_000).toISOString();
    const submitA = vi.fn(async () => true);
    const tabA = createQuotaAutoResume({
      enabled: () => true,
      isManagedKimiSession: () => true,
      getUsage: async () => quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
      checkSessionReady: async () => true,
      submitResume: submitA,
      random: () => 0,
    });
    const tabB = createQuotaAutoResume({
      enabled: () => true,
      isManagedKimiSession: () => true,
      getUsage: async () => quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
      checkSessionReady: async () => true,
      submitResume: async () => true,
      random: () => 0,
    });

    tabA.observeTurnRunning('s1', 't1');
    tabB.cancelSession('s1');
    expect(tabA.handleTurnFailed('s1', 't1', QUOTA_403)).toBe(false);
    await flushAsync();
    expect(tabA.hasPending()).toBe(false);
    expect(storedPending()).toBeNull();

    const directEndedAt = new Date(BASE_MS + 1_000).toISOString();
    vi.setSystemTime(BASE_MS + 2_000);
    tabB.cancelSession('s2');
    vi.setSystemTime(BASE_MS + 3_000);
    expect(tabA.handleTurnFailed('s2', 't2', QUOTA_403, directEndedAt)).toBe(false);
    await flushAsync();
    expect(tabA.hasPending()).toBe(false);
    expect(storedPending()).toBeNull();
    expect(submitA).not.toHaveBeenCalled();

    tabA.clearAll();
    tabB.clearAll();
    vi.clearAllTimers();
  });

  it('waits for the active dispatch lock when an enabled tab restores a dispatched reservation', async () => {
    const resetAt = new Date(BASE_MS + 60_000).toISOString();
    let releaseSubmit!: () => void;
    let submitStarted!: () => void;
    const submitStartedPromise = new Promise<void>((resolve) => {
      submitStarted = resolve;
    });
    const submitGate = new Promise<void>((resolve) => {
      releaseSubmit = resolve;
    });
    const submitA = vi.fn(async (_sid, _input, opts) => {
      opts?.onBeforeSubmit?.();
      submitStarted();
      await submitGate;
      return true;
    });
    const cleanupA = vi.fn(async () => false);
    const cleanupB = vi.fn(async () => false);
    const giveUpA = vi.fn();
    const giveUpB = vi.fn();

    const tabA = createQuotaAutoResume({
      enabled: () => true,
      isManagedKimiSession: () => true,
      getUsage: async () => quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
      checkSessionReady: async () => true,
      confirmSessionResumed: async () => false,
      submitResume: submitA,
      cleanupResume: cleanupA,
      onGiveUp: giveUpA,
      random: () => 0,
    });
    const tabB = createQuotaAutoResume({
      enabled: () => true,
      isManagedKimiSession: () => true,
      getUsage: async () => quotaOk({ limit5h: { usedRatio: 0.1, resetAt } }),
      checkSessionReady: async () => true,
      confirmSessionResumed: async () => false,
      submitResume: vi.fn(async () => true),
      cleanupResume: cleanupB,
      onGiveUp: giveUpB,
      random: () => 0,
    });

    expect(tabA.handleTurnFailed('s1', 't1', QUOTA_403)).toBe(true);
    await flushAsync();

    await vi.advanceTimersByTimeAsync(60_000 + QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    await submitStartedPromise;
    expect(storedPending()?.dispatchedAt).toBeDefined();

    tabB.restore();
    await flushAsync();
    expect(cleanupB).not.toHaveBeenCalled();
    expect(storedPending()?.dispatchedAt).toBeDefined();

    releaseSubmit();
    await flushAsync();
    expect(submitA).toHaveBeenCalledTimes(1);
    expect(cleanupA).not.toHaveBeenCalled();
    expect(cleanupB).not.toHaveBeenCalled();
    expect(giveUpA).not.toHaveBeenCalled();
    expect(giveUpB).not.toHaveBeenCalled();
    expect(storedPending()).toBeNull();
    expect(globalThis.localStorage.getItem(STORAGE_KEYS.quotaAutoResumeConsumed)).not.toBeNull();

    tabA.clearAll();
    tabB.clearAll();
    vi.clearAllTimers();
  });

  it('preserves turn cancel snapshots across two windows observing the same normal turn start or non-initial page', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const shared = new Map<string, string>();
    const winB = await bootClient({
      enabled: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
      storage: shared,
    });
    const winA = await bootClient({
      enabled: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
      storage: shared,
    });

    winA.startLiveTurn('s1', 't-same-start');
    await flushAsync();
    winB.startLiveTurn('s1', 't-same-start');
    await flushAsync();

    winA.failLiveTurn('s1', 't-same-start', QUOTA_403);
    await flushAsync();
    expect(shared.has(STORAGE_KEYS.quotaAutoResumePending)).toBe(true);

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    await flushAsync();
    expect(winA.submitPrompt).toHaveBeenCalledTimes(1);
    expect(winB.submitPrompt).not.toHaveBeenCalled();

    const nextResetAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    winA.getUsage.mockResolvedValue(quotaOk({ limit5h: { usedRatio: 1, resetAt: nextResetAt } }));
    winA.startLiveTurn('s1', 't-same-page');
    await flushAsync();
    winB.pushTurnsPage('s1', [
      {
        turn_id: 't-same-page',
        ordinal: 1,
        kind: 'agent',
        status: 'running',
        started_at: new Date(Date.now()).toISOString(),
        steps: [],
      },
    ]);
    await flushAsync();

    winA.failLiveTurn('s1', 't-same-page', QUOTA_403);
    await flushAsync();
    expect(shared.has(STORAGE_KEYS.quotaAutoResumePending)).toBe(true);

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    await flushAsync();
    expect(winA.submitPrompt).toHaveBeenCalledTimes(2);
    expect(winB.submitPrompt).not.toHaveBeenCalled();
  });

  it('fences prior turns across tabs with cancelOtherTurns without invalidating the active turn or erasing explicit stops', async () => {
    const resetAt = new Date(BASE_MS + 60_000).toISOString();
    let releaseManagedT0!: (managed: boolean) => void;
    const submitA = vi.fn(async () => true);
    const submitB = vi.fn(async () => true);
    const submitC = vi.fn(async () => true);
    const tabA = createQuotaAutoResume({
      enabled: () => true,
      isManagedKimiSession: () => true,
      getUsage: async () => quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
      checkSessionReady: async () => true,
      submitResume: submitA,
      random: () => 0,
    });
    const tabB = createQuotaAutoResume({
      enabled: () => true,
      isManagedKimiSession: () => true,
      getUsage: async () => quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
      checkSessionReady: async () => true,
      submitResume: submitB,
      random: () => 0,
    });
    const tabC = createQuotaAutoResume({
      enabled: () => true,
      isManagedKimiSession: () =>
        new Promise<boolean>((resolve) => {
          releaseManagedT0 = resolve;
        }),
      getUsage: async () => quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
      checkSessionReady: async () => true,
      submitResume: submitC,
      random: () => 0,
    });

    tabB.cancelOtherTurns('s1', 't0', 0);
    tabB.observeTurnRunning('s1', 't0');
    expect(tabB.handleTurnFailed('s1', 't0', QUOTA_403)).toBe(true);
    await flushAsync();
    expect(tabB.hasPending()).toBe(true);
    expect(storedPending()?.failedTurnId).toBe('t0');

    tabC.observeTurnRunning('s1', 't0-inflight');
    expect(tabC.handleTurnFailed('s1', 't0-inflight', QUOTA_403)).toBe(true);
    await flushAsync();

    tabA.cancelOtherTurns('s1', 't1', 1);
    tabA.observeTurnRunning('s1', 't1');
    expect(storedPending()).toBeNull();

    releaseManagedT0(true);
    await flushAsync();
    expect(tabC.hasPending()).toBe(false);
    expect(storedPending()).toBeNull();

    tabB.cancelOtherTurns('s1', 't1', 1);
    tabB.observeTurnRunning('s1', 't1');
    expect(tabB.hasPending()).toBe(false);

    tabB.cancelOtherTurns('s1', 't0', 0);

    expect(tabA.handleTurnFailed('s1', 't1', QUOTA_403)).toBe(true);
    await flushAsync();
    expect(storedPending()?.failedTurnId).toBe('t1');

    await vi.advanceTimersByTimeAsync(60_000 + QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    await flushAsync();
    expect(submitA).toHaveBeenCalledTimes(1);
    expect(submitB).not.toHaveBeenCalled();
    expect(submitC).not.toHaveBeenCalled();

    tabA.cancelOtherTurns('s2', 't2', 0);
    tabA.observeTurnRunning('s2', 't2');
    tabB.cancelSession('s2');
    tabB.cancelOtherTurns('s2', 't2', 0);
    expect(tabA.handleTurnFailed('s2', 't2', QUOTA_403)).toBe(false);
    await flushAsync();
    expect(storedPending()).toBeNull();

    tabA.clearAll();
    tabB.clearAll();
    tabC.clearAll();
    vi.clearAllTimers();
  });

  it('does not let interleaved cancelOtherTurns overwrite another window explicit cancel or admit the stopped turn', async () => {
    const resetAt = new Date(BASE_MS + 60_000).toISOString();
    const submitA = vi.fn(async () => true);
    const submitB = vi.fn(async () => true);
    const tabA = createQuotaAutoResume({
      enabled: () => true,
      isManagedKimiSession: () => true,
      getUsage: async () => quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
      checkSessionReady: async () => true,
      submitResume: submitA,
      random: () => 0,
    });
    const tabB = createQuotaAutoResume({
      enabled: () => true,
      isManagedKimiSession: () => true,
      getUsage: async () => quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
      checkSessionReady: async () => true,
      submitResume: submitB,
      random: () => 0,
    });

    const originalSetItem = globalThis.localStorage.setItem.bind(globalThis.localStorage);
    let interleaved = false;
    const setItemSpy = vi.spyOn(globalThis.localStorage, 'setItem').mockImplementation((key: string, value: string) => {
      if (!interleaved && key === `${STORAGE_KEYS.quotaAutoResumeCancel}.t.s1`) {
        interleaved = true;
        tabB.cancelOtherTurns('s1', 't1', 0);
        tabB.observeTurnRunning('s1', 't1');
        tabB.cancelSession('s1');
      }
      originalSetItem(key, value);
    });
    try {
      tabA.cancelOtherTurns('s1', 't1', 0);
      await flushAsync();
    } finally {
      setItemSpy.mockRestore();
    }
    expect(interleaved).toBe(true);
    expect(globalThis.localStorage.getItem(`${STORAGE_KEYS.quotaAutoResumeCancel}.s.s1`)).not.toBeNull();

    tabA.observeTurnRunning('s1', 't1');
    expect(tabA.handleTurnFailed('s1', 't1', QUOTA_403)).toBe(false);
    await flushAsync();
    expect(storedPending()).toBeNull();

    await vi.advanceTimersByTimeAsync(60_000 + QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    await flushAsync();
    expect(submitA).not.toHaveBeenCalled();
    expect(submitB).not.toHaveBeenCalled();

    const nextResetAt = new Date(Date.now() + 60_000).toISOString();
    const tabNext = createQuotaAutoResume({
      enabled: () => true,
      isManagedKimiSession: () => true,
      getUsage: async () => quotaOk({ limit5h: { usedRatio: 1, resetAt: nextResetAt } }),
      checkSessionReady: async () => true,
      submitResume: submitA,
      random: () => 0,
    });
    tabNext.cancelOtherTurns('s1', 't2', 1);
    tabNext.observeTurnRunning('s1', 't2');
    expect(tabNext.handleTurnFailed('s1', 't2', QUOTA_403)).toBe(true);
    await flushAsync();
    expect(storedPending()?.failedTurnId).toBe('t2');

    await vi.advanceTimersByTimeAsync(60_000 + QUOTA_AUTO_RESUME_MIN_JITTER_MS);
    await flushAsync();
    expect(submitA).toHaveBeenCalledTimes(1);

    tabA.clearAll();
    tabB.clearAll();
    tabNext.clearAll();
    vi.clearAllTimers();
  });

  it('waits for live opener before classifying another window turn so blocked auto-resume still retries and normal user turns still cancel', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const shared = new Map<string, string>();
    const winB = await bootClient({
      enabled: true,
      managedAuth: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
      storage: shared,
    });
    const winA = await bootClient({
      enabled: true,
      managedAuth: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
      storage: shared,
    });

    const firstPromptId = stablePromptId('kimi-quota-auto-resume:s1:t-live-blocked');
    let blockedTurnPresent = false;
    winA.abortPrompt.mockRejectedValue(new DaemonApiError({ code: 40402, msg: 'prompt not found', requestId: 'r40402' }));
    winA.submitPrompt.mockImplementationOnce(async () => {
      blockedTurnPresent = true;
      const blockedHeader: ConversationTurnHeader = {
        turn_id: 't-blocked-auto-live',
        ordinal: 1,
        kind: 'agent',
        status: 'ended',
        outcome: 'failed',
        end_reason: 'blocked',
        started_at: new Date(Date.now()).toISOString(),
        ended_at: new Date(Date.now() + 50).toISOString(),
        steps: [],
      };
      winB.emitConversation('s1', { type: 'turn.started', turn: blockedHeader });
      winB.emitConversation('s1', {
        type: 'item.ended',
        turn_id: 't-blocked-auto-live',
        item: openerItem(firstPromptId, { kimi_quota_auto_resume: { turnId: 't-live-blocked', resetAt } }),
      });
      winB.emitConversation('s1', { type: 'turn.ended', turn: blockedHeader });
      throw new Error('network offline');
    });
    const baseGetAgentTurns = winA.getAgentTurns.getMockImplementation()!;
    winA.getAgentTurns.mockImplementation(async (sid: string) => {
      const base = await baseGetAgentTurns(sid);
      if (sid !== 's1' || !blockedTurnPresent) return base;
      return {
        turns: [
          ...base.turns,
          {
            turn_id: 't-blocked-auto-live',
            ordinal: base.turns.length,
            kind: 'agent',
            status: 'ended',
            outcome: 'failed',
            end_reason: 'blocked',
            started_at: new Date(BASE_MS + 60 * 60 * 1000 + 15_000).toISOString(),
            ended_at: new Date(BASE_MS + 60 * 60 * 1000 + 15_050).toISOString(),
            steps: [],
            items: [openerItem(firstPromptId, { kimi_quota_auto_resume: { turnId: 't-live-blocked', resetAt } })],
          },
        ],
        has_more: false,
      };
    });

    winA.startLiveTurn('s1', 't-live-blocked');
    winA.failLiveTurn('s1', 't-live-blocked', QUOTA_403);
    await flushAsync();
    expect(shared.has(STORAGE_KEYS.quotaAutoResumePending)).toBe(true);

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 15_000);
    await flushAsync();
    expect(winA.submitPrompt).toHaveBeenCalledTimes(1);
    expect(shared.has(STORAGE_KEYS.quotaAutoResumePending)).toBe(true);
    expect(shared.has(STORAGE_KEYS.quotaAutoResumeConsumed)).toBe(false);

    await vi.advanceTimersByTimeAsync(QUOTA_AUTO_RESUME_RETRY_DELAYS_MS[0]);
    await flushAsync();
    expect(winA.submitPrompt).toHaveBeenCalledTimes(2);
    expect(winA.submitPrompt.mock.calls[1]![1].promptId).not.toBe(firstPromptId);
    expect(shared.has(STORAGE_KEYS.quotaAutoResumeConsumed)).toBe(true);
    expect(shared.has(STORAGE_KEYS.quotaAutoResumePending)).toBe(false);

    const nextResetAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    winA.getUsage.mockResolvedValue(quotaOk({ limit5h: { usedRatio: 1, resetAt: nextResetAt } }));
    winA.startLiveTurn('s1', 't-cancel-on-opener');
    winA.failLiveTurn('s1', 't-cancel-on-opener', QUOTA_403);
    await flushAsync();
    expect(shared.has(STORAGE_KEYS.quotaAutoResumePending)).toBe(true);

    winB.emitConversation('s1', {
      type: 'turn.started',
      turn: {
        turn_id: 't-user-next',
        ordinal: 3,
        kind: 'agent',
        status: 'running',
        started_at: new Date(Date.now()).toISOString(),
        steps: [],
      },
    });
    expect(shared.has(STORAGE_KEYS.quotaAutoResumePending)).toBe(true);

    winB.emitConversation('s1', {
      type: 'item.started',
      turn_id: 't-user-next',
      item: openerItem('msg_user_next_0000000000000001'),
    });
    expect(shared.has(STORAGE_KEYS.quotaAutoResumePending)).toBe(false);
  });

  it('does not re-trigger observed session eviction on its own fence key or reject later new sessions', async () => {
    let clock = BASE_MS;
    const submitResume = vi.fn(async () => true);
    const ctrl = createQuotaAutoResume({
      enabled: () => true,
      isManagedKimiSession: () => true,
      getUsage: async () => quotaOk({ limit5h: { usedRatio: 1, resetAt: new Date(clock + 60_000).toISOString() } }),
      checkSessionReady: async () => true,
      submitResume,
      now: () => clock,
      random: () => 0,
    });

    ctrl.cancelOtherTurns('s-old', 't-old', 0);
    await flushAsync();
    expect(globalThis.localStorage.getItem(`${STORAGE_KEYS.quotaAutoResumeCancel}.t.s-old`)).not.toBeNull();

    clock += QUOTA_AUTO_RESUME_MAX_WAIT_MS + 60_000;
    ctrl.cancelOtherTurns('s-trigger', 't-trigger', 0);
    await flushAsync();
    expect(globalThis.localStorage.getItem(`${STORAGE_KEYS.quotaAutoResumeCancel}.t.s-old`)).toBeNull();

    ctrl.observeTurnRunning('s-fresh-1', 't-fresh-1');
    ctrl.cancelOtherTurns('s-fresh-1', 't-fresh-1', 0);
    await flushAsync();
    expect(ctrl.handleTurnFailed('s-fresh-1', 't-fresh-1', QUOTA_403)).toBe(true);
    await flushAsync();
    expect(storedPending()?.sessionId).toBe('s-fresh-1');
    expect(storedPending()?.failedTurnId).toBe('t-fresh-1');

    ctrl.cancelSession('s-fresh-1');
    ctrl.observeTurnRunning('s-fresh-2', 't-fresh-2');
    ctrl.cancelOtherTurns('s-fresh-2', 't-fresh-2', 0);
    await flushAsync();
    expect(ctrl.handleTurnFailed('s-fresh-2', 't-fresh-2', QUOTA_403)).toBe(true);
    await flushAsync();
    expect(storedPending()?.sessionId).toBe('s-fresh-2');
    expect(storedPending()?.failedTurnId).toBe('t-fresh-2');

    ctrl.clearAll();
    vi.clearAllTimers();
  });

  it('invalidates cached observed ordinals when another window explicitly cancels a session after undo', async () => {
    const resetAt = new Date(BASE_MS + 60_000).toISOString();
    const makeTab = () =>
      createQuotaAutoResume({
        enabled: () => true,
        isManagedKimiSession: () => true,
        getUsage: async () => quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
        checkSessionReady: async () => true,
        submitResume: vi.fn(async () => true),
        random: () => 0,
      });
    const tabA = makeTab();
    const tabB = makeTab();

    tabA.cancelOtherTurns('s1', 't10', 10);
    tabB.cancelSession('s1');

    tabA.observeTurnRunning('s1', 't5');
    tabA.cancelOtherTurns('s1', 't5', 5);
    expect(tabA.handleTurnFailed('s1', 't5', QUOTA_403)).toBe(true);
    await flushAsync();
    expect(storedPending()?.failedTurnId).toBe('t5');

    tabA.observeTurnRunning('s1', 't6');
    tabA.cancelOtherTurns('s1', 't6', 6);
    expect(storedPending()).toBeNull();
    expect(tabA.handleTurnFailed('s1', 't6', QUOTA_403)).toBe(true);
    await flushAsync();
    expect(storedPending()?.failedTurnId).toBe('t6');
    tabA.cancelSession('s1');

    tabA.cancelOtherTurns('s2', 'u10', 10);
    tabB.cancelSession('s2');
    tabB.observeTurnRunning('s2', 'u5');
    tabB.cancelOtherTurns('s2', 'u5', 5);
    expect(tabB.handleTurnFailed('s2', 'u5', QUOTA_403)).toBe(true);
    await flushAsync();
    expect(storedPending()?.failedTurnId).toBe('u5');

    tabA.observeTurnRunning('s2', 'u6');
    tabA.cancelOtherTurns('s2', 'u6', 6);
    expect(storedPending()).toBeNull();
    expect(tabA.handleTurnFailed('s2', 'u6', QUOTA_403)).toBe(true);
    await flushAsync();
    expect(storedPending()?.failedTurnId).toBe('u6');

    tabA.clearAll();
    tabB.clearAll();
    vi.clearAllTimers();
  });

  it('keeps retained running turns eligible across shared controllers when pruning exceeds the 64-session bound while rejecting evicted records', async () => {
    const resetAt = new Date(BASE_MS + 60_000).toISOString();
    const makeTab = () =>
      createQuotaAutoResume({
        enabled: () => true,
        isManagedKimiSession: () => true,
        getUsage: async () => quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
        checkSessionReady: async () => true,
        submitResume: vi.fn(async () => true),
        now: () => BASE_MS,
        random: () => 0,
      });
    const tabA = makeTab();
    const tabB = makeTab();

    for (let i = 0; i < 64; i += 1) {
      tabA.cancelOtherTurns(`s-cap-${i}`, `t-cap-${i}`, 0);
    }
    await flushAsync();
    expect(globalThis.localStorage.getItem(`${STORAGE_KEYS.quotaAutoResumeCancel}.t.s-cap-0`)).not.toBeNull();

    tabA.observeTurnRunning('s-new-1', 't-new-1');
    tabB.observeTurnRunning('s-new-1', 't-new-1');
    tabA.cancelOtherTurns('s-new-1', 't-new-1', 0);
    await flushAsync();
    tabB.cancelOtherTurns('s-new-1', 't-new-1', 0);
    expect(globalThis.localStorage.getItem(`${STORAGE_KEYS.quotaAutoResumeCancel}.t.s-cap-0`)).toBeNull();
    expect(globalThis.localStorage.getItem(`${STORAGE_KEYS.quotaAutoResumeCancel}.t.s-new-1`)).not.toBeNull();
    expect(tabB.handleTurnFailed('s-new-1', 't-new-1', QUOTA_403)).toBe(true);
    await flushAsync();
    expect(storedPending()?.sessionId).toBe('s-new-1');
    expect(storedPending()?.failedTurnId).toBe('t-new-1');
    tabA.cancelSession('s-new-1');

    tabA.observeTurnRunning('s-new-2', 't-new-2');
    tabB.observeTurnRunning('s-new-2', 't-new-2');
    tabA.cancelOtherTurns('s-new-2', 't-new-2', 0);
    await flushAsync();
    expect(globalThis.localStorage.getItem(`${STORAGE_KEYS.quotaAutoResumeCancel}.t.s-new-2`)).not.toBeNull();
    expect(tabA.handleTurnFailed('s-new-2', 't-new-2', QUOTA_403)).toBe(true);
    await flushAsync();
    expect(storedPending()?.sessionId).toBe('s-new-2');
    expect(storedPending()?.failedTurnId).toBe('t-new-2');
    tabA.cancelSession('s-new-2');

    tabA.observeTurnRunning('s-evict-target', 't-stale');
    tabB.cancelOtherTurns('s-evict-target', 't-newer', 1);
    for (let i = 0; i < 64; i += 1) {
      tabB.cancelOtherTurns(`s-push-${i}`, `t-push-${i}`, 0);
    }
    await flushAsync();
    expect(globalThis.localStorage.getItem(`${STORAGE_KEYS.quotaAutoResumeCancel}.t.s-evict-target`)).toBeNull();

    tabA.cancelOtherTurns('s-evict-target', 't-stale', 0);
    await flushAsync();
    expect(globalThis.localStorage.getItem(`${STORAGE_KEYS.quotaAutoResumeCancel}.t.s-evict-target`)).not.toBeNull();
    expect(tabA.handleTurnFailed('s-evict-target', 't-stale', QUOTA_403)).toBe(false);
    await flushAsync();
    expect(storedPending()).toBeNull();

    tabA.clearAll();
    tabB.clearAll();
    vi.clearAllTimers();
  });

  it('preserves live turns in both windows when unrelated expired or capacity pruning runs between turn start and opener', async () => {
    let clock = BASE_MS;
    const makeTab = () =>
      createQuotaAutoResume({
        enabled: () => true,
        isManagedKimiSession: () => true,
        getUsage: async () => quotaOk({ limit5h: { usedRatio: 1, resetAt: new Date(clock + 60_000).toISOString() } }),
        checkSessionReady: async () => true,
        submitResume: vi.fn(async () => true),
        now: () => clock,
        random: () => 0,
      });
    const tabA = makeTab();
    const tabB = makeTab();
    const tabOther = makeTab();

    tabOther.cancelOtherTurns('s-expired', 't-expired', 0);
    await flushAsync();
    expect(globalThis.localStorage.getItem(`${STORAGE_KEYS.quotaAutoResumeCancel}.t.s-expired`)).not.toBeNull();
    clock += QUOTA_AUTO_RESUME_MAX_WAIT_MS + 60_000;

    tabA.observeTurnRunning('s-live-exp', 't-live-exp');
    tabB.observeTurnRunning('s-live-exp', 't-live-exp');
    tabOther.cancelOtherTurns('s-pruner', 't-pruner', 0);
    await flushAsync();
    expect(globalThis.localStorage.getItem(`${STORAGE_KEYS.quotaAutoResumeCancel}.t.s-expired`)).toBeNull();

    tabA.cancelOtherTurns('s-live-exp', 't-live-exp', 0);
    tabB.cancelOtherTurns('s-live-exp', 't-live-exp', 0);
    expect(tabB.handleTurnFailed('s-live-exp', 't-live-exp', QUOTA_403)).toBe(true);
    await flushAsync();
    expect(storedPending()?.sessionId).toBe('s-live-exp');
    expect(storedPending()?.failedTurnId).toBe('t-live-exp');
    tabA.cancelSession('s-live-exp');

    tabA.cancelOtherTurns('s-stale-self', 't-old-self', 0);
    await flushAsync();
    clock += QUOTA_AUTO_RESUME_MAX_WAIT_MS + 60_000;
    tabA.observeTurnRunning('s-stale-self', 't-fresh-self');
    tabB.observeTurnRunning('s-stale-self', 't-fresh-self');
    tabOther.cancelOtherTurns('s-pruner-2', 't-pruner-2', 0);
    await flushAsync();
    expect(globalThis.localStorage.getItem(`${STORAGE_KEYS.quotaAutoResumeCancel}.t.s-stale-self`)).not.toBeNull();
    tabA.cancelOtherTurns('s-stale-self', 't-fresh-self', 1);
    expect(tabA.handleTurnFailed('s-stale-self', 't-fresh-self', QUOTA_403)).toBe(true);
    await flushAsync();
    expect(storedPending()?.sessionId).toBe('s-stale-self');
    expect(storedPending()?.failedTurnId).toBe('t-fresh-self');
    tabA.cancelSession('s-stale-self');

    for (let i = 0; i < 64; i += 1) {
      tabOther.cancelOtherTurns(`s-fill-${i}`, `t-fill-${i}`, 0);
    }
    await flushAsync();

    tabA.observeTurnRunning('s-live-cap', 't-live-cap');
    tabB.observeTurnRunning('s-live-cap', 't-live-cap');
    tabOther.cancelOtherTurns('s-fill-extra', 't-fill-extra', 0);
    await flushAsync();

    tabA.cancelOtherTurns('s-live-cap', 't-live-cap', 0);
    tabB.cancelOtherTurns('s-live-cap', 't-live-cap', 0);
    expect(tabA.handleTurnFailed('s-live-cap', 't-live-cap', QUOTA_403)).toBe(true);
    await flushAsync();
    expect(storedPending()?.sessionId).toBe('s-live-cap');
    expect(storedPending()?.failedTurnId).toBe('t-live-cap');
    tabA.cancelSession('s-live-cap');

    tabB.cancelOtherTurns('s-exp-stop', 't-already-stopped', 0);
    tabB.cancelSession('s-exp-stop');
    tabA.observeTurnRunning('s-exp-stop', 't-already-stopped');
    clock += QUOTA_AUTO_RESUME_MAX_WAIT_MS + 60_000;
    tabOther.cancelOtherTurns('s-pruner-3', 't-pruner-3', 0);
    await flushAsync();
    expect(globalThis.localStorage.getItem(`${STORAGE_KEYS.quotaAutoResumeCancel}.s.s-exp-stop`)).toBeNull();
    expect(tabA.handleTurnFailed('s-exp-stop', 't-already-stopped', QUOTA_403)).toBe(false);
    await flushAsync();
    expect(storedPending()).toBeNull();

    tabA.clearAll();
    tabB.clearAll();
    tabOther.clearAll();
    vi.clearAllTimers();
  });

  it('serializes observed session fence initialization across concurrent windows so neither overwrites the winning generation', async () => {
    const resetAt = new Date(BASE_MS + 60_000).toISOString();
    const makeTab = () =>
      createQuotaAutoResume({
        enabled: () => true,
        isManagedKimiSession: () => true,
        getUsage: async () => quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
        checkSessionReady: async () => true,
        submitResume: vi.fn(async () => true),
        now: () => BASE_MS,
        random: () => 0,
      });

    const tabA = makeTab();
    const tabB = makeTab();
    const originalSetItem = globalThis.localStorage.setItem.bind(globalThis.localStorage);
    let interleavedObserve = false;
    const observeSpy = vi.spyOn(globalThis.localStorage, 'setItem').mockImplementation((key: string, value: string) => {
      if (!interleavedObserve && key === `${STORAGE_KEYS.quotaAutoResumeCancel}.t.s-race-1`) {
        interleavedObserve = true;
        tabB.observeTurnRunning('s-race-1', 't-race-1');
      }
      originalSetItem(key, value);
    });
    try {
      tabA.observeTurnRunning('s-race-1', 't-race-1');
      await flushAsync();
    } finally {
      observeSpy.mockRestore();
    }
    expect(interleavedObserve).toBe(true);
    expect(tabA.handleTurnFailed('s-race-1', 't-race-1', QUOTA_403)).toBe(true);
    await flushAsync();
    expect(storedPending()?.sessionId).toBe('s-race-1');
    expect(storedPending()?.failedTurnId).toBe('t-race-1');
    tabA.cancelSession('s-race-1');

    const tabC = makeTab();
    const tabD = makeTab();
    let interleavedSurvivor = false;
    const survivorSpy = vi.spyOn(globalThis.localStorage, 'setItem').mockImplementation((key: string, value: string) => {
      if (!interleavedSurvivor && key === `${STORAGE_KEYS.quotaAutoResumeCancel}.t.s-race-2`) {
        interleavedSurvivor = true;
        tabD.observeTurnRunning('s-race-2', 't-race-2');
      }
      originalSetItem(key, value);
    });
    try {
      tabC.observeTurnRunning('s-race-2', 't-race-2');
      await flushAsync();
    } finally {
      survivorSpy.mockRestore();
    }
    expect(interleavedSurvivor).toBe(true);
    expect(tabD.handleTurnFailed('s-race-2', 't-race-2', QUOTA_403)).toBe(true);
    await flushAsync();
    expect(storedPending()?.sessionId).toBe('s-race-2');
    expect(storedPending()?.failedTurnId).toBe('t-race-2');
    tabD.cancelSession('s-race-2');

    const tabE = makeTab();
    const tabF = makeTab();
    let interleavedCancelOther = false;
    const cancelOtherSpy = vi.spyOn(globalThis.localStorage, 'setItem').mockImplementation((key: string, value: string) => {
      if (!interleavedCancelOther && key === `${STORAGE_KEYS.quotaAutoResumeCancel}.t.s-race-3`) {
        interleavedCancelOther = true;
        tabF.cancelOtherTurns('s-race-3', 't-newer', 1);
      }
      originalSetItem(key, value);
    });
    try {
      tabE.observeTurnRunning('s-race-3', 't-older');
      await flushAsync();
    } finally {
      cancelOtherSpy.mockRestore();
    }
    expect(interleavedCancelOther).toBe(true);
    expect(tabE.handleTurnFailed('s-race-3', 't-older', QUOTA_403)).toBe(false);
    await flushAsync();
    expect(storedPending()).toBeNull();

    const tabG = makeTab();
    const tabH = makeTab();
    let interleavedDirect = false;
    let interleavedDirectAdmitted = false;
    const directSpy = vi.spyOn(globalThis.localStorage, 'setItem').mockImplementation((key: string, value: string) => {
      if (!interleavedDirect && key === `${STORAGE_KEYS.quotaAutoResumeCancel}.t.s-race-4`) {
        interleavedDirect = true;
        interleavedDirectAdmitted = tabH.handleTurnFailed('s-race-4', 't-direct', QUOTA_403);
      }
      originalSetItem(key, value);
    });
    try {
      expect(tabG.handleTurnFailed('s-race-4', 't-direct', QUOTA_403)).toBe(true);
      await flushAsync();
    } finally {
      directSpy.mockRestore();
    }
    expect(interleavedDirect).toBe(true);
    expect(interleavedDirectAdmitted).toBe(true);
    expect(storedPending()?.sessionId).toBe('s-race-4');
    expect(storedPending()?.failedTurnId).toBe('t-direct');

    tabA.clearAll();
    tabB.clearAll();
    tabC.clearAll();
    tabD.clearAll();
    tabE.clearAll();
    tabF.clearAll();
    tabG.clearAll();
    tabH.clearAll();
    vi.clearAllTimers();
  });

  it('preserves newer running turns when an older queued turn observation runs first under the shared lock', async () => {
    const resetAt = new Date(BASE_MS + 60_000).toISOString();
    let releaseGate!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseGate = resolve;
    });
    let lockTail: Promise<unknown> = gate;
    const withQueuedLock = <T,>(fn: () => Promise<T>): Promise<T> => {
      const run = lockTail.then(fn, fn);
      lockTail = run.catch(() => undefined);
      return run;
    };
    const makeTab = () =>
      createQuotaAutoResume({
        enabled: () => true,
        isManagedKimiSession: () => true,
        getUsage: async () => quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
        checkSessionReady: async () => true,
        submitResume: vi.fn(async () => true),
        withLock: withQueuedLock,
        now: () => BASE_MS,
        random: () => 0,
      });

    const tabA = makeTab();
    const tabB = makeTab();

    tabA.observeTurnRunning('s-ord-1', 't1', 1);
    tabA.cancelOtherTurns('s-ord-1', 't1', 1);

    tabB.observeTurnRunning('s-ord-1', 't2', 2);
    tabB.cancelOtherTurns('s-ord-1', 't2', 2);

    tabA.cancelOtherTurns('s-ord-fallback', 't1', 1);
    tabB.observeTurnRunning('s-ord-fallback', 't2');
    tabB.cancelOtherTurns('s-ord-fallback', 't2', 2);

    tabA.cancelOtherTurns('s-ord-direct', 't1', 1);

    tabA.cancelOtherTurns('s-ord-rev', 't2', 2);
    tabB.observeTurnRunning('s-ord-rev', 't1', 1);
    tabB.cancelOtherTurns('s-ord-rev', 't1', 1);

    tabA.cancelOtherTurns('s-ord-same', 't1-a', 1);
    tabB.observeTurnRunning('s-ord-same', 't1-b', 1);
    tabB.cancelOtherTurns('s-ord-same', 't1-b', 1);

    releaseGate();
    await flushAsync();

    expect(tabB.handleTurnFailed('s-ord-1', 't2', QUOTA_403, undefined, 2)).toBe(true);
    await flushAsync();
    expect(storedPending()?.sessionId).toBe('s-ord-1');
    expect(storedPending()?.failedTurnId).toBe('t2');
    tabB.cancelSession('s-ord-1');

    expect(tabB.handleTurnFailed('s-ord-fallback', 't2', QUOTA_403)).toBe(true);
    await flushAsync();
    expect(storedPending()?.sessionId).toBe('s-ord-fallback');
    expect(storedPending()?.failedTurnId).toBe('t2');
    tabB.cancelSession('s-ord-fallback');

    expect(tabB.handleTurnFailed('s-ord-direct', 't2', QUOTA_403, undefined, 2)).toBe(true);
    await flushAsync();
    expect(storedPending()?.sessionId).toBe('s-ord-direct');
    expect(storedPending()?.failedTurnId).toBe('t2');
    tabB.cancelSession('s-ord-direct');

    expect(tabB.handleTurnFailed('s-ord-rev', 't1', QUOTA_403, undefined, 1)).toBe(false);
    await flushAsync();
    expect(storedPending()).toBeNull();

    expect(tabB.handleTurnFailed('s-ord-same', 't1-b', QUOTA_403, undefined, 1)).toBe(false);
    await flushAsync();
    expect(storedPending()).toBeNull();

    tabA.clearAll();
    tabB.clearAll();
    vi.clearAllTimers();
  });

  it('reserves a newer turn through onMainTurnStarted and settleMainTurnEnd when another window queues an older turn first', async () => {
    const resetAt = new Date(BASE_MS + 60 * 60 * 1000).toISOString();
    const shared = new Map<string, string>();
    const winA = await bootClient({
      enabled: true,
      managedAuth: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
      storage: shared,
    });
    const winB = await bootClient({
      enabled: true,
      managedAuth: true,
      usage: quotaOk({ limit5h: { usedRatio: 1, resetAt } }),
      storage: shared,
    });

    let releaseGate!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseGate = resolve;
    });
    let lockTail: Promise<unknown> = gate;
    const request = vi.fn(<T,>(_name: string, _opts: { mode: string }, fn: () => Promise<T>): Promise<T> => {
      const run = lockTail.then(fn, fn);
      lockTail = run.catch(() => undefined);
      return run;
    });
    vi.stubGlobal('navigator', { locks: { request } });

    winA.emitConversation('s1', {
      type: 'turn.started',
      turn: {
        turn_id: 't1',
        ordinal: 1,
        kind: 'agent',
        status: 'running',
        started_at: new Date(BASE_MS).toISOString(),
        steps: [],
      },
    });
    winA.emitConversation('s1', {
      type: 'item.started',
      turn_id: 't1',
      item: openerItem('msg_t1_000000000000000001'),
    });

    winB.emitConversation('s1', {
      type: 'turn.started',
      turn: {
        turn_id: 't2',
        ordinal: 2,
        kind: 'agent',
        status: 'running',
        started_at: new Date(BASE_MS + 1_000).toISOString(),
        steps: [],
      },
    });
    winB.emitConversation('s1', {
      type: 'item.started',
      turn_id: 't2',
      item: openerItem('msg_t2_000000000000000002'),
    });

    releaseGate();
    await flushAsync();

    winB.endLiveTurn('s1', {
      turn_id: 't2',
      ordinal: 2,
      kind: 'agent',
      status: 'ended',
      outcome: 'failed',
      started_at: new Date(BASE_MS + 1_000).toISOString(),
      ended_at: new Date(BASE_MS + 2_000).toISOString(),
      steps: [],
      error: QUOTA_403,
    });
    await flushAsync();

    expect(shared.has(STORAGE_KEYS.quotaAutoResumePending)).toBe(true);
    expect(JSON.parse(shared.get(STORAGE_KEYS.quotaAutoResumePending)!)).toMatchObject({
      sessionId: 's1',
      failedTurnId: 't2',
    });
  });
});

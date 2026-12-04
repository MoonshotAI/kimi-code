import { describe, expect, it } from 'bun:test';

import {
  applyCredential,
  credentialsRecovery,
  createOAuthCredentialProvider,
  createStaticCredentialProvider,
} from '#/credentials/credentials';
import type { LlmModel } from '#/llm/model';
import type { LlmRecoveryContext, LlmRecoveryRecord } from '#/llm/requester/recovery';
import type { LlmCredentialProvider } from '#/llm/requester/requester';

const MODEL: LlmModel = {
  provider: 'fake',
  model: 'fake-model',
  apiKey: 'base-key',
  defaultHeaders: { 'x-base': '1' },
};

describe('createStaticCredentialProvider', () => {
  it('resolves the static api key and never recovers', async () => {
    const provider = createStaticCredentialProvider('sk-1');
    expect(await provider.resolve()).toEqual({ apiKey: 'sk-1' });
    expect(provider.canRecover).toBeUndefined();
    expect(provider.invalidate).toBeUndefined();
  });

  it('resolves undefined for missing or blank keys', async () => {
    expect(await createStaticCredentialProvider(undefined).resolve()).toBeUndefined();
    expect(await createStaticCredentialProvider('   ').resolve()).toBeUndefined();
  });
});

describe('createOAuthCredentialProvider', () => {
  it('refreshes with force on invalidate and consumes the refresh on the next resolve', async () => {
    const calls: (boolean | undefined)[] = [];
    const provider = createOAuthCredentialProvider((options) => {
      calls.push(options?.force);
      return Promise.resolve('tok');
    });

    await provider.resolve();
    await provider.resolve();
    provider.invalidate?.();
    await provider.resolve();
    await provider.resolve();

    expect(calls).toEqual([undefined, undefined, true, undefined]);
  });

  it('starts the forced refresh eagerly on invalidate, before the next resolve', async () => {
    const calls: (boolean | undefined)[] = [];
    const provider = createOAuthCredentialProvider((options) => {
      calls.push(options?.force);
      return Promise.resolve('tok');
    });

    provider.invalidate?.();

    expect(calls).toEqual([true]);

    await provider.resolve();

    expect(calls).toEqual([true]);
  });

  it('coalesces repeated invalidates into a single refresh', async () => {
    const calls: (boolean | undefined)[] = [];
    const provider = createOAuthCredentialProvider((options) => {
      calls.push(options?.force);
      return Promise.resolve('tok');
    });

    provider.invalidate?.();
    provider.invalidate?.();
    await provider.resolve();

    expect(calls).toEqual([true]);
  });

  it('propagates a failed refresh to the consuming resolve and recovers afterwards', async () => {
    let calls = 0;
    const provider = createOAuthCredentialProvider(() => {
      calls += 1;
      return calls === 1 ? Promise.reject(new Error('login required')) : Promise.resolve('tok');
    });

    provider.invalidate?.();

    await expect(provider.resolve()).rejects.toThrow('login required');
    await expect(provider.resolve()).resolves.toEqual({ apiKey: 'tok' });
  });

  it('recovers only from 401 errors and skips non-recoverable error codes', () => {
    const nonRecoverableCodes = new Set([
      'REASON_BUSINESS_MEMBER_REMOVED',
      'REASON_BUSINESS_MEMBER_DISABLED',
    ]);
    const provider = createOAuthCredentialProvider(() => Promise.resolve('tok'), {
      isNonRecoverableCode: (code) => nonRecoverableCodes.has(code),
    });
    expect(provider.canRecover?.(Object.assign(new Error('x'), { status: 401 }))).toBe(true);
    expect(provider.canRecover?.(Object.assign(new Error('x'), { statusCode: 401 }))).toBe(true);
    expect(
      provider.canRecover?.({
        kind: 'auth',
        statusCode: 401,
        code: 'REASON_BUSINESS_MEMBER_REMOVED',
        message: 'removed',
      }),
    ).toBe(false);
    expect(
      provider.canRecover?.({
        kind: 'auth',
        statusCode: 401,
        code: 'REASON_BUSINESS_MEMBER_DISABLED',
        message: 'disabled',
      }),
    ).toBe(false);
    expect(provider.canRecover?.(Object.assign(new Error('x'), { statusCode: 403 }))).toBe(false);
    expect(provider.canRecover?.(new Error('boom'))).toBe(false);
  });

  it('resolves undefined when the token source has no token', async () => {
    const provider = createOAuthCredentialProvider(() => Promise.resolve(undefined));
    await expect(provider.resolve()).resolves.toBeUndefined();
  });
});

describe('applyCredential', () => {
  it('returns the model unchanged when the credential is undefined', () => {
    expect(applyCredential(MODEL, undefined)).toBe(MODEL);
  });

  it('overrides the api key and merges headers', () => {
    const applied = applyCredential(MODEL, { apiKey: 'fresh', headers: { 'x-auth': 't' } });
    expect(applied.apiKey).toBe('fresh');
    expect(applied.defaultHeaders).toEqual({ 'x-base': '1', 'x-auth': 't' });
  });

  it('keeps the model api key when the credential carries none', () => {
    const applied = applyCredential(MODEL, { headers: { 'x-auth': 't' } });
    expect(applied.apiKey).toBe('base-key');
  });
});

function recoveryContext(
  error: unknown,
  appliedRecoveries: readonly LlmRecoveryRecord[] = [],
  credentialProvider?: LlmCredentialProvider,
): LlmRecoveryContext {
  return {
    error: error as LlmRecoveryContext['error'],
    messages: [],
    appliedRecoveries,
    credentialProvider,
  };
}

const unauthorized = Object.assign(new Error('unauthorized'), { status: 401 });
const forbidden = Object.assign(new Error('forbidden'), { status: 403 });

describe('credentialsRecovery', () => {
  it('proposes a credentials refresh on a recoverable error', () => {
    const provider = createOAuthCredentialProvider(() => Promise.resolve('tok'));
    expect(credentialsRecovery.propose(recoveryContext(unauthorized, [], provider))).toEqual({
      strategy: 'credentials',
      action: 'refresh',
      beforeNextAttempt: expect.any(Function),
    });
  });

  it('invalidates the credentials before the next attempt', () => {
    let invalidations = 0;
    const provider: LlmCredentialProvider = {
      resolve: () => ({ apiKey: 'tok' }),
      canRecover: () => true,
      invalidate: () => {
        invalidations += 1;
      },
    };
    const proposal = credentialsRecovery.propose(recoveryContext(unauthorized, [], provider));
    proposal?.beforeNextAttempt?.();
    expect(invalidations).toBe(1);
  });

  it('does not propose when the strategy was already applied', () => {
    const provider = createOAuthCredentialProvider(() => Promise.resolve('tok'));
    const applied: LlmRecoveryRecord[] = [{ strategy: 'credentials', action: 'refresh' }];
    expect(
      credentialsRecovery.propose(recoveryContext(unauthorized, applied, provider)),
    ).toBeUndefined();
  });

  it('does not propose without recoverable credentials', () => {
    expect(credentialsRecovery.propose(recoveryContext(unauthorized))).toBeUndefined();
    expect(
      credentialsRecovery.propose(
        recoveryContext(unauthorized, [], createStaticCredentialProvider('sk-1')),
      ),
    ).toBeUndefined();
    expect(
      credentialsRecovery.propose(
        recoveryContext(
          forbidden,
          [],
          createOAuthCredentialProvider(() => Promise.resolve('tok')),
        ),
      ),
    ).toBeUndefined();
  });
});

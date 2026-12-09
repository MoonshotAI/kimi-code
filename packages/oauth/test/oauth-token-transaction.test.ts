import { describe, expect, it, vi } from 'vitest';
import { deferred } from '@moonshot-ai/testkit/fixtures';

import { OAuthTokenTransaction } from '../src/oauth-token-transaction';
import type { OAuthTokenTransactionOptions } from '../src/oauth-token-transaction';

interface TestTokens {
  access_token: string;
  refresh_token?: string;
  obtained_at?: number;
}

describe('OAuthTokenTransaction', () => {
  it('coalesces concurrent rotating refresh-token grants', async () => {
    let stored: TestTokens | undefined = tokens('access-0', 'refresh-0');
    const first = transaction('same-server', () => stored, (value) => (stored = value));
    const second = transaction('same-server', () => stored, (value) => (stored = value));
    const tokenEndpoint = vi.fn<typeof fetch>(async () =>
      json(tokens('access-1', 'refresh-1')),
    );

    const [firstResult, secondResult] = await Promise.all([
      sdkRefresh(first, tokenEndpoint, 'refresh-0'),
      sdkRefresh(second, tokenEndpoint, 'refresh-0'),
    ]);

    expect(tokenEndpoint).toHaveBeenCalledTimes(1);
    expect(firstResult).toEqual(tokens('access-1', 'refresh-1'));
    expect(secondResult).toEqual(tokens('access-1', 'refresh-1'));
    expect(stored).toEqual(tokens('access-1', 'refresh-1'));
  });

  it('does not let a late invalidation delete a newer winner', async () => {
    let stored: TestTokens | undefined = tokens('access-0', 'refresh-0');
    const rejected = transaction('same-server', () => stored, (value) => (stored = value));
    const peer = transaction('same-server', () => stored, (value) => (stored = value));
    const response = await rejected.createFetch(async () =>
      json({ error: 'invalid_grant' }, 400),
    )('https://issuer.example.test/token', refreshRequest('refresh-0'));

    expect(response.status).toBe(400);
    await peer.save(tokens('access-1', 'refresh-1'));
    await rejected.invalidateFromSdk('tokens');
    expect(stored).toEqual(tokens('access-1', 'refresh-1'));
  });

  it('preserves a refresh token when the SDK save omits it after refresh', async () => {
    let stored: TestTokens | undefined = tokens('access-0', 'refresh-0');
    const subject = transaction('same-server', () => stored, (value) => (stored = value));
    const response = await subject.createFetch(async () => json({ access_token: 'access-1' }))(
      'https://issuer.example.test/token',
      refreshRequest('refresh-0'),
    );

    await subject.save((await response.json()) as TestTokens);

    expect(stored).toEqual(tokens('access-1', 'refresh-0'));
  });

  it('preserves an access-only winner when an older refresh is queued', async () => {
    let stored: TestTokens | undefined = { access_token: 'access-from-login' };
    const stale = transaction('same-server', () => stored, (value) => (stored = value));
    const tokenEndpoint = vi.fn<typeof fetch>();

    const response = await stale.createFetch(tokenEndpoint)(
      'https://issuer.example.test/token',
      refreshRequest('stale-refresh'),
    );

    expect(response.status).toBe(400);
    expect(tokenEndpoint).not.toHaveBeenCalled();
    await stale.invalidateFromSdk('tokens');
    expect(stored).toEqual({ access_token: 'access-from-login' });
  });

  it('does not let a late save revive credentials after an explicit reset', async () => {
    let stored: TestTokens | undefined = tokens('access-0', 'refresh-0');
    const subject = transaction('same-server', () => stored, (value) => (stored = value));
    const response = await subject.createFetch(async () =>
      json(tokens('access-1', 'refresh-1')),
    )('https://issuer.example.test/token', refreshRequest('refresh-0'));
    const refreshed = parseTokens(await response.json());
    if (refreshed === undefined) throw new Error('invalid test token response');

    await subject.clear();
    await subject.save(refreshed);
    expect(stored).toBeUndefined();
  });

  it('does not delete durable tokens for an invalid authorization code', async () => {
    let stored: TestTokens | undefined = tokens('access-0', 'refresh-0');
    const subject = transaction('same-server', () => stored, (value) => (stored = value));
    const response = await subject.createFetch(async () =>
      json({ error: 'invalid_grant' }, 400),
    )('https://issuer.example.test/token', {
      method: 'POST',
      body: new URLSearchParams({ grant_type: 'authorization_code', code: 'expired-code' }),
    });

    expect(response.status).toBe(400);
    await subject.invalidateFromSdk('tokens');
    expect(stored).toEqual(tokens('access-0', 'refresh-0'));
  });

  it('does not let a stale client error delete a newer authorization', async () => {
    let stored: TestTokens | undefined = tokens('access-0', 'refresh-0');
    const rejected = transaction('same-server', () => stored, (value) => (stored = value));
    const peer = transaction('same-server', () => stored, (value) => (stored = value));
    await rejected.createFetch(async () => json({ error: 'invalid_client' }, 400))(
      'https://issuer.example.test/token',
      {
        method: 'POST',
        body: new URLSearchParams({ grant_type: 'authorization_code', code: 'old-code' }),
      },
    );

    await peer.save(tokens('access-1', 'refresh-1'));
    await expect(rejected.invalidateFromSdk('all')).resolves.toBe(false);
    expect(stored).toEqual(tokens('access-1', 'refresh-1'));
  });

  it('ignores an SDK invalidation without a matching token request', async () => {
    let stored: TestTokens | undefined = tokens('access-0', 'refresh-0');
    const subject = transaction('same-server', () => stored, (value) => (stored = value));

    await expect(subject.invalidateFromSdk('tokens')).resolves.toBe(false);
    expect(stored).toEqual(tokens('access-0', 'refresh-0'));
  });

  it('coalesces a stripped SDK save against a stamped durable winner without a second write', async () => {
    let stored: TestTokens | undefined = {
      access_token: 'access-1',
      refresh_token: 'refresh-1',
      obtained_at: 123,
    };
    let writes = 0;
    const subject = transaction(
      'same-server',
      () => stored,
      (value) => {
        writes += 1;
        stored = value;
      },
      { normalize: stripDurableStamp },
    );
    const tokenEndpoint = vi.fn<typeof fetch>();

    const response = await subject.createFetch(tokenEndpoint)(
      'https://issuer.example.test/token',
      refreshRequest('refresh-0'),
    );

    expect(response.status).toBe(200);
    expect(tokenEndpoint).not.toHaveBeenCalled();
    const stripped = parseTokens(await response.json());
    if (stripped === undefined) throw new Error('invalid test token response');
    await subject.save(stripped);

    expect(writes).toBe(0);
    expect(stored).toEqual({ access_token: 'access-1', refresh_token: 'refresh-1', obtained_at: 123 });
  });

  it('does not resurrect a cleared credential when a stripped SDK save arrives late', async () => {
    let stored: TestTokens | undefined = {
      access_token: 'access-1',
      refresh_token: 'refresh-1',
      obtained_at: 123,
    };
    const subject = transaction('same-server', () => stored, (value) => (stored = value), {
      normalize: stripDurableStamp,
    });

    const response = await subject.createFetch(vi.fn<typeof fetch>())(
      'https://issuer.example.test/token',
      refreshRequest('refresh-0'),
    );
    const stripped = parseTokens(await response.json());
    if (stripped === undefined) throw new Error('invalid test token response');

    await subject.clear();
    await subject.save(stripped);
    expect(stored).toBeUndefined();
  });

  it('clears tokens only when the stored grant still matches the expected snapshot', async () => {
    let stored: TestTokens | undefined = tokens('access-0', 'refresh-0');
    const subject = transaction('same-server', () => stored, (value) => (stored = value));

    await expect(subject.clearIfCurrent(tokens('access-9', 'refresh-9'))).resolves.toBe(false);
    expect(stored).toEqual(tokens('access-0', 'refresh-0'));

    await expect(subject.clearIfCurrent(tokens('access-0', 'refresh-0'))).resolves.toBe(true);
    expect(stored).toBeUndefined();
  });

  it('preserves a grant saved concurrently with the expected snapshot read', async () => {
    let stored: TestTokens | undefined = tokens('access-0', 'refresh-0');
    const rejected = transaction('same-server', () => stored, (value) => (stored = value));
    const peer = transaction('same-server', () => stored, (value) => (stored = value));
    const snapshot = tokens('access-0', 'refresh-0');

    await peer.save(tokens('access-1', 'refresh-1'));

    await expect(rejected.clearIfCurrent(snapshot)).resolves.toBe(false);
    expect(stored).toEqual(tokens('access-1', 'refresh-1'));
  });

  it.each([
    { operation: 'insert', initial: undefined, next: tokens('access-1', 'refresh-1') },
    {
      operation: 'replace',
      initial: tokens('access-0', 'refresh-0'),
      next: tokens('access-1', 'refresh-1'),
    },
    { operation: 'remove', initial: tokens('access-0', 'refresh-0'), next: undefined },
  ])('commits a matching snapshot to $operation tokens', async ({ initial, next }) => {
    let stored: TestTokens | undefined = initial;
    const adopt = vi.fn();
    const onCommit = vi.fn(() => expect(stored).toEqual(next));
    const afterCommit = vi.fn(async () => expect(onCommit).toHaveBeenCalledTimes(1));
    const subject = transaction('conditional-commit', () => stored, (value) => (stored = value), {
      adopt,
      afterCommit,
    });
    const expected = initial === undefined ? undefined : { ...initial };

    await expect(subject.compareAndSet(expected, next, { onCommit })).resolves.toBe(true);

    await expect(subject.read()).resolves.toEqual(next);
    expect(adopt).toHaveBeenCalledExactlyOnceWith(next);
    expect(onCommit).toHaveBeenCalledExactlyOnceWith();
    expect(afterCommit).toHaveBeenCalledExactlyOnceWith(next);
  });

  it.each([
    { operation: 'replace', next: tokens('access-2', 'refresh-2') },
    { operation: 'remove', next: undefined },
  ])('rejects a stale snapshot when asked to $operation tokens', async ({ next }) => {
    const stored = tokens('access-0', 'refresh-1');
    const write = vi.fn();
    const adopt = vi.fn();
    const onCommit = vi.fn();
    const afterCommit = vi.fn();
    const subject = transaction('stale-snapshot', () => stored, write, { adopt, afterCommit });

    await expect(
      subject.compareAndSet(tokens('access-0', 'refresh-0'), next, { onCommit }),
    ).resolves.toBe(false);

    await expect(subject.read()).resolves.toEqual(stored);
    expect(write).not.toHaveBeenCalled();
    expect(adopt).toHaveBeenCalledExactlyOnceWith(stored);
    expect(onCommit).not.toHaveBeenCalled();
    expect(afterCommit).not.toHaveBeenCalled();
  });

  it('does not write a matching snapshot after its guard is revoked', async () => {
    const stored = tokens('access-0', 'refresh-0');
    const write = vi.fn();
    const onCommit = vi.fn();
    const afterCommit = vi.fn();
    const subject = transaction('revoked-before-write', () => stored, write, { afterCommit });

    await expect(
      subject.compareAndSet({ ...stored }, tokens('access-1', 'refresh-1'), {
        isCurrent: () => false,
        onCommit,
      }),
    ).resolves.toBe(false);

    expect(write).not.toHaveBeenCalled();
    expect(onCommit).not.toHaveBeenCalled();
    expect(afterCommit).not.toHaveBeenCalled();
    await expect(subject.read()).resolves.toEqual(stored);
  });

  it.each([
    { original: 'existing credentials', initial: tokens('access-0', 'refresh-0') },
    { original: 'an empty store', initial: undefined },
  ])('restores $original after a delayed write is revoked', async ({ initial }) => {
    let stored: TestTokens | undefined = initial;
    let isCurrent = true;
    const entered = deferred();
    const release = deferred();
    const cancelled = tokens('access-cancelled', 'refresh-cancelled');
    const winner = tokens('access-winner', 'refresh-winner');
    const adopt = vi.fn();
    const onCommit = vi.fn();
    const afterCommit = vi.fn();
    const subject = transaction('cancelled-write', () => stored, (value) => (stored = value), {
      write: async (value) => {
        if (value === cancelled) {
          entered.resolve();
          await release.promise;
        }
        stored = value;
      },
      adopt,
      afterCommit,
    });
    const peer = transaction('cancelled-write', () => stored, (value) => (stored = value));

    const cancelledWrite = subject.compareAndSet(initial, cancelled, {
      isCurrent: () => isCurrent,
      onCommit,
    });
    await entered.promise;
    isCurrent = false;
    const restoredSnapshot = peer.read();
    const nextWrite = peer.save(winner);
    const finalSnapshot = peer.read();
    release.resolve();

    await expect(cancelledWrite).resolves.toBe(false);
    await expect(restoredSnapshot).resolves.toEqual(initial);
    await expect(nextWrite).resolves.toEqual(winner);
    await expect(finalSnapshot).resolves.toEqual(winner);
    expect(stored).toEqual(winner);
    expect(adopt).toHaveBeenCalledExactlyOnceWith(initial);
    expect(onCommit).not.toHaveBeenCalled();
    expect(afterCommit).not.toHaveBeenCalled();
  });

  it('restores credentials when a delayed removal is revoked', async () => {
    const initial = tokens('access-0', 'refresh-0');
    let stored: TestTokens | undefined = initial;
    let isCurrent = true;
    const entered = deferred();
    const release = deferred();
    const onCommit = vi.fn();
    const afterCommit = vi.fn();
    const subject = transaction('cancelled-removal', () => stored, (value) => (stored = value), {
      remove: async () => {
        entered.resolve();
        await release.promise;
        stored = undefined;
      },
      afterCommit,
    });

    const removal = subject.compareAndSet(initial, undefined, {
      isCurrent: () => isCurrent,
      onCommit,
    });
    await entered.promise;
    isCurrent = false;
    release.resolve();

    await expect(removal).resolves.toBe(false);
    await expect(subject.read()).resolves.toEqual(initial);
    expect(onCommit).not.toHaveBeenCalled();
    expect(afterCommit).not.toHaveBeenCalled();
  });

  it('serializes snapshots and competing writes across instances with the same key', async () => {
    const initial = tokens('access-0', 'refresh-0');
    const winner = tokens('access-1', 'refresh-1');
    let stored: TestTokens | undefined = initial;
    const entered = deferred();
    const release = deferred();
    const first = transaction('shared-write', () => stored, (value) => (stored = value), {
      write: async (value) => {
        entered.resolve();
        await release.promise;
        stored = value;
      },
    });
    const secondWrite = vi.fn((value: TestTokens | undefined) => (stored = value));
    const second = transaction('shared-write', () => stored, secondWrite);

    const firstWrite = first.compareAndSet(initial, winner);
    await entered.promise;
    const snapshot = second.read();
    const competingWrite = second.compareAndSet(initial, tokens('access-2', 'refresh-2'));
    release.resolve();

    await expect(firstWrite).resolves.toBe(true);
    await expect(snapshot).resolves.toEqual(winner);
    await expect(competingWrite).resolves.toBe(false);
    expect(secondWrite).not.toHaveBeenCalled();
    await expect(second.read()).resolves.toEqual(winner);
  });
});

function transaction(
  key: string,
  read: () => TestTokens | undefined,
  write: (tokens: TestTokens | undefined) => void,
  extras?: Partial<
    Pick<
      OAuthTokenTransactionOptions<TestTokens>,
      'normalize' | 'adopt' | 'afterCommit' | 'write' | 'remove'
    >
  >,
): OAuthTokenTransaction<TestTokens> {
  return new OAuthTokenTransaction({
    key,
    read: async () => read(),
    write: async (value) => {
      write(value);
    },
    remove: async () => {
      write(undefined);
    },
    parse: parseTokens,
    ...extras,
  });
}

function stripDurableStamp(value: TestTokens): TestTokens {
  const { obtained_at: _omitted, ...stripped } = value;
  return stripped;
}

async function sdkRefresh(
  transaction: OAuthTokenTransaction<TestTokens>,
  fetchFn: typeof fetch,
  refreshToken: string,
): Promise<TestTokens> {
  const response = await transaction.createFetch(fetchFn)(
    'https://issuer.example.test/token',
    refreshRequest(refreshToken),
  );
  const payload = parseTokens(await response.json());
  if (payload === undefined) throw new Error('invalid test token response');
  const result = { refresh_token: refreshToken, ...payload };
  await transaction.save(result);
  return result;
}

function refreshRequest(refreshToken: string): RequestInit {
  return {
    method: 'POST',
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken }),
  };
}

function tokens(accessToken: string, refreshToken: string): TestTokens {
  return { access_token: accessToken, refresh_token: refreshToken };
}

function parseTokens(value: unknown): TestTokens | undefined {
  if (typeof value !== 'object' || value === null || !('access_token' in value)) return undefined;
  if (typeof value.access_token !== 'string') return undefined;
  const refreshToken = 'refresh_token' in value ? value.refresh_token : undefined;
  if (refreshToken !== undefined && typeof refreshToken !== 'string') return undefined;
  return { access_token: value.access_token, refresh_token: refreshToken };
}

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

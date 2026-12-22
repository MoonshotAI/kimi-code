import { createControlledPromise } from '@antfu/utils';
import { expect, it, vi } from 'vitest';
import { ScopeBudget, type ScopeOwner, type ScopeKey } from '#/features/subagent/+app/scopeBudget';

const MiB = 1024 ** 2;

function session(budget: ScopeBudget, overrides: Partial<ScopeOwner> = {}, capacity = 32) {
  const removed: string[] = [];
  const owner: ScopeOwner = {
    capacity,
    timeoutMs: 100,
    blocked: () => undefined,
    flush: async (item) => item.bytes,
    remove: async (item) => {
      removed.push(item.agentId);
      registration.didClose(item);
    },
    warn: vi.fn(),
    ...overrides,
  };
  const registration = budget.register(owner);
  return {
    ...registration,
    removed,
    retireChild(agentId: string, size: number, generation = 1) {
      registration.retire({ agentId, generation, bytes: size * MiB, pending: false });
    },
  };
}

it('first relieves the overflowing session then the oldest of four independent owners', async () => {
  const budget = new ScopeBudget();
  const [a, b, c, d] = [session(budget), session(budget), session(budget), session(budget)] as const;
  a.retireChild('a', 100);
  b.retireChild('b', 100);
  c.retireChild('c', 100);
  d.retireChild('old', 80);
  d.retireChild('new', 90);
  await budget.drain();
  expect(d.removed).toEqual(['old']);
  expect(a.removed).toEqual(['a']);
  expect(budget.snapshot().bytes).toBe(290 * MiB);
  b.dispose();
  c.dispose();
  d.dispose();
  a.dispose();
  expect(budget.snapshot().bytes).toBe(0);
});

it('charges duplicate terminal events once until the matching close, including during replacement', async () => {
  const budget = new ScopeBudget();
  const remove = vi.fn(async () => {});
  const s = session(budget, { remove });
  const old = { agentId: 'large', generation: 1 };
  s.retireChild('small', 1);
  s.retireChild('large', 129);
  s.retireChild('large', 129);
  await budget.drain();
  expect(remove).toHaveBeenCalledTimes(1);
  expect(budget.snapshot().bytes).toBe(130 * MiB);
  s.retireChild('large', 2, 2);
  s.didClose(old);
  s.didClose(old);
  await budget.drain();
  expect(budget.snapshot().bytes).toBe(3 * MiB);
});

it('isolates a slow flush and rechecks eligibility before removing', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    const budget = new ScopeBudget();
    const slow = createControlledPromise<number>();
    const flush = vi.fn((item: ScopeKey) => (item.agentId === 'a' ? slow : Promise.resolve(129 * MiB)));
    const s = session(budget, { flush });
    for (const id of ['a', 'b', 'c']) s.retireChild(id, 129);
    await vi.advanceTimersByTimeAsync(101);
    expect(s.removed).toEqual(['b', 'c']);
    s.revive({ agentId: 'a', generation: 1 });
    slow.resolve(129 * MiB);
    await budget.drain();
    expect(s.removed).toEqual(['b', 'c']);
    expect(flush).toHaveBeenCalledTimes(3);
  } finally {
    vi.useRealTimers();
  }
});

it('tracks unknown weights, bounds retries and accounts exempt sessions separately', async () => {
  const budget = new ScopeBudget();
  const flush = vi.fn(async () => {
    throw new Error('write failed');
  });
  const failed = session(budget, { flush });
  const exempt = session(budget, {}, 0);
  exempt.retireChild('large', 500);
  const unknown = { agentId: 'unknown', generation: 1, bytes: undefined, pending: true };
  failed.retire(unknown);
  const recovering = session(budget, {
    flush: vi.fn(async () => 129 * MiB).mockRejectedValueOnce(new Error('retry')),
  });
  recovering.retire(unknown);
  await budget.drain();
  expect(recovering.removed).toEqual(['unknown']);
  expect(flush).toHaveBeenCalledTimes(3);
  expect(exempt.removed).toEqual([]);
  expect(budget.snapshot()).toMatchObject({ unknown: 1, debt: 1, exemptBytes: 500 * MiB });
});

it('never starts a second flush for a revived generation while its first flush is blocked', async () => {
  const budget = new ScopeBudget();
  const gate = createControlledPromise<number>();
  const flush = vi.fn(() => gate);
  const s = session(budget, { flush });
  s.retireChild('again', 129);
  await vi.waitFor(() => expect(flush).toHaveBeenCalledTimes(1));
  s.revive({ agentId: 'again', generation: 1 });
  s.retireChild('again', 129);
  await budget.drain();
  expect(flush).toHaveBeenCalledTimes(1);
  expect(s.removed).toEqual([]);
  gate.resolve(129 * MiB);
  await vi.waitFor(() => expect(s.removed).toEqual(['again']));
  expect(flush).toHaveBeenCalledTimes(2);
});

it('limits removals to two across owners and discards queued work on shutdown', async () => {
  const budget = new ScopeBudget();
  const gate = createControlledPromise<void>();
  const remove = vi.fn(() => gate);
  const sessions = Array.from({ length: 4 }, () => session(budget, { remove }));
  for (const s of sessions) s.retireChild('same', 129);
  await vi.waitFor(() => expect(remove).toHaveBeenCalledTimes(2));
  for (const s of sessions) s.dispose();
  gate.resolve();
  await budget.drain();
  expect(remove).toHaveBeenCalledTimes(2);
  expect(budget.snapshot().bytes).toBe(0);
});

it.each([
  { weights: [1, 35, 35, 35, 35], remaining: 105 },
  { weights: [2, 8, 43, 75, 9], remaining: 127 },
])('reclaims the oldest prefix for mixed weights $weights without cycling', async ({ weights, remaining }) => {
  const budget = new ScopeBudget();
  const flushed: string[] = [];
  const removed: string[] = [];
  const s = session(budget, {
    flush: async ({ agentId, bytes }) => {
      if (flushed.length >= 18) throw new Error('flush cycle');
      flushed.push(agentId);
      return bytes;
    },
    remove: async (item) => {
      s.willClose(item);
      removed.push(item.agentId);
      s.didClose(item);
    },
  });
  for (const [i, size] of weights.entries()) {
    s.retireChild(String(i), size);
    await budget.drain();
  }
  expect({ flushed, removed }).toEqual({ flushed: ['0', '1'], removed: ['0', '1'] });
  expect(budget.snapshot().bytes).toBe(remaining * MiB);
});

it('keeps both stalled removals charged and resumes as soon as one finishes', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    const budget = new ScopeBudget();
    const a = createControlledPromise<void>();
    const b = createControlledPromise<void>();
    const started: string[] = [];
    const s = session(budget, {
      remove: async (item) => {
        started.push(item.agentId);
        s.willClose(item);
        if (item.agentId === 'a') await a;
        if (item.agentId === 'b') await b;
        s.didClose(item);
      },
    });
    for (const id of ['a', 'b', 'c', 'd']) s.retireChild(id, 129);
    await vi.advanceTimersByTimeAsync(101);
    expect(started).toEqual(['a', 'b']);
    expect(budget.snapshot()).toMatchObject({ stalledRemovals: 2, bytes: 516 * MiB });
    a.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(started).toEqual(['a', 'b', 'c', 'd']);
    expect(budget.snapshot()).toMatchObject({ stalledRemovals: 1, bytes: 129 * MiB });
    b.resolve();
    await budget.drain();
    expect(budget.snapshot()).toMatchObject({ stalledRemovals: 0, count: 0 });
  } finally {
    vi.useRealTimers();
  }
});

it('backs off unknown measurements and remeasures on recovery or renewed retirement', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    const budget = new ScopeBudget();
    const flush = vi.fn(async (): Promise<number | undefined> => undefined);
    const s = session(budget, { flush });
    const child = { agentId: 'x', generation: 1, bytes: undefined, pending: false };
    s.retire(child);
    await budget.drain();
    expect(flush).toHaveBeenCalledTimes(1);
    await vi.runAllTimersAsync();
    expect(flush).toHaveBeenCalledTimes(3);
    expect(budget.snapshot()).toMatchObject({ unknown: 1, debt: 1 });
    flush.mockResolvedValueOnce(undefined).mockResolvedValue(129 * MiB);
    s.retire(child);
    await budget.drain();
    expect(flush).toHaveBeenCalledTimes(4);
    await vi.runAllTimersAsync();
    expect(s.removed).toEqual(['x']);
  } finally {
    vi.useRealTimers();
  }
});

it('keeps oldest-first removal when the larger second child flushes first', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    const budget = new ScopeBudget();
    const first = createControlledPromise<number>();
    let attempts = 0;
    const s = session(budget, {
      flush: async (item) => {
        if (++attempts > 18) throw new Error('flush cycle');
        return item.agentId === 'old' ? first : item.bytes;
      },
    });
    s.retireChild('old', 1);
    s.retireChild('larger', 35);
    s.retireChild('new', 100);
    await vi.advanceTimersByTimeAsync(0);
    first.resolve(MiB);
    await budget.drain();
    expect(s.removed).toEqual(['old', 'larger']);
  } finally {
    vi.useRealTimers();
  }
});

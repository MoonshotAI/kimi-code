import { chmod, mkdtemp, rename, rm, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, it, onTestFinished, vi } from 'vitest';

import { AppendLogStore } from '#/store/append-log';
import { InMemoryStorageService } from '#/store/backend/memory';
import { FileStorageService } from '#/store/backend/node';

const scope = 'agents/main';
const key = 'wire.jsonl';

it('reports stalled and retryable writes until the queued bytes reach storage', async () => {
  const storage = new InMemoryStorageService();
  const log = new AppendLogStore(storage, { logger: { warn: () => {} } });
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
  let fail!: () => void;
  let started!: () => void;
  const entered = new Promise<void>(resolve => { started = resolve; });
  const pending = new Promise<void>(resolve => { fail = resolve; });
  onTestFinished(() => {
    fail();
    vi.useRealTimers();
    log.dispose();
  });
  vi.spyOn(storage, 'append').mockImplementationOnce(async () => {
    started();
    await pending;
    throw new Error('ENOSPC');
  });
  log.append(scope, key, { n: 1 });
  const flush = log.flushLog(scope, key);
  await entered;
  log.append(scope, key, { n: 2 });
  vi.advanceTimersByTime(45_000);
  expect(log.memoryStats()).toEqual({ pendingRecords: 2, inFlightBytes: 8, retryBytes: 0, failedLogs: 0, oldestFlushMs: 45_000,
    flushErrors: 0, maxFlushMs: 0, maxInFlightBytes: 8 });
  fail();
  await expect(flush).rejects.toThrow('ENOSPC');
  expect(log.memoryStats()).toEqual({ pendingRecords: 2, inFlightBytes: 0, retryBytes: 8, failedLogs: 1, oldestFlushMs: 0,
    flushErrors: 1, maxFlushMs: 45_000, maxInFlightBytes: 8 });
  await log.flushLog(scope, key);
  expect(log.memoryStats()).toEqual({ pendingRecords: 0, inFlightBytes: 0, retryBytes: 0, failedLogs: 0, oldestFlushMs: 0,
    flushErrors: 1, maxFlushMs: 45_000, maxInFlightBytes: 8 });
  expect(new TextDecoder().decode(await storage.read(scope, key))).toBe('{"n":1}\n{"n":2}\n');
});

it('keeps a stale writer fenced when a separate reader inspects the new version', async () => {
  const storage = new InMemoryStorageService();
  const log = new AppendLogStore(storage);
  const holder = log.acquire(scope, key);
  const binding = log.bindWriteGuard(scope, key, () => true);
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  onTestFinished(async () => {
    holder.dispose();
    binding.dispose();
    await log.drainRetirements();
    warn.mockRestore();
    log.dispose();
  });
  await log.rewrite(scope, key, [{ n: 1 }]);
  await storage.write(scope, key, new TextEncoder().encode('{"n":2}\n'));
  const observed: unknown[] = [];
  for await (const record of log.read(scope, key)) observed.push(record);
  expect(observed).toEqual([{ n: 2 }]);
  expect(log.externallyModified(scope, key)).toBe(true);
  log.append(scope, key, { n: 3 });
  await log.flush();
  expect(new TextDecoder().decode(await storage.read(scope, key))).toBe('{"n":2}\n');
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('write guard declined'));
});

it('does not duplicate the committed prefix if a queued replacement loses ownership', async () => {
  const storage = new InMemoryStorageService();
  const log = new AppendLogStore(storage);
  const append = storage.append.bind(storage);
  let start!: () => void;
  let finish!: () => void;
  const started = new Promise<void>((resolve) => { start = resolve; });
  const finished = new Promise<void>((resolve) => { finish = resolve; });
  let allowed = true;
  const guard = log.bindWriteGuard(scope, key, () => allowed);
  onTestFinished(() => {
    finish();
    guard.dispose();
    log.dispose();
  });
  vi.spyOn(storage, 'append').mockImplementationOnce(async (...args) => {
    await append(...args);
    start();
    await finished;
  });
  log.append(scope, key, { n: 1 });
  await started;
  const replacement = log.rewrite(scope, key, [{ n: 9 }]);
  log.append(scope, key, { n: 2 });
  allowed = false;
  finish();
  await expect(replacement).rejects.toMatchObject({ code: 'storage.locked' });
  allowed = true;
  await log.flush();
  expect(new TextDecoder().decode(await storage.read(scope, key))).toBe('{"n":1}\n{"n":2}\n');
});

it.each(['release', 'unbind'] as const)(
  'keeps the original guard through retirement when %s comes first and a new writer opens',
  async (first) => {
    const storage = new InMemoryStorageService();
    const log = new AppendLogStore(storage);
    const old = log.acquire(scope, key);
    const binding = log.bindWriteGuard(scope, key, () => false);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    onTestFinished(() => {
      warn.mockRestore();
      log.dispose();
    });
    log.append(scope, key, { owner: 'stale' });
    await log.flush();
    if (first === 'release') old.dispose();
    binding.dispose();
    if (first === 'unbind') old.dispose();
    const current = log.acquire(scope, key);
    const writer = log.bindWriteGuard(scope, key, () => true);
    log.append(scope, key, { owner: 'current' });
    await log.flush();
    current.dispose();
    writer.dispose();
    await log.drainRetirements();
    expect(new TextDecoder().decode(await storage.read(scope, key))).toBe('{"owner":"current"}\n');
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('dropping 1 unflushed record'));
  },
);

it('rechecks authority for a new batch queued behind an in-flight append', async () => {
  const storage = new InMemoryStorageService();
  const log = new AppendLogStore(storage);
  const append = storage.append.bind(storage);
  let allowed = true;
  const binding = log.bindWriteGuard(scope, key, () => allowed);
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  onTestFinished(() => {
    warn.mockRestore();
    binding.dispose();
    log.dispose();
  });
  vi.spyOn(storage, 'append').mockImplementationOnce(async (...args) => {
    await append(...args);
    allowed = false;
    log.append(scope, key, { n: 2 });
  });
  log.append(scope, key, { n: 1 });
  await log.flush();
  expect(new TextDecoder().decode(await storage.read(scope, key))).toBe('{"n":1}\n');
  allowed = true;
  await log.flush();
  expect(new TextDecoder().decode(await storage.read(scope, key))).toBe('{"n":1}\n{"n":2}\n');
});

it('checks a queued rewrite at commit time and leaves the previous version intact on rejection', async () => {
  const storage = new InMemoryStorageService();
  const log = new AppendLogStore(storage);
  const initial = [{ n: 1 }];
  await log.rewrite(scope, key, initial);
  let allowed = true;
  const binding = log.bindWriteGuard(scope, key, () => allowed);
  onTestFinished(() => {
    binding.dispose();
    log.dispose();
  });
  const rewrite = log.rewrite(scope, key, [{ n: 2 }]);
  allowed = false;
  await expect(rewrite).rejects.toMatchObject({ code: 'storage.locked' });
  expect(new TextDecoder().decode(await storage.read(scope, key))).toBe('{"n":1}\n');
  allowed = true;
  await log.rewrite(scope, key, [{ n: 3 }]);
  expect(new TextDecoder().decode(await storage.read(scope, key))).toBe('{"n":3}\n');
});

it('detects an atomic replacement of equal length and accepts the next read and local commits', async () => {
  const home = await mkdtemp(join(tmpdir(), 'append-log-revision-'));
  const storage = new FileStorageService(home);
  const log = new AppendLogStore(storage);
  onTestFinished(async () => {
    log.dispose();
    await rm(home, { recursive: true, force: true });
  });
  await log.rewrite(scope, key, [{ n: 1 }]);
  expect(log.externallyModified(scope, key)).toBe(false);
  const replacement = join(home, 'replacement');
  await writeFile(replacement, '{"n":2}\n');
  await rename(replacement, storage.pathFor(scope, key));
  expect(log.externallyModified(scope, key)).toBe(true);
  const seen: unknown[] = [];
  for await (const record of log.read(scope, key)) seen.push(record);
  expect(seen).toEqual([{ n: 2 }]);
  expect(log.externallyModified(scope, key)).toBe(false);
  log.append(scope, key, { n: 3 });
  await log.flush();
  expect(log.externallyModified(scope, key)).toBe(false);
});

it('keeps guarded journals durable across concurrent sessions when only file metadata changes', async () => {
  const home = await mkdtemp(join(tmpdir(), 'append-log-meta-'));
  const storage = new FileStorageService(home);
  const log = new AppendLogStore(storage);
  const sessionScope = 'sessions/wd_fixture/session_alpha';
  const scopes = [
    `${sessionScope}/agents/main`,
    `${sessionScope}/agents/sub-a`,
    'sessions/wd_fixture/session_beta/agents/main',
  ];
  const holders = scopes.map((scope) => log.acquire(scope, key));
  const bindings = scopes.map((scope) => log.bindWriteGuard(scope, key, () => true));
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  onTestFinished(async () => {
    for (const holder of holders) holder.dispose();
    for (const binding of bindings) binding.dispose();
    await log.drainRetirements();
    warn.mockRestore();
    log.dispose();
    await rm(home, { recursive: true, force: true });
  });

  for (const scope of scopes) await log.rewrite(scope, key, [{ init: true }]);
  for (let round = 1; round <= 15; round++) {
    for (const scope of scopes) {
      log.append(scope, key, { round });
      await chmod(storage.pathFor(scope, key), round % 2 === 0 ? 0o600 : 0o640);
    }
    expect(log.externallyModified(scopes[0]!, key)).toBe(false);
    await log.flush();
  }

  expect(log.unflushedCount(`${sessionScope}/`)).toBe(0);
  expect(warn).not.toHaveBeenCalledWith(expect.stringContaining('write guard declined'));
  for (const scope of scopes) {
    expect(log.externallyModified(scope, key)).toBe(false);
    const seen: unknown[] = [];
    for await (const record of log.read(scope, key)) seen.push(record);
    expect(seen).toEqual([{ init: true }, ...Array.from({ length: 15 }, (_, i) => ({ round: i + 1 }))]);
  }
});

it('still detects an external truncation while a write guard is bound', async () => {
  const home = await mkdtemp(join(tmpdir(), 'append-log-truncate-'));
  const storage = new FileStorageService(home);
  const log = new AppendLogStore(storage);
  const holder = log.acquire(scope, key);
  const binding = log.bindWriteGuard(scope, key, () => true);
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  onTestFinished(async () => {
    holder.dispose();
    binding.dispose();
    await log.drainRetirements();
    warn.mockRestore();
    log.dispose();
    await rm(home, { recursive: true, force: true });
  });

  await log.rewrite(scope, key, [{ n: 1 }, { n: 2 }]);
  expect(log.externallyModified(scope, key)).toBe(false);
  await truncate(storage.pathFor(scope, key), 4);
  expect(log.externallyModified(scope, key)).toBe(true);
  log.append(scope, key, { n: 3 });
  await log.flush();
  expect(await storage.size(scope, key)).toBe(4);
});

it('reports unflushed records while guarded and after records are dropped on close', async () => {
  const storage = new InMemoryStorageService();
  const log = new AppendLogStore(storage);
  const sessionPrefix = 'sessions/wd_fixture/session_alpha/agents/';
  const mainScope = `${sessionPrefix}main`;
  const subScope = `${sessionPrefix}sub-a`;
  const otherScope = 'sessions/wd_fixture/session_beta/agents/main';
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  onTestFinished(() => {
    warn.mockRestore();
    log.dispose();
  });

  let mainAllowed = false;
  const mainHolder = log.acquire(mainScope, key);
  const mainBinding = log.bindWriteGuard(mainScope, key, () => mainAllowed);
  log.append(mainScope, key, { n: 1 });
  log.append(mainScope, key, { n: 2 });
  await log.flush();

  const subHolder = log.acquire(subScope, key);
  const subBinding = log.bindWriteGuard(subScope, key, () => false);
  log.append(subScope, key, { n: 10 });
  await log.flush();

  expect(log.unflushedCount(sessionPrefix)).toBe(3);

  mainAllowed = true;
  await log.flush();
  expect(log.unflushedCount(sessionPrefix)).toBe(1);
  expect(new TextDecoder().decode(await storage.read(mainScope, key))).toBe('{"n":1}\n{"n":2}\n');

  subHolder.dispose();
  subBinding.dispose();
  await log.drainRetirements();
  expect(log.unflushedCount(sessionPrefix)).toBe(1);
  expect(log.unflushedCount(otherScope)).toBe(0);

  mainHolder.dispose();
  mainBinding.dispose();
  await log.drainRetirements();
});

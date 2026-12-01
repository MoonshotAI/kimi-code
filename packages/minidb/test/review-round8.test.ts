// test/review-round8.test.ts
//
// Regression tests for the review round covering:
//   - compaction rotation recovery (a failed rotation must re-attach the
//     Windows value reader; a store rollback during the run must abandon the
//     rotation instead of remapping stale pointers),
//   - the RESP front-end (listen failures, binary-safe values, DEL/EXISTS
//     arity, the SIGINT listener),
//   - the write path (expire()'s read-modify-write window, a refreshSize()
//     failure inside the in-place recovery),
//   - the cluster open path (read-only opens must not create anything; the
//     meta temp file must be unique per attempt).

import { afterEach, expect, spyOn, test } from 'bun:test';
import type { PathLike } from 'node:fs';
import fs from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';

import { ClusterDb, shardDirName } from '../src/cluster/index.js';
import { CLUSTER_META_FILE } from '../src/cluster/utils.js';
import { MiniDb } from '../src/index.js';
import { startServer } from '../src/server.js';
import * as snapshot from '../src/snapshot.js';
import { barrier, deferred, rmrf, tmpDir, waitFor } from './helpers.js';

const restores: (() => void)[] = [];

function patch(owner: object, key: string, value: unknown): void {
  const target = owner as unknown as Record<string, unknown>;
  const original = target[key];
  target[key] = value;
  restores.push(() => {
    target[key] = original;
  });
}

afterEach(() => {
  while (restores.length > 0) restores.pop()!();
});

// ── F1: a failed rotation must not leave the value reader closed ───────────

test('rotation: a WAL rename failure in disk mode re-attaches the reader and reads stay correct', async () => {
  let armed = false;
  const realRename = fs.rename;
  patch(fs, 'rename', (async (src: PathLike, dst: PathLike): Promise<void> => {
    // Fail only the db.wal.tmp → db.wal rename: the new snapshot is already in
    // place, so this is the intermediate "new snapshot + old full WAL" state.
    if (armed && String(src).endsWith('db.wal.tmp') && String(dst).endsWith('db.wal')) {
      armed = false;
      throw Object.assign(new Error('injected rename failure'), { code: 'EIO' });
    }
    await realRename(src, dst as never);
  }) as typeof fs.rename);

  const dir = await tmpDir('minidb-f1-');
  try {
    const opts = {
      dir,
      valueCodec: 'string' as const,
      valueMode: 'disk' as const,
      fsyncPolicy: 'no' as const,
      compactThresholdBytes: 1 << 30,
      indexGenerations: false,
    };
    const db = await MiniDb.open<string>(opts);
    const N = 50;
    for (let i = 0; i < N; i++) await db.set(`k${i}`, `v${i}`);
    // A first successful compaction moves every record into db.snapshot.
    await db.compact();
    // Half the keys are rewritten, so the second rotation has both
    // snapshot-backed and WAL-backed pointers to reconcile.
    for (let i = 0; i < N / 2; i++) await db.set(`k${i}`, `v${i}-wal`);

    armed = true;
    await expect(db.compact()).rejects.toThrow(/injected rename failure/);
    expect(db.stats.compactions).toBe(1);
    expect(db.stats.compactErrors).toBe(1);

    const reader = db.valueReader as unknown as {
      snapshotFd: number | null;
      walFd: number | null;
    };
    expect(reader.snapshotFd, 'the snapshot handle must be attached again').not.toBe(null);
    expect(reader.walFd, 'the WAL handle must be attached again').not.toBe(null);

    for (let i = 0; i < N; i++) {
      expect(db.get(`k${i}`), `k${i} after the failed rotation`).toBe(
        i < N / 2 ? `v${i}-wal` : `v${i}`,
      );
    }

    await db.set('post', 'still-writable');
    await db.compact();
    expect(db.stats.compactions).toBe(2);
    await db.close();

    const reopened = await MiniDb.open<string>(opts);
    expect(reopened.size).toBe(N + 1);
    expect(reopened.get('k0')).toBe('v0-wal');
    expect(reopened.get(`k${N - 1}`)).toBe(`v${N - 1}`);
    expect(reopened.get('post')).toBe('still-writable');
    await reopened.close();
  } finally {
    await rmrf(dir);
  }
});

// ── F2: a store rollback during the run abandons the rotation ──────────────

test('compaction: a WAL rollback during the snapshot phase abandons the rotation', async () => {
  const snapshotEntered = deferred<void>();
  const releaseSnapshot = deferred<void>();
  const snapshotDone = deferred<void>();
  const realWriteSnapshot = snapshot.writeSnapshot;
  const spy = spyOn(snapshot, 'writeSnapshot').mockImplementation(
    async (...args: Parameters<typeof realWriteSnapshot>) => {
      snapshotEntered.resolve();
      await releaseSnapshot.promise;
      const res = await realWriteSnapshot(...args);
      snapshotDone.resolve();
      return res;
    },
  );
  restores.push(() => spy.mockRestore());

  const dir = await tmpDir('minidb-f2-');
  try {
    const db = await MiniDb.open<string>({
      dir,
      valueCodec: 'string',
      valueMode: 'disk',
      fsyncPolicy: 'no',
      compactThresholdBytes: 1 << 30,
      indexGenerations: false,
    });
    const N = 50;
    for (let i = 0; i < N; i++) await db.set(`k${i}`, `v${i}`);

    // The compaction's SECOND flush is the pre-copy flush that follows the
    // snapshot; park it so the rollback can complete before the rotation.
    const flushGate = barrier(db.wal, 'flush', 2);
    restores.push(() => flushGate.restore());

    const fh = (
      db as unknown as { wal: { fh: { writev: (...a: unknown[]) => Promise<unknown> } } }
    ).wal.fh;
    const origWritev = fh.writev.bind(fh);
    const writevEntered = deferred<void>();
    const releaseWritev = deferred<void>();
    let boom = true;
    fh.writev = async (...a: unknown[]) => {
      if (!boom) return origWritev(...a);
      boom = false;
      writevEntered.resolve();
      await releaseWritev.promise;
      throw new Error('injected WAL failure');
    };
    restores.push(() => {
      fh.writev = origWritev;
    });

    const compaction = db.compact();
    await snapshotEntered.promise;

    // The write applies (the store now holds the new value) and only then
    // fails at the WAL, rolling k0 back to its pre-fence record.
    const failing = db.set('k0', 'NEW').then(
      () => null,
      (e: unknown) => e,
    );
    await writevEntered.promise;

    releaseSnapshot.resolve();
    await snapshotDone.promise; // the snapshot recorded k0 = NEW
    await flushGate.entered; // the compaction is parked before the rotation

    releaseWritev.resolve();
    expect(String(await failing)).toMatch(/injected WAL failure/);
    await waitFor(() => db.wal.poison === null, 'the in-place WAL recovery to clear the poison');

    flushGate.release();
    await expect(compaction).rejects.toThrow(/rolled the store back/);
    expect(db.stats.compactions).toBe(0);
    expect(db.stats.compactErrors).toBe(1);
    expect(db.get('k0'), 'the rolled-back key keeps its pre-fence value').toBe('v0');

    await db.set('post', 'ok');
    await db.compact();
    expect(db.stats.compactions).toBe(1);
    expect(db.get('k0')).toBe('v0');
    expect(db.get('post')).toBe('ok');
    await db.close();

    const reopened = await MiniDb.open<string>({
      dir,
      valueCodec: 'string',
      valueMode: 'disk',
      fsyncPolicy: 'no',
    });
    expect(reopened.size).toBe(N + 1);
    expect(reopened.get('k0')).toBe('v0');
    expect(reopened.get('post')).toBe('ok');
    await reopened.close();
  } finally {
    await rmrf(dir);
  }
});

// ── RESP helpers ───────────────────────────────────────────────────────────

function encode(...args: (string | Buffer)[]): Buffer {
  const parts: Buffer[] = [Buffer.from(`*${args.length}\r\n`)];
  for (const a of args) {
    const b = Buffer.isBuffer(a) ? a : Buffer.from(a);
    parts.push(Buffer.from(`$${b.length}\r\n`), b, Buffer.from('\r\n'));
  }
  return Buffer.concat(parts);
}

function connect(port: number): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const sock = net.connect(port, '127.0.0.1');
    sock.once('connect', () => resolve(sock));
    sock.once('error', reject);
  });
}

/** Send one command and accumulate reply bytes until `expected` is satisfied. */
function request(sock: net.Socket, cmd: Buffer, expected: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    let acc = Buffer.alloc(0);
    const timer = setTimeout(
      () => reject(new Error(`timed out waiting for a reply; got ${acc.toString('latin1')}`)),
      10_000,
    );
    const onData = (d: Buffer): void => {
      acc = Buffer.concat([acc, d]);
      if (acc.length >= expected.length) {
        clearTimeout(timer);
        sock.off('data', onData);
        resolve(acc.subarray(0, expected.length));
      }
    };
    sock.on('data', onData);
    sock.write(cmd);
  });
}

function sendText(sock: net.Socket, ...args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    let acc = '';
    const timer = setTimeout(() => reject(new Error(`timed out; got ${acc}`)), 10_000);
    const onData = (d: Buffer): void => {
      acc += d.toString();
      if (acc.includes('\r\n')) {
        clearTimeout(timer);
        sock.off('data', onData);
        resolve(acc.slice(0, acc.indexOf('\r\n') + 2));
      }
    };
    sock.on('data', onData);
    sock.write(encode(...args));
  });
}

// ── F3: a listen failure rejects instead of crashing the process ───────────

test('startServer rejects when the port is taken and releases the database', async () => {
  const dirA = await tmpDir('minidb-f3a-');
  const dirB = await tmpDir('minidb-f3b-');
  const first = await startServer({ dir: dirA, port: 0, fsyncPolicy: 'no' });
  try {
    let error: unknown;
    try {
      await startServer({ dir: dirB, port: first.port, fsyncPolicy: 'no' });
    } catch (e) {
      error = e;
    }
    expect(error, 'the second startServer must reject').toBeTruthy();
    expect(String((error as NodeJS.ErrnoException).code)).toBe('EADDRINUSE');
    // The rejected open must not strand dirB behind a leaked instance's lock.
    const probe = await MiniDb.open({ dir: dirB, valueCodec: 'buffer', fsyncPolicy: 'no' });
    await probe.close();
  } finally {
    await first.close();
    await rmrf(dirA);
    await rmrf(dirB);
  }
});

// ── F4: SET / ECHO / PING must be binary-safe ──────────────────────────────

test('RESP: SET / GET / ECHO / PING preserve non-UTF-8 bytes', async () => {
  const dir = await tmpDir('minidb-f4-');
  const srv = await startServer({ dir, port: 0, fsyncPolicy: 'no' });
  try {
    const sock = await connect(srv.port);
    const raw = Buffer.from([0xff, 0xfe, 0x00, 0x80, 0x41]);
    const bulk = (b: Buffer): Buffer =>
      Buffer.concat([Buffer.from(`$${b.length}\r\n`), b, Buffer.from('\r\n')]);

    expect(await request(sock, encode('SET', 'bin', raw), Buffer.from('+OK\r\n'))).toEqual(
      Buffer.from('+OK\r\n'),
    );
    expect(await request(sock, encode('GET', 'bin'), bulk(raw))).toEqual(bulk(raw));
    expect(await request(sock, encode('ECHO', raw), bulk(raw))).toEqual(bulk(raw));
    expect(await request(sock, encode('PING', raw), bulk(raw))).toEqual(bulk(raw));
    expect(
      await request(
        sock,
        encode('MSET', 'm1', raw),
        Buffer.from('+OK\r\n'),
      ),
    ).toEqual(Buffer.from('+OK\r\n'));
    expect(await request(sock, encode('GET', 'm1'), bulk(raw))).toEqual(bulk(raw));
    sock.end();
  } finally {
    await srv.close();
    await rmrf(dir);
  }
});

// ── F5: DEL / EXISTS arity and multi-key counting ──────────────────────────

test('RESP: DEL and EXISTS enforce arity and EXISTS counts every key', async () => {
  const dir = await tmpDir('minidb-f5-');
  const srv = await startServer({ dir, port: 0, fsyncPolicy: 'no' });
  try {
    const sock = await connect(srv.port);
    expect(await sendText(sock, 'DEL')).toMatch(/^-ERR wrong number of arguments for 'del'/);
    expect(await sendText(sock, 'EXISTS')).toMatch(/^-ERR wrong number of arguments for 'exists'/);

    await sendText(sock, 'MSET', 'a', '1', 'b', '2');
    expect(await sendText(sock, 'EXISTS', 'a', 'b', 'z')).toBe(':2\r\n');
    expect(await sendText(sock, 'EXISTS', 'z', 'y')).toBe(':0\r\n');
    // Redis counts repeated keys once per occurrence.
    expect(await sendText(sock, 'EXISTS', 'a', 'a')).toBe(':2\r\n');
    sock.end();
  } finally {
    await srv.close();
    await rmrf(dir);
  }
});

// ── F6: the SIGINT listener is removed and a close() rejection is handled ──

test('startServer removes its SIGINT listener when the server closes', async () => {
  const before = process.listenerCount('SIGINT');
  const dir = await tmpDir('minidb-f6-');
  const srv = await startServer({ dir, port: 0, fsyncPolicy: 'no' });
  expect(process.listenerCount('SIGINT')).toBe(before + 1);
  await srv.close();
  await waitFor(
    () => process.listenerCount('SIGINT') === before,
    'the SIGINT listener to be removed',
  );
  await rmrf(dir);
});

test('startServer handles a close() rejection from its SIGINT handler', async () => {
  const dir = await tmpDir('minidb-f6b-');
  const srv = await startServer({ dir, port: 0, fsyncPolicy: 'no' });
  const listeners = process.listeners('SIGINT');
  const handler = listeners[listeners.length - 1] as () => void;
  const realClose = srv.db.close.bind(srv.db);
  srv.db.close = async () => {
    throw new Error('injected close failure');
  };
  const realExit = process.exit;
  let exitCode: number | undefined;
  (process as unknown as { exit: (code?: number) => never }).exit = ((code?: number) => {
    exitCode = code;
    return undefined as never;
  }) as typeof process.exit;
  const unhandled: unknown[] = [];
  const onUnhandled = (e: unknown): void => {
    unhandled.push(e);
  };
  process.on('unhandledRejection', onUnhandled);
  try {
    handler();
    await new Promise((r) => setTimeout(r, 100));
    expect(unhandled.length, 'the close() rejection must be handled').toBe(0);
    expect(exitCode, 'a failed shutdown exits non-zero').toBe(1);
  } finally {
    process.off('unhandledRejection', onUnhandled);
    (process as unknown as { exit: typeof realExit }).exit = realExit;
    srv.db.close = realClose;
    await realClose();
    await rmrf(dir);
  }
});

// ── F7: expire() must not overwrite a set that committed while it waited ───

test('expire() re-reads the record after the recovery gate', async () => {
  const dir = await tmpDir('minidb-f7-');
  try {
    const db = await MiniDb.open<string>({
      dir,
      valueCodec: 'string',
      fsyncPolicy: 'no',
      compactThresholdBytes: 1 << 30,
    });
    await db.set('k', 'old');

    const tracker = (
      db as unknown as {
        walGroups: { walRecoveryIdle: boolean; walRecoveryChain: Promise<void> };
      }
    ).walGroups;
    const gate = deferred<void>();
    tracker.walRecoveryChain = gate.promise;
    tracker.walRecoveryIdle = false;

    const expiring = db.expire('k', 60_000);
    // Let expire() reach — and park on — the recovery gate.
    await new Promise((r) => setImmediate(r));

    // A concurrent set commits while expire() is parked.
    tracker.walRecoveryIdle = true;
    await db.set('k', 'NEW');

    gate.resolve();
    expect(await expiring).toBe(true);
    expect(db.get('k'), 'the concurrent set must survive expire()').toBe('NEW');
    expect(db.ttl('k') > 0, 'expire() still applied the TTL').toBeTruthy();
    await db.close();
  } finally {
    await rmrf(dir);
  }
});

// ── F8: a refreshSize() failure parks the instance in writeDisabled ────────

test('in-place recovery: a refreshSize() failure disables writes instead of re-running recovery', async () => {
  const dir = await tmpDir('minidb-f8-');
  try {
    const db = await MiniDb.open<string>({
      dir,
      valueCodec: 'string',
      fsyncPolicy: 'no',
      compactThresholdBytes: 1 << 30,
    });
    await db.set('k', 'v');

    const wal = db.wal;
    const realRefresh = wal.refreshSize.bind(wal);
    let refreshCalls = 0;
    wal.refreshSize = async () => {
      refreshCalls++;
      throw new Error('injected refreshSize failure');
    };

    const fh = (
      db as unknown as { wal: { fh: { writev: (...a: unknown[]) => Promise<unknown> } } }
    ).wal.fh;
    const origWritev = fh.writev.bind(fh);
    let boom = true;
    fh.writev = async (...a: unknown[]) => {
      if (boom) {
        boom = false;
        throw new Error('injected WAL failure');
      }
      return origWritev(...a);
    };

    await expect(db.set('bad', 'x')).rejects.toThrow(/injected WAL failure/);
    await waitFor(() => refreshCalls >= 1, 'the in-place recovery to reach refreshSize');

    let error: unknown;
    try {
      await db.set('after', 'y');
    } catch (e) {
      error = e;
    }
    expect(String((error as { code?: string } | undefined)?.code)).toBe('WAL_WRITE_DISABLED');
    expect(refreshCalls, 'recovery must not re-run for every later write').toBe(1);

    fh.writev = origWritev;
    wal.refreshSize = realRefresh;
    await db.close();
  } finally {
    await rmrf(dir);
  }
});

// ── F9: a read-only cluster open must not create anything ──────────────────

test('ClusterDb read-only open never creates the root, the meta file or shard dirs', async () => {
  const parent = await tmpDir('minidb-f9-');
  const dir = path.join(parent, 'cluster');
  try {
    let error: unknown;
    try {
      await ClusterDb.open({ dir, readOnly: true, shardCount: 2 });
    } catch (e) {
      error = e;
    }
    expect(String((error as NodeJS.ErrnoException | undefined)?.code)).toBe('ENOENT');
    let created = true;
    try {
      await fs.stat(dir);
    } catch {
      created = false;
    }
    expect(created, 'a read-only open must not create the cluster directory').toBe(false);

    const writer = await ClusterDb.open({ dir, shardCount: 2 });
    await writer.close();
    const shard = path.join(dir, shardDirName(0, 2));
    await fs.rm(shard, { recursive: true, force: true });

    let error2: unknown;
    try {
      await ClusterDb.open({ dir, readOnly: true });
    } catch (e) {
      error2 = e;
    }
    expect(String((error2 as NodeJS.ErrnoException | undefined)?.code)).toBe('ENOENT');
    let recreated = true;
    try {
      await fs.stat(shard);
    } catch {
      recreated = false;
    }
    expect(recreated, 'a read-only open must not recreate a missing shard dir').toBe(false);
  } finally {
    await rmrf(parent);
  }
});

// ── F10: concurrent opens must not share the meta temp file ────────────────

test('concurrent ClusterDb.open calls in one process do not share the meta temp', async () => {
  const dir = await tmpDir('minidb-f10-');
  const realWriteFile = fs.writeFile;
  const realLink = fs.link;
  const realUnlink = fs.unlink;
  const secondWrote = deferred<void>();
  const firstUnlinked = deferred<void>();
  const isMetaTmp = (p: unknown): boolean => String(p).includes(`${CLUSTER_META_FILE}.tmp-`);
  let writes = 0;
  let links = 0;
  patch(fs, 'writeFile', (async (p: PathLike, data: never, ...rest: never[]) => {
    const r = await realWriteFile(p, data, ...(rest as []));
    if (isMetaTmp(p) && ++writes === 2) secondWrote.resolve();
    return r;
  }) as unknown as typeof fs.writeFile);
  patch(fs, 'link', (async (from: PathLike, to: PathLike) => {
    links++;
    // The winner links only once the loser has written its own temp, and the
    // loser links only after the winner's `finally` unlink — with a shared
    // temp name that ordering makes the loser's link fail with ENOENT.
    if (links === 1) await secondWrote.promise;
    else await firstUnlinked.promise;
    return realLink(from, to);
  }) as typeof fs.link);
  patch(fs, 'unlink', (async (p: PathLike) => {
    const r = await realUnlink(p);
    if (isMetaTmp(p)) firstUnlinked.resolve();
    return r;
  }) as typeof fs.unlink);

  try {
    const opened = await Promise.all([
      ClusterDb.open({ dir, shardCount: 1 }),
      ClusterDb.open({ dir, shardCount: 1 }),
    ]);
    for (const db of opened) await db.close();
  } finally {
    await rmrf(dir);
  }
});

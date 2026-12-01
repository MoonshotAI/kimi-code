import { afterEach, describe, expect, it } from 'bun:test';
import { mkdtemp, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  SuperAgentLockError,
  acquireSuperAgentLock,
  type SuperAgentLockHolder,
} from '#/features/superAgent/store/lock';

const dirs: string[] = [];

async function lockPath(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'superagent-lock-'));
  dirs.push(dir);
  return join(dir, 'lock');
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

function sleep(ms: number): Promise<void> {
  return new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected the operation to reject, but it resolved');
}

async function holderOf(path: string): Promise<SuperAgentLockHolder> {
  return JSON.parse(await readFile(path, 'utf8')) as SuperAgentLockHolder;
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

describe('acquireSuperAgentLock', () => {
  it('records pid, host and a token, then removes the file on release', async () => {
    const path = await lockPath();
    const lock = await acquireSuperAgentLock(path, {
      pid: 4242,
      host: 'test-host',
      heartbeatMs: 0,
    });

    const holder = await holderOf(path);
    expect(holder.pid).toBe(4242);
    expect(holder.host).toBe('test-host');
    expect(holder.token).toBe(lock.token);
    expect(typeof holder.at).toBe('number');

    await lock.release();
    expect(await exists(path)).toBe(false);
  });

  it('serialises contenders and reports superagent.locked with the holder', async () => {
    const path = await lockPath();
    const first = await acquireSuperAgentLock(path, {
      pid: 1111,
      host: 'first-host',
      heartbeatMs: 0,
    });

    const error = await rejection(
      acquireSuperAgentLock(path, { heartbeatMs: 0, acquireTimeoutMs: 60, pollMs: 5 }),
    );

    expect(error).toBeInstanceOf(SuperAgentLockError);
    expect((error as SuperAgentLockError).code).toBe('superagent.locked');
    expect((error as SuperAgentLockError).holder?.pid).toBe(1111);
    expect((error as SuperAgentLockError).message).toContain('first-host');

    await first.release();
    const second = await acquireSuperAgentLock(path, { heartbeatMs: 0 });
    await second.release();
  });

  it('reclaims a stale lock and keeps the new holder after the old one releases', async () => {
    const path = await lockPath();
    const stale = await acquireSuperAgentLock(path, { staleMs: 40, heartbeatMs: 0 });
    await sleep(80);

    const fresh = await acquireSuperAgentLock(path, {
      staleMs: 40,
      heartbeatMs: 0,
      acquireTimeoutMs: 400,
    });

    const lost = await rejection(stale.assertHeld());
    expect(lost).toBeInstanceOf(SuperAgentLockError);

    await stale.release();
    await fresh.assertHeld();
    expect((await holderOf(path)).token).toBe(fresh.token);

    await fresh.release();
    expect(await exists(path)).toBe(false);
  });

  it('reclaims an unreadable lock file once it is old enough', async () => {
    const path = await lockPath();
    await writeFile(path, 'not a lock file');
    const past = new Date(Date.now() - 60_000);
    await utimes(path, past, past);

    const lock = await acquireSuperAgentLock(path, {
      staleMs: 1_000,
      heartbeatMs: 0,
      acquireTimeoutMs: 400,
    });

    expect((await holderOf(path)).token).toBe(lock.token);
    await lock.release();
  });

  it('keeps a live lock fresh through its heartbeat', async () => {
    const path = await lockPath();
    const live = await acquireSuperAgentLock(path, { staleMs: 150, heartbeatMs: 20 });
    const holder = await holderOf(path);
    expect(holder.heartbeat).toBeDefined();

    await sleep(350);

    const error = await rejection(
      acquireSuperAgentLock(path, {
        staleMs: 150,
        heartbeatMs: 20,
        acquireTimeoutMs: 60,
        pollMs: 5,
      }),
    );
    expect((error as SuperAgentLockError).code).toBe('superagent.locked');

    await live.release();
    const next = await acquireSuperAgentLock(path, { staleMs: 150, heartbeatMs: 20 });
    await next.release();
  });

  it('refreshes the heartbeat file on demand', async () => {
    const path = await lockPath();
    const lock = await acquireSuperAgentLock(path, { heartbeatMs: 600_000 });
    const holder = await holderOf(path);
    const heartbeat = holder.heartbeat;
    expect(heartbeat).toBeDefined();
    if (heartbeat === undefined) throw new Error('missing heartbeat path');

    const past = new Date(Date.now() - 60_000);
    await utimes(heartbeat, past, past);
    await lock.refresh();

    const refreshed = await stat(heartbeat);
    expect(Date.now() - refreshed.mtimeMs).toBeLessThan(5_000);
    await lock.release();
    expect(await exists(heartbeat)).toBe(false);
  });
});

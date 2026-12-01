import { afterEach, describe, expect, it } from 'bun:test';
import { mkdtemp, open, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { readJournal, type JournalEvent } from '#/features/superAgent/store/journal';
import {
  SUPERAGENT_SCHEMA_VERSION,
  createInitialState,
  createSourceState,
} from '#/features/superAgent/store/state';
import {
  SUPERAGENT_CORRUPT_HEALTH_KEY,
  SUPERAGENT_CORRUPT_STATE_PREFIX,
  SUPERAGENT_JOURNAL_FILE,
  SUPERAGENT_LOCK_FILE,
  SUPERAGENT_STATE_FILE,
  SuperAgentStoreError,
  createSuperAgentStore,
} from '#/features/superAgent/store/store';

const dirs: string[] = [];

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'superagent-store-'));
  dirs.push(dir);
  return dir;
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

function stateWith(seq: number) {
  return { ...createInitialState(), lastEventSeq: seq };
}

describe('SuperAgentStore state file', () => {
  it('round-trips the state through state.json', async () => {
    const dir = await tempDir();
    const store = createSuperAgentStore({ dir });
    const state = {
      ...createInitialState(),
      sources: {
        inbox: createSourceState({
          id: 'inbox',
          kind: 'local-inbox',
          config: { dir: join(dir, 'inbox') },
          now: 10,
        }),
      },
    };

    await store.save(state);
    const loaded = await store.load();
    await store.close();

    expect(loaded.state).toEqual(state);
    expect(loaded.replayed).toEqual([]);
    expect(loaded.tornTail).toBe(false);
    const raw = JSON.parse(await readFile(join(dir, SUPERAGENT_STATE_FILE), 'utf8')) as unknown;
    expect(raw).toEqual(state);
  });

  it('creates an initial state when no state file exists yet', async () => {
    const dir = await tempDir();
    const store = createSuperAgentStore({ dir });

    const loaded = await store.load();

    expect(loaded.state).toEqual(createInitialState());
    expect(loaded.state.schemaVersion).toBe(SUPERAGENT_SCHEMA_VERSION);
    await store.close();
  });

  it('normalises a state file written before schemaVersion existed', async () => {
    const dir = await tempDir();
    await writeFile(
      join(dir, SUPERAGENT_STATE_FILE),
      JSON.stringify({ lastEventSeq: 4, sources: {}, tickets: {}, policy: undefined }),
    );
    const store = createSuperAgentStore({ dir });

    const loaded = await store.load();

    expect(loaded.state.schemaVersion).toBe(SUPERAGENT_SCHEMA_VERSION);
    expect(loaded.state.lastEventSeq).toBe(4);
    expect(loaded.state.attentions).toEqual({});
    await store.close();
  });

  it('recovers a corrupt state file and still rejects a newer schema', async () => {
    const dir = await tempDir();
    const path = join(dir, SUPERAGENT_STATE_FILE);
    const store = createSuperAgentStore({ dir, now: () => 5_000 });

    await writeFile(path, '{ not json');
    const recovered = await store.load();
    expect(recovered.corrupt?.replayed).toBe(0);
    expect(recovered.corrupt?.path ?? '').toContain(SUPERAGENT_CORRUPT_STATE_PREFIX);
    expect(await readFile(recovered.corrupt?.path ?? '', 'utf8')).toBe('{ not json');
    expect(recovered.state.health[SUPERAGENT_CORRUPT_HEALTH_KEY]?.state).toBe('error');
    expect(recovered.replayed).toEqual([]);

    await writeFile(path, JSON.stringify({ schemaVersion: 99, lastEventSeq: 0 }));
    const newer = await rejection(store.load());
    expect(newer).toBeInstanceOf(SuperAgentStoreError);
    expect((newer as SuperAgentStoreError).code).toBe('superagent.schema');

    await store.close();
  });

  it('refuses work after close', async () => {
    const dir = await tempDir();
    const store = createSuperAgentStore({ dir });
    await store.save(createInitialState());
    await store.close();

    const error = await rejection(store.load());
    expect(error).toBeInstanceOf(SuperAgentStoreError);
    expect((error as SuperAgentStoreError).code).toBe('superagent.closed');
    await store.close();
  });
});

describe('SuperAgentStore journal', () => {
  it('assigns monotonically increasing sequence numbers', async () => {
    const dir = await tempDir();
    const store = createSuperAgentStore({ dir, now: () => 1_000 });
    await store.save(createInitialState());

    const opened = await store.appendEvent('ticket.opened', { ticket: 't1' });
    const reported = await store.appendEvent('ticket.reported', { ticket: 't1' });
    await store.save({ ...createInitialState(), lastEventSeq: reported.seq });

    expect(opened).toEqual({
      seq: 1,
      at: 1_000,
      type: 'ticket.opened',
      payload: { ticket: 't1' },
    });
    expect(reported.seq).toBe(2);

    const loaded = await store.load();
    expect(loaded.replayed).toEqual([]);
    expect(loaded.state.lastEventSeq).toBe(2);

    const next = await store.appendEvent('ticket.closed');
    expect(next.seq).toBe(3);
    await store.close();
  });

  it('appends events before any state file exists', async () => {
    const dir = await tempDir();
    const store = createSuperAgentStore({ dir, now: () => 7 });

    const appended = await store.appendEvent('source.polled', { source: 'inbox' });
    const loaded = await store.load();

    expect(appended.seq).toBe(1);
    expect(loaded.state.lastEventSeq).toBe(0);
    expect(loaded.replayed).toEqual([appended]);
    await store.close();
  });

  it('replays events a crash left unapplied to the state', async () => {
    const dir = await tempDir();
    const first = createSuperAgentStore({ dir, now: () => 5 });
    await first.save(createInitialState());
    const queued = await first.appendEvent('eval.queued', { eval: 'e1' });
    const decided = await first.appendEvent('eval.decided', { eval: 'e1' });
    await first.close();

    const second = createSuperAgentStore({ dir });
    const loaded = await second.load();

    expect(loaded.state.lastEventSeq).toBe(0);
    expect(loaded.replayed.map((entry) => entry.seq)).toEqual([queued.seq, decided.seq]);
    expect(loaded.replayed[1]?.payload).toEqual({ eval: 'e1' });

    const opened = await second.appendEvent('ticket.opened');
    expect(opened.seq).toBe(3);
    await second.save({ ...loaded.state, lastEventSeq: opened.seq });
    const after = await second.load();
    expect(after.replayed).toEqual([]);
    await second.close();
  });

  it('tolerates a torn tail and heals it before the next append', async () => {
    const dir = await tempDir();
    const store = createSuperAgentStore({ dir });
    await store.save(createInitialState());
    await store.close();

    const path = join(dir, SUPERAGENT_JOURNAL_FILE);
    await writeFile(path, '{"seq":1,"at":1,"type":"first","payload":{}}\n{"seq":2,"at":2,"ty');

    const reader = createSuperAgentStore({ dir });
    const loaded = await reader.load();
    expect(loaded.tornTail).toBe(true);
    expect(loaded.replayed.map((entry) => entry.seq)).toEqual([1]);

    const appended = await reader.appendEvent('second');
    expect(appended.seq).toBe(2);

    const healed = await readJournal(path, 0);
    expect(healed.tornTail).toBe(false);
    expect(healed.events.map((entry) => entry.type)).toEqual(['first', 'second']);
    await reader.close();
  });

  it('never reuses a sequence after a failed append', async () => {
    const dir = await tempDir();
    const store = createSuperAgentStore({ dir });
    await store.save(createInitialState());
    const first = await store.appendEvent('first');
    await store.close();

    const path = join(dir, SUPERAGENT_JOURNAL_FILE);
    const raw = await readFile(path, 'utf8');
    await writeFile(path, `${raw}{"seq":2,"at":2,"type":"torn","pay`);

    const recovered = createSuperAgentStore({ dir });
    const loaded = await recovered.load();
    expect(loaded.replayed.map((entry) => entry.seq)).toEqual([first.seq]);
    const next = await recovered.appendEvent('second');
    expect(next.seq).toBe(2);
    await recovered.close();
  });
});

describe('SuperAgentStore journal rotation', () => {
  it('rotates the active journal and replays across segments after a crash', async () => {
    const dir = await tempDir();
    const store = createSuperAgentStore({ dir, journalMaxBytes: 200, journalMaxFiles: 8 });
    await store.save(createInitialState());
    const appended: JournalEvent[] = [];
    for (let index = 0; index < 8; index += 1) {
      appended.push(await store.appendEvent('tick', { pad: 'x'.repeat(120), index }));
    }
    await store.close();

    const names = await readdir(dir);
    const archives = names
      .filter((name) => /^events\.\d+\.jsonl$/.test(name))
      .toSorted((left, right) => left.localeCompare(right));
    expect(archives.length).toBeGreaterThan(0);
    expect(names).toContain(SUPERAGENT_JOURNAL_FILE);

    const laggingSeq = appended[2]?.seq ?? 0;
    await writeFile(
      join(dir, SUPERAGENT_STATE_FILE),
      JSON.stringify({ ...createInitialState(), lastEventSeq: laggingSeq }),
    );
    const reopened = createSuperAgentStore({ dir });
    const loaded = await reopened.load();

    expect(loaded.state.lastEventSeq).toBe(laggingSeq);
    expect(loaded.replayed.map((event) => event.seq)).toEqual(
      appended.slice(3).map((event) => event.seq),
    );
    expect(loaded.tornTail).toBe(false);
    const next = await reopened.appendEvent('after-rotation');
    expect(next.seq).toBe((appended.at(-1)?.seq ?? 0) + 1);
    await reopened.close();
  });

  it('prunes archives the saved state already covers', async () => {
    const dir = await tempDir();
    const store = createSuperAgentStore({ dir, journalMaxBytes: 200, journalMaxFiles: 2 });
    await store.save(createInitialState());
    const appended: JournalEvent[] = [];
    for (let index = 0; index < 10; index += 1) {
      appended.push(await store.appendEvent('tick', { pad: 'x'.repeat(120), index }));
    }
    const lastSeq = appended.at(-1)?.seq ?? 0;
    await store.save({ ...createInitialState(), lastEventSeq: lastSeq });
    for (let index = 0; index < 4; index += 1) {
      await store.appendEvent('tick', { pad: 'y'.repeat(120), index });
    }
    await store.close();

    const archives = (await readdir(dir)).filter((name) => /^events\.\d+\.jsonl$/.test(name));
    expect(archives.length).toBeLessThanOrEqual(2);
    expect(archives.length).toBeGreaterThan(0);
  });
});

describe('SuperAgentStore corrupt state recovery', () => {
  it('preserves the corrupt file and replays the journal on load', async () => {
    const dir = await tempDir();
    const first = createSuperAgentStore({ dir });
    await first.save(createInitialState());
    const polled = await first.appendEvent('source.polled', { source: 'inbox' });
    const opened = await first.appendEvent('ticket.opened', { ticket: 't1' });
    await first.close();

    const path = join(dir, SUPERAGENT_STATE_FILE);
    await writeFile(path, '{"schemaVersion":1,"tickets":');

    const recovered = createSuperAgentStore({ dir, now: () => 42_000 });
    const loaded = await recovered.load();

    expect(loaded.corrupt?.replayed).toBe(2);
    expect(loaded.corrupt?.path ?? '').toContain(SUPERAGENT_CORRUPT_STATE_PREFIX);
    expect(await readFile(loaded.corrupt?.path ?? '', 'utf8')).toBe(
      '{"schemaVersion":1,"tickets":',
    );
    expect(loaded.replayed.map((event) => event.seq)).toEqual([polled.seq, opened.seq]);
    expect(loaded.state.lastEventSeq).toBe(0);
    expect(loaded.state.tickets).toEqual({});
    expect(loaded.state.health[SUPERAGENT_CORRUPT_HEALTH_KEY]?.detail).toContain(
      'rebuilt from 2 journal event(s)',
    );

    await recovered.save({ ...loaded.state, lastEventSeq: opened.seq });
    const after = await recovered.load();
    expect(after.corrupt).toBeUndefined();
    expect(after.state.lastEventSeq).toBe(opened.seq);
    expect(after.state.health[SUPERAGENT_CORRUPT_HEALTH_KEY]?.state).toBe('error');
    await recovered.close();
  });

  it('starts from an empty state when there is no journal to rebuild', async () => {
    const dir = await tempDir();
    await writeFile(join(dir, SUPERAGENT_STATE_FILE), 'not json at all');

    const store = createSuperAgentStore({ dir });
    const loaded = await store.load();

    expect(loaded.corrupt?.replayed).toBe(0);
    expect(loaded.state.tickets).toEqual({});
    expect(loaded.state.evaluations).toEqual({});
    expect(loaded.state.lastEventSeq).toBe(0);
    expect(loaded.state.health[SUPERAGENT_CORRUPT_HEALTH_KEY]?.detail).toContain(
      'the journal is empty',
    );
    await store.close();
  });

  it('quarantines a state file whose ticket record is malformed', async () => {
    const dir = await tempDir();
    const malformed = {
      ...createInitialState(),
      tickets: {
        ticket_1: {
          id: 'ticket_1',
          title: 'please fix the parser',
          scope: 'issue#1',
          mandate: {},
          createdAt: 1,
          updatedAt: 1,
          subscriptions: 'issue#1',
        },
      },
    };
    await writeFile(join(dir, SUPERAGENT_STATE_FILE), JSON.stringify(malformed));

    const store = createSuperAgentStore({ dir });
    const loaded = await store.load();

    expect(loaded.state.tickets).toEqual({});
    expect(loaded.corrupt?.detail).toContain('tickets.ticket_1.mandate');
    expect(loaded.state.health[SUPERAGENT_CORRUPT_HEALTH_KEY]?.detail).toContain(
      'tickets.ticket_1.mandate',
    );
    expect(await readFile(loaded.corrupt?.path ?? '', 'utf8')).toBe(JSON.stringify(malformed));
    await store.close();
  });
});

describe('SuperAgentStore lock', () => {
  it('refuses a second writer with superagent.locked and still allows reads', async () => {
    const dir = await tempDir();
    const writer = createSuperAgentStore({ dir });
    await writer.save(createInitialState());

    const contender = createSuperAgentStore({
      dir,
      lock: { acquireTimeoutMs: 80, pollMs: 5 },
    });
    const saveError = await rejection(contender.save(createInitialState()));
    expect(saveError).toBeInstanceOf(SuperAgentStoreError);
    expect((saveError as SuperAgentStoreError).code).toBe('superagent.locked');
    expect((saveError as SuperAgentStoreError).message).toContain(String(process.pid));

    const appendError = await rejection(contender.appendEvent('nope'));
    expect((appendError as SuperAgentStoreError).code).toBe('superagent.locked');

    const reader = createSuperAgentStore({ dir });
    const loaded = await reader.load();
    expect(loaded.state.schemaVersion).toBe(SUPERAGENT_SCHEMA_VERSION);

    const holder = JSON.parse(await readFile(join(dir, SUPERAGENT_LOCK_FILE), 'utf8')) as {
      readonly pid: number;
    };
    expect(holder.pid).toBe(process.pid);

    await writer.close();
    await contender.save(createInitialState());
    await contender.close();
    await reader.close();
  });

  it('reclaims a writer lock whose heartbeat went stale', async () => {
    const dir = await tempDir();
    const crashed = createSuperAgentStore({ dir, lock: { staleMs: 40, heartbeatMs: 0 } });
    await crashed.save(createInitialState());
    await sleep(80);

    const next = createSuperAgentStore({
      dir,
      lock: { staleMs: 40, heartbeatMs: 0, acquireTimeoutMs: 500 },
    });
    await next.save(stateWith(3));
    expect((await next.load()).state.lastEventSeq).toBe(3);
    await next.close();

    await crashed.close();
    const reopened = createSuperAgentStore({ dir });
    expect((await reopened.load()).state.lastEventSeq).toBe(3);
    await reopened.close();
  });

  it('keeps a live writer lock fresh through its heartbeat', async () => {
    const dir = await tempDir();
    const live = createSuperAgentStore({ dir, lock: { staleMs: 150, heartbeatMs: 20 } });
    await live.save(createInitialState());
    await sleep(350);

    const blocked = createSuperAgentStore({
      dir,
      lock: { staleMs: 150, heartbeatMs: 20, acquireTimeoutMs: 80 },
    });
    const error = await rejection(blocked.save(createInitialState()));
    expect((error as SuperAgentStoreError).code).toBe('superagent.locked');

    await live.close();
    await blocked.save(createInitialState());
    await blocked.close();
  });
});

describe('SuperAgentStore atomic replace', () => {
  it('always exposes a complete state file to concurrent readers', async () => {
    const dir = await tempDir();
    const writer = createSuperAgentStore({ dir, renameRetryDelayMs: 2, renameAttempts: 20 });
    await writer.save(createInitialState());
    const reader = createSuperAgentStore({ dir });

    const writes = (async () => {
      for (let seq = 1; seq <= 15; seq += 1) {
        await writer.save(stateWith(seq));
      }
    })();
    const reads = (async () => {
      for (let index = 0; index < 30; index += 1) {
        const loaded = await reader.load();
        expect(loaded.state.schemaVersion).toBe(SUPERAGENT_SCHEMA_VERSION);
        expect(Number.isSafeInteger(loaded.state.lastEventSeq)).toBe(true);
      }
    })();
    await Promise.all([writes, reads]);

    const names = await readdir(dir);
    expect(names.filter((name) => name.startsWith(`${SUPERAGENT_STATE_FILE}.tmp-`))).toEqual([]);
    await writer.close();
  });

  it.skipIf(process.platform !== 'win32')(
    'replaces state.json while another handle keeps it open',
    async () => {
      const dir = await tempDir();
      const store = createSuperAgentStore({ dir, renameAttempts: 30, renameRetryDelayMs: 10 });
      await store.save(createInitialState());

      const handle = await open(join(dir, SUPERAGENT_STATE_FILE), 'r');
      const pending = store.save(stateWith(7));
      await sleep(40);
      await handle.close();
      await pending;

      const loaded = await store.load();
      expect(loaded.state.lastEventSeq).toBe(7);
      await store.close();
    },
  );
});

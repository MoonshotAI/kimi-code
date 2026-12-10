import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { promises as fsp } from 'node:fs';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';

import { join } from 'pathe';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { LifecycleScope } from '#/app/scopes';
import {
  ScopeActivation,
  _clearScopedRegistryForTests,
  registerScopedService,
} from '#/_base/di/scope';
import { createScopedTestHost, stubPair } from '#/_base/di/test';
import { ILogService, type ILogService as LogService } from '#/_base/log/log';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { ITelemetryService, noopTelemetryService } from '#/app/telemetry/telemetry';
import { SESSION_COLLECTION } from '#/app/sessionIndex/sessionIndexModel';
import {
  drainQueryStoreDisposals,
  SESSION_INDEX_STORE_FILE,
  SqliteQueryStore,
} from '#/persistence/backends/sqlite/sqliteQueryStore';
import {
  IQueryStore,
  QueryStoreRebuiltError,
  QueryStoreVersionMismatchError,
} from '#/persistence/interface/queryStore';

import { stubBootstrap } from '../../../app/bootstrap/stubs';
import { stubLog } from '../../../_base/log/stubs';

const DOCS = 'docs';

function session(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    projectId: 'ws-1',
    createdAt: 1,
    updatedAt: 2,
    archived: false,
    ...overrides,
  };
}

function sqliteError(message: string, errcode: number): Error {
  return Object.assign(new Error(message), { code: 'ERR_SQLITE_ERROR', errcode });
}

describe('SqliteQueryStore', () => {
  let homeDir: string;
  let disposeHost: (() => void) | undefined;

  beforeEach(async () => {
    _clearScopedRegistryForTests();
    registerScopedService(
      LifecycleScope.App,
      IQueryStore,
      SqliteQueryStore,
      ScopeActivation.OnDemand,
      'storage',
    );
    homeDir = await fsp.mkdtemp(join(os.tmpdir(), 'sqlite-qs-'));
  });

  afterEach(async () => {
    disposeHost?.();
    disposeHost = undefined;
    await drainQueryStoreDisposals();
    await fsp.rm(homeDir, { recursive: true, force: true });
  });

  function build(
    env: NodeJS.ProcessEnv = {},
    telemetry: ITelemetryService = noopTelemetryService,
    log: LogService = stubLog(),
  ): IQueryStore {
    const host = createScopedTestHost([
      stubPair(IBootstrapService, stubBootstrap(homeDir, env)),
      stubPair(ILogService, log),
      stubPair(ITelemetryService, telemetry),
    ]);
    disposeHost = () => {
      host.dispose();
    };
    return host.app.accessor.get(IQueryStore);
  }

  async function connectionOf(store: IQueryStore): Promise<DatabaseSync> {
    return (store as unknown as { dbPromise: Promise<DatabaseSync> }).dbPromise;
  }

  function openPeer(): DatabaseSync {
    return new DatabaseSync(join(homeDir, 'database', SESSION_INDEX_STORE_FILE), { timeout: 1000 });
  }

  it('put/get/delete round-trip for session summaries and generic documents', async () => {
    const store = build();
    const summary = session('a', {
      title: 'hello',
      custom: { parent_session_id: 'p', child_session_kind: 'child' },
      forkedFrom: 'src',
    });
    await store.put(SESSION_COLLECTION, 'a', summary);
    expect(await store.get(SESSION_COLLECTION, 'a')).toEqual(summary);
    await store.put(DOCS, 'a', { id: 'a', v: 1 });
    expect(await store.get(DOCS, 'a')).toEqual({ id: 'a', v: 1 });
    expect(await store.get(SESSION_COLLECTION, 'missing')).toBeUndefined();

    await store.delete(SESSION_COLLECTION, 'a');
    await store.delete(DOCS, 'a');
    expect(await store.get(SESSION_COLLECTION, 'a')).toBeUndefined();
    expect(await store.get(DOCS, 'a')).toBeUndefined();
  });

  it('batch is atomic and isolates collections by prefix', async () => {
    const store = build();
    await store.batch([
      { kind: 'put', collection: 'c1', key: 'k', value: { v: 1 } },
      { kind: 'put', collection: 'c2', key: 'k', value: { v: 2 } },
    ]);
    expect(await store.get('c1', 'k')).toEqual({ v: 1 });
    expect(await store.get('c2', 'k')).toEqual({ v: 2 });

    await expect(
      store.batch([
        { kind: 'put', collection: SESSION_COLLECTION, key: 'valid', value: session('valid') },
        { kind: 'put', collection: SESSION_COLLECTION, key: 'broken', value: { id: 'broken' } },
      ]),
    ).rejects.toThrow(TypeError);
    await expect(
      store.batch([
        { kind: 'put', collection: DOCS, key: 'c', value: { v: 3 } },
        { kind: 'put', collection: DOCS, key: 'invalid', value: undefined },
      ]),
    ).rejects.toThrow(TypeError);
    expect(await store.get(SESSION_COLLECTION, 'valid')).toBeUndefined();
    expect(await store.get(DOCS, 'c')).toBeUndefined();
  });

  it('query filters, orders, limits and paginates with cursor', async () => {
    const store = build();
    await store.ensureIndex(DOCS, { kind: 'value', name: 'byWs', field: 'ws' });
    const docs = (
      [
        ['a', 'x', 1],
        ['b', 'x', 3],
        ['c', 'y', 5],
        ['d', 'x', 2],
      ] as const
    ).map(([id, ws, n]) => ({ id, ws, n }));
    await store.batch(docs.map((value) => ({ kind: 'put' as const, collection: DOCS, key: value.id, value })));
    await store.batch(
      docs.map(({ id, ws, n }) => ({
        kind: 'put' as const,
        collection: SESSION_COLLECTION,
        key: id,
        value: session(id, { projectId: ws, updatedAt: n }),
      })),
    );

    for (const collection of [DOCS, SESSION_COLLECTION]) {
      const field = collection === DOCS ? 'n' : 'updatedAt';
      const wsField = collection === DOCS ? 'ws' : 'projectId';
      const page1 = await store
        .query<{ id: string }>(collection)
        .where({ [wsField]: 'x' })
        .orderBy(field, 'desc')
        .limit(2)
        .execute();
      expect(page1.items.map((item) => item.id)).toEqual(['b', 'd']);
      expect(page1.nextCursor).toBe('2');
      const page2 = await store
        .query<{ id: string }>(collection)
        .where({ [wsField]: 'x' })
        .orderBy(field, 'desc')
        .limit(2)
        .cursor(page1.nextCursor)
        .execute();
      expect(page2.items.map((item) => item.id)).toEqual(['a']);
      expect(page2.nextCursor).toBeUndefined();
    }

    await store.batch(
      [
        { id: 'a', nested: { items: [{ name: 'Alpha' }] }, nullable: null, tags: ['red', 'blue'], count: 4, text: 'Alpha-123', kind: 'x' },
        { id: 'b', nested: { items: [{ name: 'Beta' }] }, tags: ['green'], count: 7, text: 'beta-456', kind: 'y', optional: 0 },
        { id: 'c', nested: { items: [{ name: 'Gamma' }] }, nullable: 'value', tags: ['red'], count: 12, text: 'gamma-789', kind: 'y' },
      ].map((value) => ({ kind: 'put' as const, collection: 'filters', key: value.id, value })),
    );
    const filteredIds = async (filter: Record<string, unknown>): Promise<string[]> =>
      (await store.query<{ id: string }>('filters').where(filter).execute()).items.map((item) => item.id);
    expect(
      await filteredIds({
        $and: [
          { 'nested.items[0].name': { $regex: ['^alpha$', 'i'] } },
          { tags: { $contains: 'red' } },
          { count: { $gte: 4, $lt: 10, $type: 'number' } },
        ],
      }),
    ).toEqual(['a']);
    expect(await filteredIds({ $or: [{ count: { $in: [7, 99] } }, { id: { $eq: 'c' } }] })).toEqual(['b', 'c']);
    expect(await filteredIds({ $nor: [{ kind: 'y' }] })).toEqual(['a']);
    expect(await filteredIds({ $not: { tags: { $contains: 'red' } } })).toEqual(['b']);
    expect(await filteredIds({ count: { $nin: [4, 12] } })).toEqual(['b']);
    expect(await filteredIds({ optional: { $exists: false } })).toEqual(['a', 'c']);
    expect(await filteredIds({ nullable: { $ne: null } })).toEqual(['b', 'c']);
  });

  it('ensureIndex is idempotent across value and compound kinds', async () => {
    const store = build();
    await store.put(DOCS, 'a', { id: 'a', ws: 'x', n: 1 });
    await store.ensureIndex(DOCS, { kind: 'value', name: 'byWs', field: 'ws' });
    await store.ensureIndex(DOCS, { kind: 'value', name: 'byWs', field: 'ws' });
    await store.ensureIndex(DOCS, { kind: 'compound', name: 'byWsN', groupBy: 'ws', orderBy: 'n' });
    await store.ensureIndex(DOCS, { kind: 'compound', name: 'byWsN', groupBy: 'ws', orderBy: 'n' });
    expect((await store.query(DOCS).where({ ws: 'x' }).execute()).items).toHaveLength(1);

    await store.ensureIndex('unique', { kind: 'value', name: 'byValue', field: 'value', unique: true });
    await store.put('unique', 'object-a', { value: { a: 1, b: 2 } });
    await expect(store.put('unique', 'object-b', { value: { b: 2, a: 1 } })).rejects.toThrow(
      /UniqueViolationError|unique index/,
    );

    const peer = openPeer();
    try {
      const indexes = peer
        .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'qs_%'")
        .all() as { name: string }[];
      expect(indexes.some((index) => index.name.startsWith('qs_value_'))).toBe(true);
      expect(indexes.some((index) => index.name.startsWith('qs_compound_'))).toBe(true);
    } finally {
      peer.close();
    }
  });

  it('rejects text indexes, uses built-in node:sqlite and preserves legacy derived caches', async () => {
    const store = build();
    await store.put(SESSION_COLLECTION, 'a', session('a', { title: 'hello world' }));
    await expect(
      store.ensureIndex(DOCS, { kind: 'text', name: 'body', fields: ['body'] }),
    ).rejects.toThrow(/structural read model/);

    const legacyDir = join(homeDir, 'cache', 'query-store');
    await fsp.mkdir(join(legacyDir, 'shard-01'), { recursive: true });
    await fsp.writeFile(join(legacyDir, 'shard-01', 'marker'), 'derived');
    await fsp.writeFile(join(homeDir, 'cache', 'query-store.sqlite'), 'legacy-sqlite');
    const legacyIndexFile = join(homeDir, 'cache', 'session-index-v1.sqlite');
    await fsp.writeFile(legacyIndexFile, 'legacy-cache-index');

    await store.setCheckpoint('projection', { seq: 1 });
    expect(await store.getCheckpoint('projection')).toEqual({ seq: 1 });

    const peer = openPeer();
    try {
      expect(peer.prepare('SELECT sqlite_version() AS version').get()).toMatchObject({
        version: expect.any(String),
      });
      expect(peer.prepare('PRAGMA user_version').get()).toMatchObject({ user_version: 1 });
      expect(peer.prepare('PRAGMA journal_mode').get()).toMatchObject({ journal_mode: 'wal' });
      const artifacts = peer
        .prepare("SELECT name, sql FROM sqlite_master WHERE name LIKE '%text%' OR sql LIKE '%fts%' OR sql LIKE '%->>%'")
        .all();
      expect(artifacts).toEqual([]);
      const ddl = peer
        .prepare("SELECT sql FROM sqlite_master WHERE tbl_name = 'session_summary'")
        .all() as { sql: string | null }[];
      expect(ddl.every((row) => !row.sql?.includes('->>'))).toBe(true);
    } finally {
      peer.close();
    }
    expect(await fsp.readFile(join(legacyDir, 'shard-01', 'marker'), 'utf8')).toBe('derived');
    expect(await fsp.readFile(join(homeDir, 'cache', 'query-store.sqlite'), 'utf8')).toBe('legacy-sqlite');
    expect(await fsp.readFile(legacyIndexFile, 'utf8')).toBe('legacy-cache-index');
    await expect(fsp.access(`${legacyIndexFile}-wal`)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(fsp.access(`${legacyIndexFile}-shm`)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('sees cross-process writes and rejects stale checkpoints after a peer rebuild', async () => {
    const store = build();
    await store.put(SESSION_COLLECTION, 'seed', session('seed'));
    const peer = openPeer();
    try {
      peer.exec('BEGIN IMMEDIATE');
      peer
        .prepare(
          'INSERT INTO session_summary (id, created_at, updated_at, archived, project_id, extra) VALUES (?, ?, ?, ?, ?, ?)',
        )
        .run('peer', 1, 5, 0, 'ws-1', '{}');

      const db = await connectionOf(store);
      const realExec = db.exec.bind(db);
      let beginAttempts = 0;
      (db as unknown as { exec: unknown }).exec = (sql: string) => {
        if (sql === 'BEGIN IMMEDIATE') beginAttempts += 1;
        return realExec(sql);
      };
      const realPrepare = db.prepare.bind(db);
      let failReadOnce = true;
      (db as unknown as { prepare: unknown }).prepare = (sql: string) => {
        if (failReadOnce && sql.includes('SELECT * FROM session_summary')) {
          failReadOnce = false;
          throw sqliteError('busy during read', 5);
        }
        return realPrepare(sql);
      };
      const contendedWrite = store.put(SESSION_COLLECTION, 'contended', session('contended'));
      const contendedRead = store.get(SESSION_COLLECTION, 'seed');
      await vi.waitFor(() => {
        expect(beginAttempts).toBeGreaterThan(1);
      });
      expect(await contendedRead).toMatchObject({ id: 'seed' });
      (db as unknown as { prepare: unknown }).prepare = realPrepare;
      (db as unknown as { exec: unknown }).exec = realExec;

      peer.exec('COMMIT');
      await contendedWrite;
      expect(await store.get(SESSION_COLLECTION, 'contended')).toMatchObject({ id: 'contended' });
      expect(await store.get(SESSION_COLLECTION, 'peer')).toMatchObject({ id: 'peer', updatedAt: 5 });
      await store.put(SESSION_COLLECTION, 'mine', session('mine', { updatedAt: 6 }));
      expect(
        peer.prepare('SELECT updated_at FROM session_summary WHERE id = ?').get('mine'),
      ).toMatchObject({ updated_at: 6 });

      await store.setCheckpoint('projection', { seq: 1 });
      const staleEpoch = store.storeEpoch();
      const file = join(homeDir, 'database', SESSION_INDEX_STORE_FILE);
      const resetScript = join(homeDir, 'reset-store.mjs');
      await fsp.writeFile(
        resetScript,
        `import { DatabaseSync } from 'node:sqlite';
const db = new DatabaseSync(${JSON.stringify(file)}, { timeout: 1000 });
db.exec('BEGIN IMMEDIATE');
db.exec('DELETE FROM query_documents');
db.prepare('UPDATE query_store_metadata SET epoch = epoch + 1 WHERE id = 1').run();
process.stdout.write('locked\\n');
setTimeout(() => { db.exec('COMMIT'); db.close(); }, 50);
`,
      );
      const child = spawn(process.execPath, [resetScript], { stdio: ['ignore', 'pipe', 'pipe'] });
      const childExit = once(child, 'exit');
      await once(child.stdout, 'data');
      await expect(store.setCheckpoint('projection', { seq: 2 }, staleEpoch)).rejects.toThrow(
        QueryStoreRebuiltError,
      );
      expect(await childExit).toEqual([0, null]);
      expect(await store.getCheckpoint('projection')).toBeUndefined();
      expect(store.storeEpoch()).toBe(staleEpoch + 1);
    } finally {
      peer.close();
    }
  });

  it('opens an existing database for reads without waiting on another connection write lock', async () => {
    const first = build();
    await first.put(SESSION_COLLECTION, 'a', session('a'));
    await first.close();
    disposeHost?.();
    disposeHost = undefined;
    await drainQueryStoreDisposals();

    const locker = new DatabaseSync(join(homeDir, 'database', SESSION_INDEX_STORE_FILE), { timeout: 0 });
    locker.exec('BEGIN IMMEDIATE');
    try {
      const second = build();
      const startedAt = performance.now();
      expect(await second.get(SESSION_COLLECTION, 'a')).toMatchObject({ id: 'a' });
      expect(performance.now() - startedAt).toBeLessThan(1_000);
    } finally {
      locker.exec('ROLLBACK');
      locker.close();
    }
  });

  it('quarantines confirmed NOTADB corruption and rebuilds a fresh store', async () => {
    const first = build();
    await first.put(SESSION_COLLECTION, 'a', session('a'));
    await first.close();
    disposeHost?.();
    disposeHost = undefined;
    await drainQueryStoreDisposals();

    const file = join(homeDir, 'database', SESSION_INDEX_STORE_FILE);
    await fsp.writeFile(file, 'not a sqlite database');
    const events: { event: string; properties: Record<string, unknown> }[] = [];
    const telemetry = {
      ...noopTelemetryService,
      track2: (event: string, properties?: Record<string, unknown>) => {
        events.push({ event, properties: properties ?? {} });
      },
    } as unknown as ITelemetryService;
    const second = build({}, telemetry);
    await expect(second.get(SESSION_COLLECTION, 'a')).rejects.toThrow();
    await second.put(SESSION_COLLECTION, 'c', session('c'));
    expect(await second.get(SESSION_COLLECTION, 'c')).toMatchObject({ id: 'c' });
    const artifacts = await fsp.readdir(join(homeDir, 'database'));
    expect(artifacts.some((name) => name.startsWith(`${SESSION_INDEX_STORE_FILE}.corrupt-`))).toBe(true);
    expect(events).toHaveLength(1);
    expect(events[0]?.event).toBe('session_index_sqlite_quarantined');
    expect(events[0]?.properties).toMatchObject({ operation: 'get' });
  });

  it('retries a transient open I/O error and recovers once the store path becomes readable', async () => {
    const warnings: string[] = [];
    const log: LogService = {
      ...stubLog(),
      warn: (message: string) => {
        warnings.push(message);
      },
    };
    const storePath = join(homeDir, 'database', SESSION_INDEX_STORE_FILE);
    await fsp.mkdir(storePath, { recursive: true });
    const store = build({}, noopTelemetryService, log);

    const pending = store.put(SESSION_COLLECTION, 'a', session('a'));
    await vi.waitFor(() => {
      expect(warnings).toContain('sqlite query-store open hit transient I/O error; retrying');
    });
    await fsp.rm(storePath, { recursive: true, force: true });
    await pending;

    expect(await store.get(SESSION_COLLECTION, 'a')).toMatchObject({ id: 'a' });
    const artifacts = await fsp.readdir(join(homeDir, 'database'));
    expect(artifacts.some((name) => name.includes('.corrupt-'))).toBe(false);
  });

  it('reports synchronous SQLite calls slower than 200ms at most once per minute per operation', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const events: { event: string; properties: Record<string, unknown> }[] = [];
      const telemetry = {
        ...noopTelemetryService,
        track2: (event: string, properties?: Record<string, unknown>) => {
          events.push({ event, properties: properties ?? {} });
        },
      } as unknown as ITelemetryService;
      const store = build({}, telemetry);
      await store.put(SESSION_COLLECTION, 'a', session('a'));
      const db = await connectionOf(store);
      const realPrepare = db.prepare.bind(db);
      let slow = true;
      const waitArray = new Int32Array(new SharedArrayBuffer(4));
      (db as unknown as { prepare: unknown }).prepare = (sql: string) => {
        if (slow && sql.startsWith('SELECT * FROM session_summary WHERE id = ?')) {
          Atomics.wait(waitArray, 0, 0, 210);
        }
        return realPrepare(sql);
      };

      await store.get(SESSION_COLLECTION, 'a');
      await store.get(SESSION_COLLECTION, 'a');
      expect(events).toHaveLength(1);
      expect(events[0]?.event).toBe('session_index_sqlite_slow');
      expect(events[0]?.properties['operation']).toBe('get');
      expect(events[0]?.properties['duration_ms']).toBeGreaterThanOrEqual(200);

      vi.setSystemTime(Date.now() + 61_000);
      await store.get(SESSION_COLLECTION, 'a');
      expect(events).toHaveLength(2);

      slow = false;
      vi.setSystemTime(Date.now() + 61_000);
      await store.get(SESSION_COLLECTION, 'a');
      expect(events).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('never wipes the database on BUSY, IO, schema or unconfirmed corruption errors', async () => {
    const store = build();
    await store.put(SESSION_COLLECTION, 'a', session('a'));
    let injected: Error | undefined;
    const injectedDbs = new WeakSet<DatabaseSync>();
    const attachInjection = async (): Promise<void> => {
      const db = await connectionOf(store);
      if (injectedDbs.has(db)) return;
      injectedDbs.add(db);
      const realPrepare = db.prepare.bind(db);
      (db as unknown as { prepare: unknown }).prepare = (sql: string) => {
        if (injected !== undefined && sql.includes('INSERT INTO session_summary')) throw injected;
        return realPrepare(sql);
      };
    };
    await attachInjection();

    for (const error of [
      sqliteError('busy', 5),
      sqliteError('busy snapshot', 517),
      sqliteError('disk full', 13),
      sqliteError('io error', 10),
      sqliteError('schema mismatch', 1),
      sqliteError('unconfirmed corrupt', 11),
    ]) {
      const busy = (error as { errcode?: number }).errcode === 5 || (error as { errcode?: number }).errcode === 517;
      if (busy) vi.useFakeTimers();
      try {
        for (let attempt = 0; attempt < 6; attempt++) {
          injected = error;
          await attachInjection();
          const rejected = expect(
            store.put(SESSION_COLLECTION, `k${attempt}`, session(`k${attempt}`)),
          ).rejects.toThrow();
          if (busy) await vi.runAllTimersAsync();
          await rejected;
          expect(await store.get(SESSION_COLLECTION, 'a')).toMatchObject({ id: 'a' });
        }
      } finally {
        if (busy) vi.useRealTimers();
      }
    }
    injected = undefined;
    await store.put(SESSION_COLLECTION, 'b', session('b'));
    expect(await store.count(SESSION_COLLECTION)).toBe(2);
    const artifacts = await fsp.readdir(join(homeDir, 'database'));
    expect(artifacts.some((name) => name.includes('.corrupt-'))).toBe(false);
  });

  it('refuses writes and reads when user_version is newer than supported', async () => {
    const first = build();
    await first.put(SESSION_COLLECTION, 'a', session('a'));
    await first.close();
    disposeHost?.();
    disposeHost = undefined;
    await drainQueryStoreDisposals();

    const peer = openPeer();
    peer.exec('PRAGMA user_version = 99');
    peer.close();

    const second = build();
    await expect(second.get(SESSION_COLLECTION, 'a')).rejects.toThrow(QueryStoreVersionMismatchError);
    await expect(second.put(SESSION_COLLECTION, 'b', session('b'))).rejects.toThrow(
      QueryStoreVersionMismatchError,
    );
    const verify = openPeer();
    try {
      expect(verify.prepare('PRAGMA user_version').get()).toMatchObject({ user_version: 99 });
      expect(verify.prepare('SELECT count(*) AS n FROM session_summary').get()).toMatchObject({ n: 1 });
    } finally {
      verify.close();
    }
  });

  it('getMany returns present values and skips missing keys', async () => {
    const store = build();
    await store.batch([
      { kind: 'put', collection: SESSION_COLLECTION, key: 'a', value: session('a') },
      { kind: 'put', collection: SESSION_COLLECTION, key: 'b', value: session('b') },
    ]);
    const found = await store.getMany<{ id: string }>(SESSION_COLLECTION, ['a', 'missing', 'b']);
    expect([...found.keys()].toSorted()).toEqual(['a', 'b']);
    expect(await store.getMany(SESSION_COLLECTION, [])).toEqual(new Map());
  });

  it('pushes session list, workspace, childOf, cursor and count queries down to covering indexes', async () => {
    const store = build();
    const ops = [];
    for (let i = 0; i < 50; i++) {
      ops.push({
        kind: 'put' as const,
        collection: SESSION_COLLECTION,
        key: `s${i}`,
        value: session(`s${i}`, {
          projectId: i % 2 === 0 ? 'w1' : 'w2',
          updatedAt: i,
          archived: i % 5 === 0,
          custom: i < 4 ? { parent_session_id: 'p', child_session_kind: 'child' } : undefined,
        }),
      });
    }
    await store.batch(ops);

    const children = await store.pageByColumn<{ id: string }>(SESSION_COLLECTION, {
      column: 'updatedAt',
      dir: 'desc',
      filter: {
        'custom.parent_session_id': 'p',
        'custom.child_session_kind': 'child',
        archived: false,
      },
      limit: 10,
    });
    expect(children.items.map((item) => item.id)).toEqual(['s3', 's2', 's1']);
    expect(await store.count(SESSION_COLLECTION, { projectId: { $in: ['w1', 'w2'] }, archived: false })).toBe(40);

    const db = await connectionOf(store);
    const plans = [
      db.prepare('EXPLAIN QUERY PLAN SELECT * FROM session_summary WHERE archived = 0 ORDER BY updated_at DESC, id DESC LIMIT ?').all(21),
      db.prepare('EXPLAIN QUERY PLAN SELECT * FROM session_summary WHERE project_id = ? AND archived = 0 AND (updated_at < ? OR (updated_at = ? AND id < ?)) ORDER BY updated_at DESC, id DESC LIMIT ?').all('w1', 30, 30, 's30', 21),
      db.prepare("EXPLAIN QUERY PLAN SELECT * FROM session_summary INDEXED BY session_summary_parent_recent WHERE parent_id = ? AND json_extract(extra, '$.\"custom\".\"child_session_kind\"') = ? AND archived = 0 ORDER BY updated_at DESC, id DESC LIMIT ?").all('p', 'child', 21),
      db.prepare('EXPLAIN QUERY PLAN SELECT count(*) AS n FROM session_summary WHERE archived = 0').all(),
      db.prepare('EXPLAIN QUERY PLAN SELECT count(*) AS n FROM session_summary WHERE project_id IN (?, ?) AND archived = 0').all('w1', 'w2'),
    ].flat() as { detail: string }[];
    const details = plans.map((plan) => plan.detail).join('\n');
    expect(details).toContain('session_summary_recent');
    expect(details).toContain('session_summary_project_recent');
    expect(details).toContain('session_summary_parent_recent');
    expect(details).toContain('COVERING INDEX session_summary_recent');
    expect(details).toContain('COVERING INDEX session_summary_project_recent');
    expect(details).not.toContain('SCAN session_summary\n');
  });

  it('pushes visibility filtering and pagination down to covering indexes', async () => {
    const store = build();
    await store.batch([
      { kind: 'put', collection: SESSION_COLLECTION, key: 'legacy', value: session('legacy', { updatedAt: 50 }) },
      { kind: 'put', collection: SESSION_COLLECTION, key: 'cli-new', value: session('cli-new', { updatedAt: 60, clientKind: 'cli', visibility: ['cli'] }) },
      { kind: 'put', collection: SESSION_COLLECTION, key: 'desk-web', value: session('desk-web', { updatedAt: 55, clientKind: 'cli/web', visibility: ['desktop', 'cli'] }) },
      { kind: 'put', collection: SESSION_COLLECTION, key: 'vscode', value: session('vscode', { updatedAt: 45, clientKind: 'vscode', visibility: ['vscode'] }) },
      { kind: 'put', collection: SESSION_COLLECTION, key: 'desk-old', value: session('desk-old', { updatedAt: 40, clientKind: 'desktop', visibility: ['desktop', 'cli'] }) },
    ]);

    expect(await store.get(SESSION_COLLECTION, 'desk-web')).toMatchObject({
      clientKind: 'cli/web',
      visibility: ['desktop', 'cli'],
    });
    expect(await store.get(SESSION_COLLECTION, 'legacy')).toMatchObject({
      clientKind: undefined,
      visibility: undefined,
    });

    const first = await store.pageByColumn<{ id: string }>(SESSION_COLLECTION, {
      column: 'updatedAt',
      dir: 'desc',
      filter: { archived: false, visibility: { $visibleTo: 'desktop' } },
      limit: 2,
    });
    expect(first.items.map((item) => item.id)).toEqual(['desk-web', 'legacy']);

    const second = await store.pageByColumn<{ id: string }>(SESSION_COLLECTION, {
      column: 'updatedAt',
      dir: 'desc',
      filter: {
        archived: false,
        visibility: { $visibleTo: 'desktop' },
        $or: [{ updatedAt: { $lt: 50 } }, { updatedAt: 50, id: { $lt: 'legacy' } }],
      },
      limit: 2,
    });
    expect(second.items.map((item) => item.id)).toEqual(['desk-old']);

    expect(await store.count(SESSION_COLLECTION, { archived: false, visibility: { $visibleTo: 'desktop' } })).toBe(3);
    expect(await store.count(SESSION_COLLECTION, { archived: false, visibility: { $visibleTo: 'cli' } })).toBe(4);
    expect(await store.count(SESSION_COLLECTION, { archived: false, visibility: { $visibleTo: 'vscode' } })).toBe(2);
    expect(await store.count(SESSION_COLLECTION, { archived: false, visibility: { $visibleTo: 'acp' } })).toBe(1);

    await store.put(
      SESSION_COLLECTION,
      'cli-new',
      session('cli-new', { updatedAt: 60, clientKind: 'cli', visibility: ['desktop', 'cli'] }),
    );
    expect(await store.count(SESSION_COLLECTION, { archived: false, visibility: { $visibleTo: 'desktop' } })).toBe(4);

    const db = await connectionOf(store);
    const plans = [
      db.prepare('EXPLAIN QUERY PLAN SELECT id, updated_at FROM session_summary WHERE archived = 0 AND (visibility_mask = 0 OR (visibility_mask & ?) != 0) ORDER BY updated_at DESC, id DESC LIMIT ?').all(1, 3),
      db.prepare('EXPLAIN QUERY PLAN SELECT count(*) AS n FROM session_summary WHERE project_id = ? AND archived = 0 AND (visibility_mask = 0 OR (visibility_mask & ?) != 0)').all('ws-1', 1),
    ].flat() as { detail: string }[];
    const details = plans.map((plan) => plan.detail).join('\n');
    expect(details).toContain('COVERING INDEX session_summary_recent');
    expect(details).toContain('COVERING INDEX session_summary_project_recent');
    expect(details).not.toContain('TEMP B-TREE');
  });

  it('pushes notVisibleTo CLI import filtering down to covering indexes and matches JS residual semantics', async () => {
    const store = build();
    await store.batch([
      { kind: 'put', collection: SESSION_COLLECTION, key: 'cli-new', value: session('cli-new', { title: 'Recovered fix', updatedAt: 60, clientKind: 'cli', visibility: ['cli'] }) },
      { kind: 'put', collection: SESSION_COLLECTION, key: 'cli-archived', value: session('cli-archived', { updatedAt: 50, archived: true, clientKind: 'cli', visibility: ['cli'] }) },
      {
        kind: 'put',
        collection: SESSION_COLLECTION,
        key: 'cli-child',
        value: session('cli-child', {
          updatedAt: 55,
          clientKind: 'cli',
          visibility: ['cli'],
          custom: { parent_session_id: 'cli-new', child_session_kind: 'child' },
        }),
      },
      { kind: 'put', collection: SESSION_COLLECTION, key: 'cli-widened', value: session('cli-widened', { updatedAt: 45, clientKind: 'cli', visibility: ['cli', 'desktop'] }) },
      { kind: 'put', collection: SESSION_COLLECTION, key: 'vscode', value: session('vscode', { updatedAt: 40, clientKind: 'vscode', visibility: ['vscode'] }) },
      { kind: 'put', collection: SESSION_COLLECTION, key: 'legacy', value: session('legacy', { updatedAt: 30 }) },
    ]);

    const filter = {
      visibility: { $notVisibleTo: 'desktop' },
      clientKind: 'cli',
      'custom.parent_session_id': { $exists: false },
    };
    const page = await store.pageByColumn<{ id: string }>(SESSION_COLLECTION, {
      column: 'updatedAt',
      dir: 'desc',
      filter,
      limit: 10,
    });
    expect(page.items.map((item) => item.id)).toEqual(['cli-new', 'cli-archived']);
    expect(await store.count(SESSION_COLLECTION, filter)).toBe(2);
    expect(await store.count(SESSION_COLLECTION, { ...filter, archived: false })).toBe(1);

    const residual = await store.pageByColumn<{ id: string }>(SESSION_COLLECTION, {
      column: 'updatedAt',
      dir: 'desc',
      filter: { ...filter, title: /recovered/i },
      limit: 10,
    });
    expect(residual.items.map((item) => item.id)).toEqual(['cli-new']);

    const db = await connectionOf(store);
    const unarchivedPlans = db
      .prepare('EXPLAIN QUERY PLAN SELECT id, updated_at FROM session_summary WHERE archived = 0 AND visibility_mask != 0 AND (visibility_mask & ?) = 0 AND client_kind = ? AND parent_id IS NULL ORDER BY updated_at DESC, id DESC LIMIT ?')
      .all(1, 'cli', 10) as { detail: string }[];
    const unarchivedDetails = unarchivedPlans.map((plan) => plan.detail).join('\n');
    expect(unarchivedDetails).toContain('USING INDEX session_summary_recent');
    expect(unarchivedDetails).not.toContain('TEMP B-TREE');

    const allPlans = db
      .prepare('EXPLAIN QUERY PLAN SELECT id, updated_at FROM session_summary WHERE visibility_mask != 0 AND (visibility_mask & ?) = 0 AND client_kind = ? AND parent_id IS NULL ORDER BY updated_at DESC, id DESC LIMIT ?')
      .all(1, 'cli', 10) as { detail: string }[];
    expect(allPlans.map((plan) => plan.detail).join('\n')).not.toContain('json_extract');
  });

  it('pageByColumn stays cheap as the collection grows', async () => {
    const store = build();
    const seed = async (from: number, to: number): Promise<void> => {
      for (let start = from; start < to; start += 500) {
        const ops = [];
        for (let i = start; i < Math.min(start + 500, to); i++) {
          ops.push({
            kind: 'put' as const,
            collection: SESSION_COLLECTION,
            key: `s${i}`,
            value: session(`s${i}`, { updatedAt: i }),
          });
        }
        await store.batch(ops);
      }
    };
    const medianPageMs = async (): Promise<number> => {
      const runs: number[] = [];
      for (let r = 0; r < 5; r++) {
        const t0 = performance.now();
        const page = await store.pageByColumn(SESSION_COLLECTION, {
          column: 'updatedAt',
          dir: 'desc',
          limit: 20,
        });
        expect(page.items).toHaveLength(20);
        runs.push(performance.now() - t0);
      }
      runs.sort((a, b) => a - b);
      return runs[(runs.length / 2) | 0]!;
    };

    await seed(0, 1_000);
    const small = await medianPageMs();
    await seed(1_000, 10_000);
    const large = await medianPageMs();
    console.log(
      `[baseline] queryStore pageByColumn ${JSON.stringify({ rows: [1000, 10000], medianMs: [small, large] })}`,
    );
    expect(large).toBeLessThan(small * 10 + 100);
  }, 60_000);

  it('listKeys and dropCollection also clean up index metadata', async () => {
    const store = build();
    await store.ensureIndex(DOCS, { kind: 'value', name: 'byV', field: 'v' });
    await store.ensureIndex(DOCS, { kind: 'compound', name: 'byVN', groupBy: 'v', orderBy: 'n' });
    await store.batch([
      { kind: 'put', collection: DOCS, key: 'a', value: { v: 1 }, columns: { n: 1 } },
      { kind: 'put', collection: 'other', key: 'c', value: { v: 3 } },
      { kind: 'put', collection: SESSION_COLLECTION, key: 's', value: session('s') },
    ]);
    expect((await store.listKeys(DOCS)).toSorted()).toEqual(['a']);

    await store.dropCollection(DOCS);
    await store.dropCollection(SESSION_COLLECTION);
    expect(await store.listKeys(DOCS)).toEqual([]);
    expect(await store.listKeys(SESSION_COLLECTION)).toEqual([]);
    expect(await store.get('other', 'c')).toEqual({ v: 3 });

    const db = await connectionOf(store);
    expect(db.prepare('SELECT count(*) AS n FROM query_indexes WHERE collection = ?').get(DOCS)).toMatchObject({ n: 0 });
    expect(
      db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE type = 'index' AND name LIKE 'qs_value_%'").get(),
    ).toMatchObject({ n: 0 });
    expect(
      db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE type = 'index' AND name LIKE 'qs_compound_%'").get(),
    ).toMatchObject({ n: 0 });
  });

  it('whereColumn bounds the session query range alongside equality filters', async () => {
    const store = build();
    await store.batch(
      (
        [
          ['a', 'p', 1],
          ['b', 'p', 5],
          ['c', 'p', 9],
          ['d', 'q', 7],
        ] as const
      ).map(([id, parent, n]) => ({
        kind: 'put' as const,
        collection: SESSION_COLLECTION,
        key: id,
        value: session(id, {
          updatedAt: n,
          custom: { parent_session_id: parent, child_session_kind: 'child' },
        }),
      })),
    );

    const page = await store
      .query<{ id: string }>(SESSION_COLLECTION)
      .where({ 'custom.parent_session_id': 'p' })
      .whereColumn('updatedAt', { lt: 6 })
      .orderBy('updatedAt', 'desc')
      .limit(10)
      .execute();
    expect(page.items.map((item) => item.id)).toEqual(['b', 'a']);
  });

  it('pageByGroup orders directories by latest activity, keeps group members contiguous, and paginates with a keyset cursor', async () => {
    const store = build();
    const entries = [
      ['a1', '/repo/alpha', 10],
      ['a2', '/repo/alpha', 30],
      ['a3', '/repo/alpha', 20],
      ['b1', '/repo/beta', 25],
      ['c1', 'C:/Work/Gamma', 40],
      ['c2', 'c:/work/gamma', 15],
    ] as const;
    await store.batch(
      entries.map(([id, cwd, updatedAt]) => ({
        kind: 'put' as const,
        collection: SESSION_COLLECTION,
        key: id,
        value: session(id, { cwd, updatedAt }),
      })),
    );

    const p1 = await store.pageByGroup<{ id: string; cwd?: string; updatedAt: number }>(SESSION_COLLECTION, {
      groupBy: 'cwd',
      groupFallback: 'workspaceId',
      limit: 2,
    });
    expect(p1.items.map((row) => [row.value.id, row.groupKey, row.groupTotal])).toEqual([
      ['c1', 'c:/work/gamma', 2],
      ['c2', 'c:/work/gamma', 2],
    ]);
    expect(p1.items.map((row) => [row.value.cwd, row.value.updatedAt])).toEqual([
      ['C:/Work/Gamma', 40],
      ['c:/work/gamma', 15],
    ]);
    expect(p1.total).toBe(6);
    expect(p1.nextCursor).toBeDefined();

    const p2 = await store.pageByGroup<{ id: string }>(SESSION_COLLECTION, {
      groupBy: 'cwd',
      groupFallback: 'workspaceId',
      limit: 3,
      cursor: p1.nextCursor,
    });
    expect(p2.items.map((row) => [row.value.id, row.groupKey, row.groupTotal])).toEqual([
      ['a2', '/repo/alpha', 3],
      ['a3', '/repo/alpha', 3],
      ['a1', '/repo/alpha', 3],
    ]);
    expect(p2.total).toBe(6);
    expect(p2.nextCursor).toBeDefined();

    const p3 = await store.pageByGroup<{ id: string }>(SESSION_COLLECTION, {
      groupBy: 'cwd',
      groupFallback: 'workspaceId',
      limit: 3,
      cursor: p2.nextCursor,
    });
    expect(p3.items.map((row) => row.value.id)).toEqual(['b1']);
    expect(p3.total).toBe(6);
    expect(p3.nextCursor).toBeUndefined();
  });

  it('$like pushes down case-insensitive substring search and escapes wildcards', async () => {
    const store = build();
    const titles: Readonly<Record<string, string>> = {
      s1: 'fix 100% bug',
      s2: 'fix under_score',
      s3: 'fix back\\slash',
      s4: 'plain fix',
    };
    await store.batch(
      Object.entries(titles).map(([id, title]) => ({
        kind: 'put' as const,
        collection: SESSION_COLLECTION,
        key: id,
        value: session(id, { title, cwd: `/repo/${id}` }),
      })),
    );

    const searchIds = async (text: string): Promise<string[]> => {
      const page = await store.pageByGroup<{ id: string }>(SESSION_COLLECTION, {
        groupBy: 'cwd',
        groupFallback: 'workspaceId',
        filter: {
          $or: [{ title: { $like: text } }, { cwd: { $like: text } }, { id: { $like: text } }],
        },
        limit: 10,
      });
      return page.items.map((row) => row.value.id).toSorted();
    };

    expect(await searchIds('100%')).toEqual(['s1']);
    expect(await searchIds('under_')).toEqual(['s2']);
    expect(await searchIds('back\\')).toEqual(['s3']);
    expect(await searchIds('FIX')).toEqual(['s1', 's2', 's3', 's4']);
    expect(await searchIds('/REPO/S2')).toEqual(['s2']);
  });
});

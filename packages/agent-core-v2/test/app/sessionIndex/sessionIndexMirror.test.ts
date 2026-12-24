import { promises as fsp } from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';

import {
    ScopeActivation
} from '#/_base/di/scope';
import { createScopedTestHost, stubPair, type ScopedTestServices } from '#/_base/di/test';
import { ILogService } from '#/_base/log/log';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IConfigService } from '#/app/config/config';
import { ISessionIndexMirror } from '#/app/sessionIndex/sessionIndex';
import {
    drainSessionIndexMirror,
    SessionIndexMirror,
} from '#/app/sessionIndex/sessionIndexMirrorService';
import {
    SESSION_COLLECTION,
    SESSION_INDEX_MANIFEST,
    SESSION_INDEX_SCHEMA_VERSION,
} from '#/app/sessionIndex/sessionIndexModel';
import { ITelemetryService, noopTelemetryService } from '#/app/telemetry/telemetry';
import { FileStorageService } from '#/persistence/backends/node-fs/fileStorageService';
import {
    drainQueryStoreDisposals,
    SqliteQueryStore,
} from '#/persistence/backends/sqlite/sqliteQueryStore';
import { DATABASE_SECTION } from '#/persistence/configSection';
import { IQueryStore } from '#/persistence/interface/queryStore';
import { IFileSystemStorageService } from '#/persistence/interface/storage';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { stubLog } from '../../_base/log/stubs';
import { stubBootstrap } from '../bootstrap/stubs';
import { stubConfigService } from '../config/stubs';
import { recordingTelemetry, type TelemetryRecord } from '../telemetry/stubs';
const scopedTestServices: ScopedTestServices = {
  app: (add) => {
    add(ISessionIndexMirror, SessionIndexMirror, ScopeActivation.OnDemand, 'sessionIndex');
    add(IQueryStore, SqliteQueryStore, ScopeActivation.OnDemand, 'storage');
  },
};

const WORKSPACE = 'wd_test';
const GENERATION = 1;

function summary(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    projectId: WORKSPACE,
    createdAt: 1,
    updatedAt: 2,
    archived: false,
    ...overrides,
  };
}

function expectOnlySqliteTimings(records: readonly TelemetryRecord[]): void {
  for (const { event, properties } of records) {
    expect(event).toBe('session_index_sqlite_slow');
    expect(properties?.['operation']).toEqual(expect.any(String));
    expect(properties?.['duration_ms']).toBeGreaterThanOrEqual(200);
  }
}

describe('SessionIndexMirror', () => {
  let homeDir: string;
  let disposeHost: (() => void) | undefined;
  let queryStore: IQueryStore;
  let mirror: ISessionIndexMirror;

  beforeEach(async () => {
    homeDir = await fsp.mkdtemp(join(os.tmpdir(), 'session-mirror-'));
  });

  afterEach(async () => {
    vi.useRealTimers();
    disposeHost?.();
    disposeHost = undefined;
    await drainSessionIndexMirror();
    await drainQueryStoreDisposals();
    await fsp.rm(homeDir, { recursive: true, force: true });
  });

  async function publishGeneration(): Promise<void> {
    await queryStore.setCheckpoint(SESSION_INDEX_MANIFEST, {
      seq: GENERATION,
      schemaVersion: SESSION_INDEX_SCHEMA_VERSION,
    });
  }

  function fakeFlushTimers(): void {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  }

  function build(
    baseEnabled = true,
    telemetry: ITelemetryService = noopTelemetryService,
    log: ILogService = stubLog(),
  ): ISessionIndexMirror {
    const host = createScopedTestHost([
      stubPair(IBootstrapService, stubBootstrap(homeDir)),
      stubPair(IFileSystemStorageService, new FileStorageService(homeDir)),
      stubPair(ILogService, log),
      stubPair(IConfigService, stubConfigService({ [DATABASE_SECTION]: { base: baseEnabled } })),
      stubPair(ITelemetryService, telemetry),
    ], scopedTestServices);
    disposeHost = () => {
      host.dispose();
    };
    queryStore = host.app.accessor.get(IQueryStore);
    mirror = host.app.accessor.get(ISessionIndexMirror);
    return mirror;
  }

  it('coalesces updates per session and drains summaries with SQL counts', async () => {
    build();
    await publishGeneration();

    mirror.record(summary('a', { title: 'first', updatedAt: 1 }));
    mirror.record(summary('a', { title: 'latest', updatedAt: 5 }));
    mirror.record(summary('b', { archived: true, updatedAt: 3 }));
    expect(mirror.pending().map((s) => s.id).sort()).toEqual(['a', 'b']);

    await mirror.drain();
    expect(mirror.pending()).toEqual([]);

    const stored = await queryStore.getMany<{ title?: string; archived: boolean }>(
      SESSION_COLLECTION,
      ['a', 'b'],
    );
    expect(stored.get('a')).toMatchObject({ title: 'latest', archived: false });
    expect(stored.get('b')).toMatchObject({ archived: true });
    expect(await queryStore.count(SESSION_COLLECTION, { projectId: WORKSPACE, archived: false })).toBe(1);
    expect(await queryStore.count(SESSION_COLLECTION, { projectId: WORKSPACE })).toBe(2);
  });

  it('writes one dirty marker at a time per session, and one more for records that arrive meanwhile', async () => {
    const append = vi.spyOn(FileStorageService.prototype, 'append');
    build();

    for (let updatedAt = 1; updatedAt <= 5; updatedAt += 1) mirror.record(summary('a', { updatedAt }));
    mirror.record(summary('b', { updatedAt: 1 }));
    disposeHost?.();
    disposeHost = undefined;
    await drainSessionIndexMirror();

    const marks = append.mock.calls
      .filter(([scope]) => scope.endsWith('/.index-dirty'))
      .map(([, key]) => key.slice(0, key.lastIndexOf('.')));
    expect(marks.filter((id) => id === 'a')).toHaveLength(2);
    expect(marks.filter((id) => id === 'b')).toHaveLength(1);
    expect((await fsp.readdir(join(homeDir, 'sessions/.index-dirty'))).some((name) => name.startsWith('a.'))).toBe(true);
  });

  it('tracks archive transitions against the stored summary', async () => {
    build();
    await publishGeneration();
    await queryStore.put(SESSION_COLLECTION, 'a', summary('a'));

    mirror.record(summary('a', { archived: true, updatedAt: 9 }));
    await mirror.drain();

    expect(await queryStore.count(SESSION_COLLECTION, { projectId: WORKSPACE, archived: false })).toBe(0);
    expect(await queryStore.count(SESSION_COLLECTION, { projectId: WORKSPACE, archived: true })).toBe(1);
  });

  it('is a no-op when the read model is disabled', async () => {
    build(false);
    mirror.record(summary('a'));
    expect(mirror.pending()).toEqual([]);
    await mirror.drain();
  });

  it('never blocks record on the query store', async () => {
    const host = createScopedTestHost([
      stubPair(IBootstrapService, stubBootstrap(homeDir)),
      stubPair(IFileSystemStorageService, new FileStorageService(homeDir)),
      stubPair(ILogService, stubLog()),
      stubPair(IConfigService, stubConfigService({ [DATABASE_SECTION]: { base: true } })),
      stubPair(ITelemetryService, noopTelemetryService),
    ], scopedTestServices);
    disposeHost = () => {
      host.dispose();
    };
    queryStore = host.app.accessor.get(IQueryStore);
    const real = queryStore.getCheckpoint.bind(queryStore);
    queryStore.getCheckpoint = async (source: string) => {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      return real(source);
    };
    mirror = host.app.accessor.get(ISessionIndexMirror);

    const t0 = performance.now();
    for (let i = 0; i < 600; i++) {
      mirror.record(summary(`s${i}`, { updatedAt: i }));
    }
    const elapsed = performance.now() - t0;
    expect(elapsed).toBeLessThan(500);
    expect(mirror.pending().length).toBe(600);
  }, 10_000);

  it('keeps entries queued when no generation is published yet', async () => {
    build();
    mirror.record(summary('a'));
    await mirror.drain();
    expect(mirror.pending().map((s) => s.id)).toEqual(['a']);

    await queryStore.setCheckpoint(SESSION_INDEX_MANIFEST, {
      seq: GENERATION,
      schemaVersion: SESSION_INDEX_SCHEMA_VERSION + 1,
    });
    await mirror.drain();
    expect(mirror.pending().map((s) => s.id)).toEqual(['a']);
    expect(await queryStore.get(SESSION_COLLECTION, 'a')).toBeUndefined();
  });

  it.each([
    { stuckOn: 'no generation is published', failingStore: false },
    { stuckOn: 'the store keeps failing', failingStore: true },
  ])('stops reading the query store once disposed with entries still queued because $stuckOn', async ({ failingStore }) => {
    fakeFlushTimers();
    try {
      build();
      if (failingStore) {
        await publishGeneration();
        queryStore.batch = async () => {
          throw new Error('injected flush failure');
        };
      }
      mirror.record(summary('a'));
      await mirror.drain();
      expect(mirror.pending().map((s) => s.id)).toEqual(['a']);

      disposeHost?.();
      disposeHost = undefined;
      await drainSessionIndexMirror();
      await drainQueryStoreDisposals();

      let readsAfterClose = 0;
      const realGetCheckpoint = queryStore.getCheckpoint.bind(queryStore);
      queryStore.getCheckpoint = async (source: string) => {
        readsAfterClose += 1;
        return realGetCheckpoint(source);
      };
      await vi.advanceTimersByTimeAsync(1_000);
      expect(readsAfterClose).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps slow SQLite open telemetry distinct from giving up before a generation exists', async () => {
    const records: TelemetryRecord[] = [];
    build(true, recordingTelemetry(records));
    let tick = 0;
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => {
      tick += 354;
      return tick;
    });
    try {
      expect(await queryStore.getCheckpoint(SESSION_INDEX_MANIFEST)).toBeUndefined();
    } finally {
      clock.mockRestore();
    }

    expect(records).toContainEqual(expect.objectContaining({
      event: 'session_index_sqlite_slow',
      properties: expect.objectContaining({ operation: 'open.pragmas' }),
    }));
    mirror.record(summary('a'));
    await mirror.drain();
    expect(mirror.pending().map(item => item.id)).toEqual(['a']);
    expectOnlySqliteTimings(records);
  });

  it('waits for a published generation without polling or counting toward giving up', async () => {
    fakeFlushTimers();
    const records: TelemetryRecord[] = [];
    build(true, recordingTelemetry(records));
    expect(await queryStore.getCheckpoint(SESSION_INDEX_MANIFEST)).toBeUndefined();
    const readCheckpoint = queryStore.getCheckpoint.bind(queryStore);
    let manifestReads = 0;
    queryStore.getCheckpoint = async (source: string) => {
      manifestReads += 1;
      return readCheckpoint(source);
    };

    const ids = ['a', 'b', 'c', 'd', 'e', 'f'];
    mirror.record(summary(ids[0]!));
    await vi.advanceTimersByTimeAsync(2_000);
    expect(manifestReads).toBe(1);
    for (const id of ids.slice(1)) {
      mirror.record(summary(id));
      await vi.advanceTimersByTimeAsync(2_000);
    }
    expect(manifestReads).toBe(ids.length);
    expectOnlySqliteTimings(records);

    await publishGeneration();
    mirror.generationPublished();
    await vi.advanceTimersByTimeAsync(100);
    expect(mirror.pending()).toEqual([]);
    expect((await queryStore.getMany(SESSION_COLLECTION, ids)).size).toBe(ids.length);

    await vi.advanceTimersByTimeAsync(2_000);
    expect(manifestReads).toBe(ids.length + 1);
  });

  it.each([
    { andThen: 'nothing else happens', drainJoinsStaleFlush: false },
    { andThen: 'a drain joins that flush', drainJoinsStaleFlush: true },
  ])('flushes after a generation published while an earlier flush was still reading the manifest and $andThen', async ({ drainJoinsStaleFlush }) => {
    fakeFlushTimers();
    build();
    const readCheckpoint = queryStore.getCheckpoint.bind(queryStore);
    expect(await readCheckpoint(SESSION_INDEX_MANIFEST)).toBeUndefined();
    let releaseStaleRead: () => void = () => {};
    const staleReadHeld = new Promise<void>((resolve) => {
      releaseStaleRead = resolve;
    });
    onTestFinished(() => releaseStaleRead());
    let manifestReads = 0;
    queryStore.getCheckpoint = async (source: string) => {
      const manifest = await readCheckpoint(source);
      manifestReads += 1;
      if (manifestReads === 1) await staleReadHeld;
      return manifest;
    };

    mirror.record(summary('a'));
    await vi.advanceTimersByTimeAsync(100);
    expect(manifestReads).toBe(1);

    await publishGeneration();
    mirror.generationPublished();
    if (drainJoinsStaleFlush) {
      const drained = mirror.drain();
      releaseStaleRead();
      await drained;
    } else {
      await vi.advanceTimersByTimeAsync(100);
      releaseStaleRead();
    }
    await vi.advanceTimersByTimeAsync(100);

    expect(mirror.pending()).toEqual([]);
    expect(await queryStore.get(SESSION_COLLECTION, 'a')).toMatchObject({ id: 'a' });
  });

  it('keeps a summary re-recorded while its eviction waits for an in-flight flush out of later flushes', async () => {
    fakeFlushTimers();
    build();
    await publishGeneration();
    const writeBatch = queryStore.batch.bind(queryStore);
    let releaseFirstBatch: () => void = () => {};
    const firstBatchHeld = new Promise<void>((resolve) => {
      releaseFirstBatch = resolve;
    });
    onTestFinished(() => releaseFirstBatch());
    const written: string[][] = [];
    queryStore.batch = async (ops) => {
      written.push(ops.map((op) => op.key));
      if (written.length === 1) await firstBatchHeld;
      return writeBatch(ops);
    };

    mirror.record(summary('a'));
    await vi.advanceTimersByTimeAsync(100);
    expect(written).toEqual([['a']]);
    mirror.record(summary('b'));
    await vi.advanceTimersByTimeAsync(100);
    const evicted = mirror.evict('a');
    mirror.record(summary('a', { updatedAt: 9 }));
    releaseFirstBatch();
    await evicted;
    await vi.advanceTimersByTimeAsync(100);

    expect(written).toEqual([['a'], ['b']]);
    expect(mirror.pending()).toEqual([]);
  });

  it('stops retrying a failing store after giving up until the next record', async () => {
    fakeFlushTimers();
    const warnings: string[] = [];
    build(true, noopTelemetryService, {
      ...stubLog(),
      warn: (message) => {
        warnings.push(message);
      },
    });
    await publishGeneration();
    let attempts = 0;
    queryStore.batch = async () => {
      attempts += 1;
      throw new Error('injected flush failure');
    };

    mirror.record(summary('a'));
    await vi.advanceTimersByTimeAsync(2_000);
    expect(attempts).toBe(5);

    mirror.record(summary('b'));
    await vi.advanceTimersByTimeAsync(2_000);
    expect(attempts).toBe(6);
    expect(mirror.pending().map((s) => s.id)).toEqual(['a', 'b']);
    expect(warnings.filter((message) => message.includes('session index mirror'))).toEqual([
      'failed to flush session index mirror chunk',
      'session index mirror giving up until the next record; reconciliation will heal',
    ]);
  });

  it('retries a failed flush instead of dropping entries', async () => {
    build();
    await publishGeneration();

    const realBatch = queryStore.batch.bind(queryStore);
    let failures = 1;
    queryStore.batch = async (ops) => {
      if (failures > 0) {
        failures -= 1;
        throw new Error('injected flush failure');
      }
      return realBatch(ops);
    };

    mirror.record(summary('a', { updatedAt: 7 }));
    await mirror.drain();
    expect(mirror.pending().map((s) => s.id)).toEqual(['a']);

    await mirror.drain();
    expect(mirror.pending()).toEqual([]);
    expect(await queryStore.get(SESSION_COLLECTION, 'a')).toMatchObject({
      id: 'a',
    });
  });

  it('tracks the give-up event once per consecutive failure episode', async () => {
    const records: TelemetryRecord[] = [];
    build(true, recordingTelemetry(records));
    await publishGeneration();

    const realBatch = queryStore.batch.bind(queryStore);
    queryStore.batch = async () => {
      throw new Error('injected flush failure');
    };
    const giveUps = (): TelemetryRecord[] =>
      records.filter((record) => record.event === 'session_index_mirror_give_up');

    mirror.record(summary('a'));
    for (let i = 0; i < 8; i++) await mirror.drain();
    expect(giveUps()).toHaveLength(1);
    expect(giveUps()[0]?.properties).toMatchObject({
      pending_count: 1,
      consecutive_failures: 5,
    });

    queryStore.batch = realBatch;
    await mirror.drain();
    expect(mirror.pending()).toEqual([]);

    queryStore.batch = async () => {
      throw new Error('injected flush failure');
    };
    mirror.record(summary('a', { updatedAt: 9 }));
    for (let i = 0; i < 6; i++) await mirror.drain();
    expect(giveUps()).toHaveLength(2);
  });

  it('counts only store errors toward giving up, not flushes before a generation is published', async () => {
    const records: TelemetryRecord[] = [];
    build(true, recordingTelemetry(records));
    const giveUps = (): TelemetryRecord[] =>
      records.filter((record) => record.event === 'session_index_mirror_give_up');

    mirror.record(summary('a'));
    for (let i = 0; i < 5; i++) await mirror.drain();
    expectOnlySqliteTimings(records);

    await publishGeneration();
    queryStore.batch = async () => {
      throw new Error('injected flush failure');
    };
    for (let i = 0; i < 4; i++) await mirror.drain();
    expect(giveUps()).toEqual([]);

    for (let i = 0; i < 3; i++) await mirror.drain();
    expect(giveUps()).toHaveLength(1);
    expect(giveUps()[0]?.properties).toMatchObject({
      pending_count: 1,
      consecutive_failures: 5,
    });
  });
});

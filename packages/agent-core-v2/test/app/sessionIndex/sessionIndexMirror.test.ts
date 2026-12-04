import { promises as fsp } from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { LifecycleScope } from '#/app/scopes';
import {
  ScopeActivation,
  _clearScopedRegistryForTests,
  registerScopedService,
} from '#/_base/di/scope';
import { createScopedTestHost, stubPair } from '#/_base/di/test';
import { ILogService } from '#/_base/log/log';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IConfigService } from '#/app/config/config';
import { ITelemetryService, noopTelemetryService } from '#/app/telemetry/telemetry';
import { ISessionIndexMirror } from '#/app/sessionIndex/sessionIndex';
import {
  SESSION_COLLECTION,
  SESSION_INDEX_MANIFEST,
  SESSION_INDEX_SCHEMA_VERSION,
} from '#/app/sessionIndex/sessionIndexModel';
import {
  drainSessionIndexMirror,
  SessionIndexMirror,
} from '#/app/sessionIndex/sessionIndexMirrorService';
import {
  drainQueryStoreDisposals,
  SqliteQueryStore,
} from '#/persistence/backends/sqlite/sqliteQueryStore';
import { FileStorageService } from '#/persistence/backends/node-fs/fileStorageService';
import { DATABASE_SECTION } from '#/persistence/configSection';
import { IQueryStore } from '#/persistence/interface/queryStore';
import { IFileSystemStorageService } from '#/persistence/interface/storage';

import { stubBootstrap } from '../bootstrap/stubs';
import { stubConfigService } from '../config/stubs';
import { recordingTelemetry, type TelemetryRecord } from '../telemetry/stubs';
import { stubLog } from '../../_base/log/stubs';

const WORKSPACE = 'wd_test';
const GENERATION = 1;

function summary(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    workspaceId: WORKSPACE,
    createdAt: 1,
    updatedAt: 2,
    archived: false,
    ...overrides,
  };
}

describe('SessionIndexMirror', () => {
  let homeDir: string;
  let disposeHost: (() => void) | undefined;
  let queryStore: IQueryStore;
  let mirror: ISessionIndexMirror;

  beforeEach(async () => {
    _clearScopedRegistryForTests();
    registerScopedService(
      LifecycleScope.App,
      ISessionIndexMirror,
      SessionIndexMirror,
      ScopeActivation.OnDemand,
      'sessionIndex',
    );
    registerScopedService(
      LifecycleScope.App,
      IQueryStore,
      SqliteQueryStore,
      ScopeActivation.OnDemand,
      'storage',
    );
    homeDir = await fsp.mkdtemp(join(os.tmpdir(), 'session-mirror-'));
  });

  afterEach(async () => {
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

  function build(
    baseEnabled = true,
    telemetry: ITelemetryService = noopTelemetryService,
  ): ISessionIndexMirror {
    const host = createScopedTestHost([
      stubPair(IBootstrapService, stubBootstrap(homeDir)),
      stubPair(IFileSystemStorageService, new FileStorageService(homeDir)),
      stubPair(ILogService, stubLog()),
      stubPair(IConfigService, stubConfigService({ [DATABASE_SECTION]: { base: baseEnabled } })),
      stubPair(ITelemetryService, telemetry),
    ]);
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
    expect(await queryStore.count(SESSION_COLLECTION, { workspaceId: WORKSPACE, archived: false })).toBe(1);
    expect(await queryStore.count(SESSION_COLLECTION, { workspaceId: WORKSPACE })).toBe(2);
  });

  it('tracks archive transitions against the stored summary', async () => {
    build();
    await publishGeneration();
    await queryStore.put(SESSION_COLLECTION, 'a', summary('a'));

    mirror.record(summary('a', { archived: true, updatedAt: 9 }));
    await mirror.drain();

    expect(await queryStore.count(SESSION_COLLECTION, { workspaceId: WORKSPACE, archived: false })).toBe(0);
    expect(await queryStore.count(SESSION_COLLECTION, { workspaceId: WORKSPACE, archived: true })).toBe(1);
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
    ]);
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

  it('stops reading the query store once disposed with entries still queued', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      build();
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

  it('tracks the give-up event when unpublished flushes precede a throwing one', async () => {
    const records: TelemetryRecord[] = [];
    build(true, recordingTelemetry(records));

    mirror.record(summary('a'));
    for (let i = 0; i < 5; i++) await mirror.drain();
    expect(records).toEqual([]);

    await publishGeneration();
    queryStore.batch = async () => {
      throw new Error('injected flush failure');
    };
    for (let i = 0; i < 3; i++) await mirror.drain();
    const giveUps = records.filter((record) => record.event === 'session_index_mirror_give_up');
    expect(giveUps).toHaveLength(1);
    expect(giveUps[0]?.properties).toMatchObject({
      pending_count: 1,
      consecutive_failures: 6,
    });
  });
});

import { setImmediate as yieldToEventLoop } from 'node:timers/promises';

import { ILogService } from '#/_base/log/log';
import { IAtomicDocumentStore } from '#/persistence/interface/atomicDocumentStore';
import { IQueryStore, type WriteOp } from '#/persistence/interface/queryStore';
import { IFileSystemStorageService } from '#/persistence/interface/storage';

import { type SessionSummary } from './sessionIndex';
import {
  clearDirtyMarks,
  dirtyMarkSessionIds,
  listDirtyMarks,
} from './sessionIndexDirtyJournal';
import {
  SESSION_COLLECTION,
  SESSION_INDEX_MANIFEST,
  SESSION_INDEX_SCHEMA_VERSION,
} from './sessionIndexModel';
import {
  listSessionIds,
  listProjectIds,
  mapBounded,
  readSessionSummary,
  SessionScanCache,
  summaryEquals,
} from './sessionIndexSource';

const PROJECTION_BATCH_SIZE = 250;
const SCAN_CONCURRENCY = 16;

export interface SessionIndexProjectorDeps {
  readonly storage: IFileSystemStorageService;
  readonly docs: IAtomicDocumentStore;
  readonly queryStore: IQueryStore;
  readonly log: ILogService;
  readonly sessionsScope: string;
  readonly scanCache: SessionScanCache;
  readonly primaryByWorkspace: () => Promise<Readonly<Record<string, string>>>;
}

export interface ProjectionResult {
  readonly generation: number;
  readonly sessions: number;
}

export interface ReconcileResult {
  readonly sessions: number;
  readonly upserted: number;
  readonly removed: number;
}

export class SessionIndexProjector {
  constructor(private readonly deps: SessionIndexProjectorDeps) {}

  invalidateScan(sessionId?: string): void {
    this.deps.scanCache.invalidate(sessionId);
  }

  async project(generation: number): Promise<ProjectionResult> {
    const { queryStore, storage, log, sessionsScope, scanCache } = this.deps;
    const epoch = queryStore.storeEpoch();
    const primaryByWorkspace = await this.deps.primaryByWorkspace();
    const authoritative = new Map<string, string>();
    const workspaceSignals: Record<string, number> = {};
    let signalsComplete = true;
    let sourceSessionCount = 0;
    let batch: WriteOp[] = [];

    const flushBatch = async (): Promise<void> => {
      if (batch.length === 0) return;
      const current = batch;
      batch = [];
      await queryStore.batch(current);
      await yieldToEventLoop();
    };

    for (const workspaceId of await listProjectIds(storage, sessionsScope)) {
      const signal = await storage.mtime(sessionsScope, workspaceId);
      if (signal === undefined) signalsComplete = false;
      else workspaceSignals[workspaceId] = signal;
      const sessionIds = await listSessionIds(storage, sessionsScope, workspaceId);
      sourceSessionCount += sessionIds.length;
      for (let start = 0; start < sessionIds.length; start += PROJECTION_BATCH_SIZE) {
        const chunk = sessionIds.slice(start, start + PROJECTION_BATCH_SIZE);
        const summaries = await mapBounded(chunk, SCAN_CONCURRENCY, (sessionId) =>
          scanCache.resolve(workspaceId, sessionId, primaryByWorkspace[workspaceId]),
        );
        for (const summary of summaries) {
          authoritative.set(summary.id, workspaceId);
          batch.push({ kind: 'put', collection: SESSION_COLLECTION, key: summary.id, value: summary });
        }
        await flushBatch();
      }
    }
    await flushBatch();

    const staleKeys = (await queryStore.listKeys(SESSION_COLLECTION)).filter(
      (key) => !authoritative.has(key),
    );
    for (let start = 0; start < staleKeys.length; start += PROJECTION_BATCH_SIZE) {
      const removals: WriteOp[] = staleKeys
        .slice(start, start + PROJECTION_BATCH_SIZE)
        .map((key) => ({ kind: 'delete', collection: SESSION_COLLECTION, key }));
      await queryStore.batch(removals);
      await yieldToEventLoop();
    }

    scanCache.prune(new Set(authoritative.keys()));
    try {
      await scanCache.persist();
    } catch (error) {
      log.warn('session index scan cache write failed', { error: String(error) });
    }
    await queryStore.setCheckpoint(
      SESSION_INDEX_MANIFEST,
      {
        seq: generation,
        sourceSessionCount,
        schemaVersion: SESSION_INDEX_SCHEMA_VERSION,
        workspaceSignals: signalsComplete ? workspaceSignals : undefined,
        workspacePrimaries: primaryByWorkspace,
      },
      epoch,
    );
    log.info('session index generation published', {
      generation,
      sessions: authoritative.size,
    });
    return { generation, sessions: authoritative.size };
  }

  async reconcile(generation: number): Promise<ReconcileResult> {
    const { queryStore, docs, storage, log, sessionsScope } = this.deps;
    const epoch = queryStore.storeEpoch();
    const marks = await listDirtyMarks(storage, sessionsScope);
    const changed = dirtyMarkSessionIds(marks);

    const workspaceIds = await listProjectIds(storage, sessionsScope);
    const primaryByWorkspace = await this.deps.primaryByWorkspace();
    const authoritative = new Map<string, string>();
    const workspaceSignals: Record<string, number> = {};
    let signalsComplete = true;
    for (const workspaceId of workspaceIds) {
      const signal = await storage.mtime(sessionsScope, workspaceId);
      if (signal === undefined) signalsComplete = false;
      else workspaceSignals[workspaceId] = signal;
      for (const sessionId of await listSessionIds(storage, sessionsScope, workspaceId)) {
        authoritative.set(sessionId, workspaceId);
      }
    }
    const storedKeys = await queryStore.listKeys(SESSION_COLLECTION);
    const stored = new Set(storedKeys);
    for (const sessionId of authoritative.keys()) {
      if (!stored.has(sessionId)) changed.add(sessionId);
    }
    for (const key of storedKeys) {
      if (!authoritative.has(key)) changed.add(key);
    }

    const olds = await queryStore.getMany<SessionSummary>(SESSION_COLLECTION, [...changed]);
    const upserts: WriteOp[] = [];
    const removals: WriteOp[] = [];
    await mapBounded([...changed], SCAN_CONCURRENCY, async (sessionId) => {
      const workspaceId = authoritative.get(sessionId);
      const summary =
        workspaceId === undefined
          ? undefined
          : await readSessionSummary(
              docs,
              sessionsScope,
              workspaceId,
              sessionId,
              primaryByWorkspace[workspaceId],
            );
      if (summary === undefined) {
        if (olds.get(sessionId) !== undefined) {
          removals.push({ kind: 'delete', collection: SESSION_COLLECTION, key: sessionId });
        }
        return;
      }
      const existing = olds.get(sessionId);
      if (existing === undefined || !summaryEquals(existing, summary)) {
        upserts.push({
          kind: 'put',
          collection: SESSION_COLLECTION,
          key: sessionId,
          value: summary,
        });
      }
    });

    const ops = [...upserts, ...removals];
    for (let start = 0; start < ops.length; start += PROJECTION_BATCH_SIZE) {
      await queryStore.batch(ops.slice(start, start + PROJECTION_BATCH_SIZE));
      await yieldToEventLoop();
    }
    const manifest = await queryStore.getCheckpoint(SESSION_INDEX_MANIFEST);
    if (manifest?.seq === generation) {
      await queryStore.setCheckpoint(
        SESSION_INDEX_MANIFEST,
        {
          seq: generation,
          sourceSessionCount: authoritative.size,
          schemaVersion: SESSION_INDEX_SCHEMA_VERSION,
          workspaceSignals: signalsComplete ? workspaceSignals : undefined,
          workspacePrimaries: primaryByWorkspace,
        },
        epoch,
      );
    }
    await clearDirtyMarks(storage, sessionsScope, marks);
    const result = {
      sessions: authoritative.size,
      upserted: upserts.length,
      removed: removals.length,
    };
    if (result.upserted > 0 || result.removed > 0) {
      log.info('session index reconciliation repaired drift', { generation, ...result });
    }
    return result;
  }
}

import { setImmediate as yieldToEventLoop } from 'node:timers/promises';

import { ILogService } from '#/_base/log/log';
import type { SessionIndexReconciledEvent } from '#/app/telemetry/events';
import type { ITelemetryService } from '#/app/telemetry/telemetry';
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
  statSessionStateFile,
  summaryEquals,
} from './sessionIndexSource';

const PROJECTION_BATCH_SIZE = 250;
const SCAN_CONCURRENCY = 16;
const SHARED_SCAN_REUSE_MS = 10_000;

export interface SessionIndexProjectorDeps {
  readonly storage: IFileSystemStorageService;
  readonly docs: IAtomicDocumentStore;
  readonly queryStore: IQueryStore;
  readonly log: ILogService;
  readonly telemetry: ITelemetryService;
  readonly sessionsScope: string;
  readonly scanCache: SessionScanCache;
  readonly shutdownSignal: AbortSignal;
  readonly primaryByProject: () => Promise<Readonly<Record<string, string>>>;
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

export interface AuthoritativeScan {
  readonly summaries: readonly SessionSummary[];
  readonly sourceSessionCount: number;
  readonly projectSignals?: Record<string, number>;
  readonly primaryByProject: Readonly<Record<string, string>>;
}

interface ScanSlot {
  readonly promise: Promise<AuthoritativeScan>;
  reusableUntil: number;
  settled: boolean;
  value?: AuthoritativeScan;
}

export class SessionIndexProjector {
  private scanSlot: ScanSlot | undefined;

  constructor(private readonly deps: SessionIndexProjectorDeps) {}

  invalidateScan(sessionId?: string): void {
    this.scanSlot = undefined;
    this.deps.scanCache.invalidate(sessionId);
  }

  sharedScan(): Promise<AuthoritativeScan> {
    const slot = this.scanSlot;
    if (slot !== undefined && (!slot.settled || Date.now() < slot.reusableUntil)) {
      return slot.promise;
    }
    return this.startScan();
  }

  async sharedScanForRead(
    isFresh: (scan: AuthoritativeScan) => Promise<boolean>,
  ): Promise<AuthoritativeScan> {
    const slot = this.scanSlot;
    if (slot !== undefined && !slot.settled) return slot.promise;
    if (slot?.value !== undefined && Date.now() < slot.reusableUntil) {
      if (await isFresh(slot.value)) return slot.value;
      if (this.scanSlot !== slot && this.scanSlot !== undefined) return this.scanSlot.promise;
    }
    return this.startScan();
  }

  private startScan(): Promise<AuthoritativeScan> {
    this.deps.shutdownSignal.throwIfAborted();
    const slot: ScanSlot = {
      promise: this.scanAuthoritative(),
      reusableUntil: 0,
      settled: false,
    };
    void slot.promise.then(
      (value) => {
        slot.value = value;
        slot.reusableUntil = Date.now() + SHARED_SCAN_REUSE_MS;
        slot.settled = true;
      },
      () => {
        slot.settled = true;
        if (this.scanSlot === slot) this.scanSlot = undefined;
      },
    );
    this.scanSlot = slot;
    return slot.promise;
  }

  private async scanAuthoritative(): Promise<AuthoritativeScan> {
    const { storage, log, sessionsScope, scanCache } = this.deps;
    const primaryByProject = await this.deps.primaryByProject();
    const summaries: SessionSummary[] = [];
    const projectSignals: Record<string, number> = {};
    let signalsComplete = true;
    let sourceSessionCount = 0;

    for (const projectId of await listProjectIds(storage, sessionsScope)) {
      const signal = await storage.mtime(sessionsScope, projectId);
      if (signal === undefined) signalsComplete = false;
      else projectSignals[projectId] = signal;
      const sessionIds = await listSessionIds(storage, sessionsScope, projectId);
      sourceSessionCount += sessionIds.length;
      for (let start = 0; start < sessionIds.length; start += PROJECTION_BATCH_SIZE) {
        const chunk = sessionIds.slice(start, start + PROJECTION_BATCH_SIZE);
        const resolved = await mapBounded(chunk, SCAN_CONCURRENCY, (sessionId) =>
          scanCache.resolve(projectId, sessionId, primaryByProject[projectId]),
        );
        for (const summary of resolved) summaries.push(summary);
        await yieldToEventLoop();
      }
    }

    scanCache.prune(new Set(summaries.map((summary) => summary.id)));
    try {
      await scanCache.persist();
    } catch (error) {
      log.warn('session index scan cache write failed', { error: String(error) });
    }
    return {
      summaries,
      sourceSessionCount,
      projectSignals: signalsComplete ? projectSignals : undefined,
      primaryByProject,
    };
  }

  async project(generation: number): Promise<ProjectionResult> {
    const { queryStore, log, docs, storage, sessionsScope } = this.deps;
    const epoch = queryStore.storeEpoch();
    const scan = this.sharedScan();
    try {
      const { summaries, sourceSessionCount, projectSignals, primaryByProject } = await scan;
      for (let start = 0; start < summaries.length; start += PROJECTION_BATCH_SIZE) {
        const batch: WriteOp[] = summaries
          .slice(start, start + PROJECTION_BATCH_SIZE)
          .map((summary) => ({
            kind: 'put',
            collection: SESSION_COLLECTION,
            key: summary.id,
            value: summary,
          }));
        await queryStore.batch(batch);
        await yieldToEventLoop();
      }

      const liveIds = new Set(summaries.map((summary) => summary.id));
      const unscanned = (await queryStore.listKeys(SESSION_COLLECTION)).filter(
        (key) => !liveIds.has(key),
      );
      const unscannedSummaries = await queryStore.getMany<SessionSummary>(SESSION_COLLECTION, unscanned);
      const staleKeys = await mapBounded(unscanned, SCAN_CONCURRENCY, async (key) => {
        const projectId = unscannedSummaries.get(key)?.projectId;
        if (projectId === undefined) return key;
        if ((await statSessionStateFile(storage, sessionsScope, projectId, key)) === undefined) return key;
        const summary = await readSessionSummary(docs, sessionsScope, projectId, key);
        return summary === undefined ? key : undefined;
      });
      for (let start = 0; start < staleKeys.length; start += PROJECTION_BATCH_SIZE) {
        const removals: WriteOp[] = staleKeys
          .slice(start, start + PROJECTION_BATCH_SIZE)
          .map((key) => ({ kind: 'delete', collection: SESSION_COLLECTION, key }));
        await queryStore.batch(removals);
        await yieldToEventLoop();
      }

      await queryStore.setCheckpoint(
        SESSION_INDEX_MANIFEST,
        {
          seq: generation,
          sourceSessionCount,
          schemaVersion: SESSION_INDEX_SCHEMA_VERSION,
          projectSignals,
          projectPrimaries: primaryByProject,
        },
        epoch,
      );
      log.info('session index generation published', {
        generation,
        sessions: summaries.length,
      });
      return { generation, sessions: summaries.length };
    } finally {
      if (this.scanSlot?.promise === scan) this.scanSlot = undefined;
    }
  }

  async reconcile(
    generation: number,
    trigger: SessionIndexReconciledEvent['trigger'],
  ): Promise<ReconcileResult> {
    const { queryStore, docs, storage, log, sessionsScope, telemetry } = this.deps;
    const startedAt = Date.now();
    const epoch = queryStore.storeEpoch();
    const marks = await listDirtyMarks(storage, sessionsScope);
    const changed = dirtyMarkSessionIds(marks);

    const projectIds = await listProjectIds(storage, sessionsScope);
    const primaryByProject = await this.deps.primaryByProject();
    const authoritative = new Map<string, string>();
    const projectSignals: Record<string, number> = {};
    let signalsComplete = true;
    for (const projectId of projectIds) {
      const signal = await storage.mtime(sessionsScope, projectId);
      if (signal === undefined) signalsComplete = false;
      else projectSignals[projectId] = signal;
      for (const sessionId of await listSessionIds(storage, sessionsScope, projectId)) {
        authoritative.set(sessionId, projectId);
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
      const projectId = authoritative.get(sessionId);
      const summary =
        projectId === undefined
          ? undefined
          : await readSessionSummary(
              docs,
              sessionsScope,
              projectId,
              sessionId,
              primaryByProject[projectId],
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
    if (manifest?.seq === generation && manifest.schemaVersion === SESSION_INDEX_SCHEMA_VERSION) {
      await queryStore.setCheckpoint(
        SESSION_INDEX_MANIFEST,
        {
          seq: generation,
          sourceSessionCount: authoritative.size,
          schemaVersion: SESSION_INDEX_SCHEMA_VERSION,
          projectSignals: signalsComplete ? projectSignals : undefined,
          projectPrimaries: primaryByProject,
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
    telemetry.track2('session_index_reconciled', {
      trigger,
      duration_ms: Date.now() - startedAt,
      scanned_sessions: result.sessions,
      upserted: result.upserted,
      removed: result.removed,
    });
    return result;
  }
}

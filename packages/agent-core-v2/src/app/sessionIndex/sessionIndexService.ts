import { setImmediate as yieldToEventLoop, setTimeout as delay } from 'node:timers/promises';

import { DisposableStore, MutableDisposable, type IDisposable } from '#/_base/di/lifecycle';
import { ref, type LiveRef } from '#/_base/di/instantiation';
import { IProjectService } from '#/app/project/project';
import { IProjectPersistence } from '#/app/project/projectPersistence';
import { ILogService } from '#/_base/log/log';
import { IntervalTimer } from '#/_base/utils/timer';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IConfigService } from '#/app/config/config';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import type {
  SessionIndexDegradedEvent,
  SessionIndexReadFallbackEvent,
  SessionIndexReconciledEvent,
} from '#/app/telemetry/events';
import {
  SESSION_INDEX_KEY,
  SESSION_INDEX_SCOPE,
  readSessionIndexEntries,
} from '#/app/project/projectAlias';
import { isProjectChat, isVisibleToClient, listedVisibility, lostProjectId, PROJECT_CHAT_CLIENTS } from '#/app/clientKind/clientKind';
import { isError2 } from '#/errors';
import { databaseBaseEnabled } from '#/persistence/configSection';
import { sqliteErrorType } from '#/persistence/sqliteError';
import { IAtomicDocumentStore } from '#/persistence/interface/atomicDocumentStore';
import { ISessionLockService } from '#/persistence/interface/sessionLock';
import { SessionErrors } from '#/session/errors';
import { normalizeSessionDirs } from '#/session/workspaceContext/workspaceRoots';
import {
  decodeGroupCursor,
  encodeGroupCursor,
  InvalidGroupCursorError,
  IQueryStore,
  QueryStoreVersionMismatchError,
  type Checkpoint,
  type GroupCursor,
  type GroupPageRow,
  type Page,
  type QueryFilter,
} from '#/persistence/interface/queryStore';
import { IFileSystemStorageService } from '#/persistence/interface/storage';

import {
  CHILD_SESSION_KIND,
  CHILD_SESSION_KIND_KEY,
  ISessionIndex,
  ISessionIndexMirror,
  PARENT_SESSION_ID_KEY,
  type SessionCountQuery,
  type SessionDirectoryPage,
  type SessionDirectoryQuery,
  type SessionIndexStatus,
  type SessionIndexState,
  type SessionListQuery,
  type SessionSummary,
} from './sessionIndex';
import {
  compareGroupCursor,
  directoryGroupKey,
  directoryOf,
  directoryQueryFilter,
  foldDirectoryGroups,
  matchesDirectorySummary,
} from './sessionDirectoryGroups';
import { dirtyMarkSessionIds, markSessionDirty, listDirtyMarks } from './sessionIndexDirtyJournal';
import {
  PROJECT_CHAT_FILTER,
  SESSION_COLLECTION,
  SESSION_INDEX_MANIFEST,
  SESSION_INDEX_PROJECTION_LOCK_ID,
  SESSION_INDEX_SCHEMA_VERSION,
} from './sessionIndexModel';
import {
  SessionIndexProjector,
  type AuthoritativeScan,
} from './sessionIndexProjector';
import {
  listProjectIds,
  readSessionSummary,
  SessionScanCache,
  summaryMatchesChildOf,
} from './sessionIndexSource';

const RECONCILE_INTERVAL_MS = 60_000;
const DEGRADED_RETRY_MS = 30_000;
const SCHEMA_MISMATCH_REASON = 'schema mismatch';
const PROJECTION_LOCK_MAX_WAIT_MS = 300_000;
const PROJECTION_LOCK_BACKOFF_MS = [50, 100, 200, 400, 500] as const;
const PREPARING_MANIFEST_WAIT_MS = 50;
const FALLBACK_REPORT_INTERVAL_MS = 60_000;
const UNBOUNDED = Number.MAX_SAFE_INTEGER;
const LEGACY_GROUP_CHUNK_SIZE = 500;

type SharedSessionQuery = Pick<
  SessionListQuery,
  'projectIds' | 'includeArchived' | 'visibility' | 'excludeProjectChats'
>;

function applySharedQueryFilters(
  filter: Record<string, unknown>,
  query: SharedSessionQuery,
): void {
  if (query.projectIds !== undefined) {
    filter['projectId'] =
      query.projectIds.length === 1
        ? query.projectIds[0]
        : { $in: [...query.projectIds] };
  }
  if (query.includeArchived !== true) filter['archived'] = false;
  const excluded = query.excludeProjectChats === true ? [{ $nor: [PROJECT_CHAT_FILTER] }] : [];
  if (query.visibility === undefined) {
    if (excluded.length > 0) filter['$and'] = excluded;
    return;
  }
  const visible = { visibility: { $visibleTo: query.visibility } };
  filter['$and'] = PROJECT_CHAT_CLIENTS.includes(query.visibility)
    ? [{ $or: [visible, PROJECT_CHAT_FILTER] }, ...excluded]
    : [visible, { $nor: [PROJECT_CHAT_FILTER] }];
}

function matchesSharedQuery(
  summary: SessionSummary,
  query: SharedSessionQuery,
  allowedProjects?: ReadonlySet<string>,
): boolean {
  if (allowedProjects !== undefined) {
    if (!allowedProjects.has(summary.projectId)) return false;
  } else if (query.projectIds !== undefined && !query.projectIds.includes(summary.projectId)) {
    return false;
  }
  if (query.includeArchived !== true && summary.archived) return false;
  if (query.excludeProjectChats === true && isProjectChat(summary)) return false;
  return isVisibleToClient(listedVisibility(summary), query.visibility);
}

type ReadOperation = SessionIndexReadFallbackEvent['operation'];
type FallbackReason = SessionIndexReadFallbackEvent['fallback_reason'];

interface CursorPosition {
  readonly u: number;
  readonly id: string;
  readonly before: boolean;
}

function canonicalOrder(a: SessionSummary, b: SessionSummary): number {
  if (a.updatedAt !== b.updatedAt) return b.updatedAt - a.updatedAt;
  return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
}

function matchesCursor(summary: SessionSummary, position: CursorPosition): boolean {
  if (position.before) {
    return (
      summary.updatedAt < position.u ||
      (summary.updatedAt === position.u && summary.id < position.id)
    );
  }
  return (
    summary.updatedAt > position.u ||
    (summary.updatedAt === position.u && summary.id > position.id)
  );
}

function singleSummaryPage(
  summary: SessionSummary | undefined,
  query: SessionListQuery,
): Page<SessionSummary> {
  const items =
    summary !== undefined &&
    (!summary.archived || query.includeArchived === true) &&
    (query.excludeProjectChats !== true || !isProjectChat(summary)) &&
    isVisibleToClient(listedVisibility(summary), query.visibility)
      ? [summary]
      : [];
  return { items: query.limit !== undefined ? items.slice(0, query.limit) : items };
}

function isSessionSummaryShape(value: unknown): value is SessionSummary {
  if (value === null || typeof value !== 'object') return false;
  const summary = value as Record<string, unknown>;
  return (
    typeof summary['id'] === 'string' &&
    typeof summary['projectId'] === 'string' &&
    typeof summary['createdAt'] === 'number' &&
    typeof summary['updatedAt'] === 'number' &&
    typeof summary['archived'] === 'boolean'
  );
}

class SessionTopK {
  private readonly heap: SessionSummary[] = [];

  constructor(private readonly capacity: number) {}

  offer(summary: SessionSummary): void {
    if (this.capacity <= 0) return;
    if (this.heap.length < this.capacity) {
      this.heap.push(summary);
      this.bubbleUp(this.heap.length - 1);
      return;
    }
    if (canonicalOrder(summary, this.heap[0]!) >= 0) return;
    this.heap[0] = summary;
    this.bubbleDown(0);
  }

  sorted(): SessionSummary[] {
    return this.heap.toSorted(canonicalOrder);
  }

  private worse(a: SessionSummary, b: SessionSummary): boolean {
    return canonicalOrder(a, b) > 0;
  }

  private bubbleUp(start: number): void {
    let index = start;
    while (index > 0) {
      const parent = (index - 1) >> 1;
      if (!this.worse(this.heap[index]!, this.heap[parent]!)) break;
      [this.heap[index], this.heap[parent]] = [this.heap[parent]!, this.heap[index]!];
      index = parent;
    }
  }

  private bubbleDown(start: number): void {
    let index = start;
    const length = this.heap.length;
    for (;;) {
      const left = index * 2 + 1;
      if (left >= length) return;
      const right = left + 1;
      let worst = left;
      if (right < length && this.worse(this.heap[right]!, this.heap[left]!)) worst = right;
      if (!this.worse(this.heap[worst]!, this.heap[index]!)) return;
      [this.heap[index], this.heap[worst]] = [this.heap[worst]!, this.heap[index]!];
      index = worst;
    }
  }
}

export class FileSessionIndex implements ISessionIndex {
  declare readonly _serviceBrand: undefined;

  private state: SessionIndexState = 'uninitialized';
  private generation: number | undefined;
  private statusReason: string | undefined;
  private degradedCount = 0;
  private nextPrepareRetryAt = 0;
  private lastDegradedKey: string | undefined;
  private lastFallbackReason: FallbackReason | undefined;
  private lastFallbackReportedAt = 0;
  private prepareWork: 'fresh' | 'reconciled' | 'projected' = 'fresh';
  private prepareFlight: Promise<SessionIndexStatus> | undefined;
  private readinessFlight: Promise<SessionIndexStatus> | undefined;
  private projectFlight: Promise<void> | undefined;
  private reconcileFlight: Promise<void> | undefined;
  private unreconciledIds: ReadonlySet<string> = new Set();
  private readonly shutdown = new AbortController();
  private readonly activeOperations = new Set<Promise<unknown>>();
  private disposeFlight: Promise<void> | undefined;
  private readonly disposables = new DisposableStore();
  private readonly reconcileTimer = this.disposables.add(new IntervalTimer({ unref: true }));
  private readonly projector: SessionIndexProjector;
  private readonly scanCache: SessionScanCache;
  private primarySnapshot?: Readonly<Record<string, string>>;
  private primaryRefreshTail: Promise<void> = Promise.resolve();
  private readonly projectPersistenceSubscription = this.disposables.add(
    new MutableDisposable<IDisposable>(),
  );

  constructor(
    @IBootstrapService private readonly bootstrap: IBootstrapService,
    @IFileSystemStorageService private readonly storage: IFileSystemStorageService,
    @IAtomicDocumentStore private readonly docs: IAtomicDocumentStore,
    @IQueryStore private readonly queryStore: IQueryStore,
    @IConfigService private readonly config: IConfigService,
    @ISessionIndexMirror private readonly mirror: ISessionIndexMirror,
    @ISessionLockService private readonly sessionLocks: ISessionLockService,
    @ITelemetryService private readonly telemetry: ITelemetryService,
    @ILogService private readonly log: ILogService,
    @ref(IProjectService) private readonly projects: LiveRef<IProjectService>,
    @ref(IProjectPersistence) private readonly projectStore: LiveRef<IProjectPersistence>,
  ) {
    this.scanCache = new SessionScanCache(storage, docs, bootstrap.scope('sessions'));
    this.projector = new SessionIndexProjector({
      storage,
      docs,
      queryStore,
      log,
      telemetry,
      sessionsScope: bootstrap.scope('sessions'),
      scanCache: this.scanCache,
      shutdownSignal: this.shutdown.signal,
      primaryByProject: () => this.primaryByProject(),
    });
    const subscribe = (): void => {
      this.projectPersistenceSubscription.value = this.projectStore.current?.onDidChange(() => {
        this.primaryRefreshTail = this.primaryRefreshTail.then(
          () => this.refreshPrimaries(),
          () => this.refreshPrimaries(),
        );
        void this.primaryRefreshTail.catch((error) => {
          this.log.warn('session index primary refresh failed', { error: String(error) });
        });
      });
    };
    this.disposables.add(this.projectStore.onDidChange(subscribe));
    subscribe();
  }

  dispose(): Promise<void> {
    if (this.disposeFlight === undefined) {
      this.shutdown.abort(new Error('session index is closed'));
      this.disposables.dispose();
      this.disposeFlight = Promise.allSettled([
        ...this.activeOperations,
        this.prepareFlight,
        this.projectFlight,
        this.reconcileFlight,
        this.primaryRefreshTail,
      ]).then(() => undefined);
    }
    return this.disposeFlight;
  }

  private async runWhileOpen<T>(operation: () => Promise<T>): Promise<T> {
    this.shutdown.signal.throwIfAborted();
    const pending = operation();
    this.activeOperations.add(pending);
    try {
      return await pending;
    } finally {
      this.activeOperations.delete(pending);
    }
  }

  private ensureReconcileTimer(): void {
    if (!this.shutdown.signal.aborted && !this.reconcileTimer.isSet()) {
      this.reconcileTimer.cancelAndSet(
        () => void this.runWhileOpen(() => this.tick()),
        RECONCILE_INTERVAL_MS,
      );
    }
  }

  async prepare(options?: { deadlineMs?: number }): Promise<SessionIndexStatus> {
    if (this.shutdown.signal.aborted || !this.readModelEnabled()) return this.status();
    if (this.statusReason === SCHEMA_MISMATCH_REASON) return this.status();
    if (this.prepareFlight === undefined) {
      const startedAt = Date.now();
      let signalReady!: () => void;
      const readiness = new Promise<SessionIndexStatus>((resolve) => {
        signalReady = () => resolve(this.status());
      });
      this.readinessFlight = readiness;
      this.prepareFlight = this.doPrepare(signalReady)
        .then((status) => {
          signalReady();
          this.telemetry.track2('session_index_prepare_finished', {
            outcome: status.state === 'ready' ? `ready_${this.prepareWork}` : 'degraded',
            duration_ms: Date.now() - startedAt,
            ...(options?.deadlineMs !== undefined ? { deadline_ms: options.deadlineMs } : {}),
          });
          return status;
        })
        .finally(() => {
          this.prepareFlight = undefined;
          this.readinessFlight = undefined;
        });
    }
    if (options?.deadlineMs === undefined) return this.prepareFlight;
    const startedAt = Date.now();
    const settled = await this.withDeadline(this.readinessFlight!, options.deadlineMs);
    if (settled !== undefined) return settled;
    const status = this.status();
    this.telemetry.track2('session_index_prepare_finished', {
      outcome: 'timeout',
      duration_ms: Date.now() - startedAt,
      deadline_ms: options.deadlineMs,
    });
    return status;
  }

  status(): SessionIndexStatus {
    return {
      state: this.readModelEnabled() ? this.state : 'uninitialized',
      generation: this.generation,
      reason: this.statusReason,
      degradedCount: this.degradedCount,
    };
  }

  private async withDeadline<T>(promise: Promise<T>, deadlineMs: number | undefined): Promise<T | undefined> {
    if (deadlineMs === undefined) return promise;
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        promise,
        new Promise<undefined>((resolve) => {
          timer = setTimeout(() => resolve(undefined), deadlineMs);
        }),
      ]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  private async doPrepare(signalReady: () => void): Promise<SessionIndexStatus> {
    if (this.state === 'ready') return this.status();
    this.state = 'preparing';
    this.prepareWork = 'fresh';
    try {
      this.primarySnapshot ??= await this.primaryByProject();
      const manifest = await this.queryStore.getCheckpoint(SESSION_INDEX_MANIFEST);
      if (manifest !== undefined && (manifest.schemaVersion ?? 0) > SESSION_INDEX_SCHEMA_VERSION) {
        this.markSchemaMismatch('session index schema is newer than this version');
        return this.status();
      }
      if (manifest === undefined || manifest.schemaVersion !== SESSION_INDEX_SCHEMA_VERSION) {
        this.prepareWork = 'projected';
        await this.ensureProjection(false);
        signalReady();
      } else {
        this.unreconciledIds = await this.dirtySessionIds();
        this.generation = manifest.seq;
        this.markReady();
        signalReady();
        if (!(await this.manifestPrimariesFresh(manifest))) {
          this.prepareWork = 'reconciled';
          await this.ensureProjection(false);
          this.unreconciledIds = new Set();
        } else if (!(await this.manifestFresh(manifest))) {
          this.prepareWork = 'reconciled';
          try {
            await this.reconcile(manifest.seq, 'startup');
          } catch (error) {
            if (error instanceof QueryStoreVersionMismatchError) throw error;
            const published = await this.queryStore
              .getCheckpoint(SESSION_INDEX_MANIFEST)
              .catch(() => undefined);
            if (published === undefined) throw error;
            this.log.warn('session index startup reconciliation failed; serving the published generation', {
              error: String(error),
            });
          }
        }
      }
      const published = await this.queryStore.getCheckpoint(SESSION_INDEX_MANIFEST);
      if (published !== undefined && published.schemaVersion === SESSION_INDEX_SCHEMA_VERSION) {
        this.generation = published.seq;
        this.markReady();
      }
    } catch (error) {
      if (error instanceof QueryStoreVersionMismatchError) {
        this.markSchemaMismatch('session index schema is newer than this version', error);
      } else {
        this.markDegraded('prepare failed', error);
      }
    }
    return this.status();
  }

  private async manifestPrimariesFresh(manifest: Checkpoint): Promise<boolean> {
    return samePrimaryByProject(manifest.projectPrimaries, await this.primaryByProject());
  }

  private async dirtySessionIds(): Promise<ReadonlySet<string>> {
    try {
      return dirtyMarkSessionIds(await listDirtyMarks(this.storage, this.sessionsScope));
    } catch (error) {
      this.log.warn('session index dirty marks could not be listed at startup', { error: String(error) });
      return new Set();
    }
  }

  private manifestFresh(manifest: Checkpoint): Promise<boolean> {
    return this.projectSignalsFresh(manifest.projectSignals, manifest.projectPrimaries);
  }

  private async projectSignalsFresh(
    signals: Record<string, number> | undefined,
    projectPrimaries: Readonly<Record<string, string>> | undefined,
  ): Promise<boolean> {
    if (signals === undefined) return false;
    try {
      const [marks, projectIds, primaries] = await Promise.all([
        listDirtyMarks(this.storage, this.sessionsScope),
        listProjectIds(this.storage, this.sessionsScope),
        this.primaryByProject(),
      ]);
      if (!samePrimaryByProject(projectPrimaries, primaries)) return false;
      if (marks.length > 0) return false;
      if (projectIds.length !== Object.keys(signals).length) return false;
      const currentSignals = await Promise.all(
        projectIds.map(
          async (projectId) =>
            [projectId, await this.storage.mtime(this.sessionsScope, projectId)] as const,
        ),
      );
      return currentSignals.every(
        ([projectId, mtime]) => signals[projectId] !== undefined && mtime === signals[projectId],
      );
    } catch (error) {
      this.log.warn('session index freshness check failed; treating the index as stale', {
        error: String(error),
      });
      return false;
    }
  }

  private ensureProjection(force = false): Promise<void> {
    if (this.shutdown.signal.aborted) return Promise.resolve();
    this.projectFlight ??= this.runProjection(force).finally(() => {
      this.projectFlight = undefined;
    });
    return this.projectFlight;
  }

  private async withProjectionLock<T>(operation: () => Promise<T>): Promise<T> {
    const deadline = Date.now() + PROJECTION_LOCK_MAX_WAIT_MS;
    const signal = this.shutdown.signal;
    let attempt = 0;
    while (Date.now() <= deadline) {
      signal.throwIfAborted();
      try {
        this.sessionLocks.hold(SESSION_INDEX_PROJECTION_LOCK_ID, { required: true });
        try {
          return await operation();
        } finally {
          this.sessionLocks.release(SESSION_INDEX_PROJECTION_LOCK_ID);
        }
      } catch (error) {
        if (!isError2(error) || error.code !== SessionErrors.codes.SESSION_OCCUPIED) throw error;
        const delayMs = PROJECTION_LOCK_BACKOFF_MS[
          Math.min(attempt++, PROJECTION_LOCK_BACKOFF_MS.length - 1)
        ]!;
        await delay(delayMs, undefined, { signal }).catch((error: unknown) => {
          signal.throwIfAborted();
          throw error;
        });
      }
    }
    throw new Error('timed out waiting for the session index projection lock');
  }

  private async runProjection(force = false): Promise<void> {
    const startedAt = Date.now();
    try {
      const result = await this.withProjectionLock(async () => {
        const manifest = await this.queryStore.getCheckpoint(SESSION_INDEX_MANIFEST);
        if (manifest !== undefined && (manifest.schemaVersion ?? 0) > SESSION_INDEX_SCHEMA_VERSION) {
          throw new QueryStoreVersionMismatchError(manifest.schemaVersion!);
        }
        if (
          !force &&
          manifest !== undefined &&
          manifest.schemaVersion === SESSION_INDEX_SCHEMA_VERSION &&
          (await this.manifestFresh(manifest))
        ) {
          return undefined;
        }
        this.shutdown.signal.throwIfAborted();
        const next = (manifest?.seq ?? 0) + 1;
        return this.projector.project(next);
      });
      if (result === undefined) {
        const published = await this.queryStore.getCheckpoint(SESSION_INDEX_MANIFEST);
        if (published !== undefined) {
          this.generation = published.seq;
          this.markReady();
        } else {
          this.markDegraded('published generation lost');
        }
        return;
      }
      this.generation = result.generation;
      this.markReady();
      this.telemetry.track2('session_index_projected', {
        duration_ms: Date.now() - startedAt,
        session_count: result.sessions,
        generation: result.generation,
      });
    } catch (error) {
      if (this.shutdown.signal.aborted && error === this.shutdown.signal.reason) return;
      if (error instanceof QueryStoreVersionMismatchError) {
        this.markSchemaMismatch('session index schema is newer than this version', error);
        return;
      }
      const published = await this.queryStore
        .getCheckpoint(SESSION_INDEX_MANIFEST)
        .catch(() => undefined);
      if (published !== undefined && published.schemaVersion === SESSION_INDEX_SCHEMA_VERSION) {
        this.generation = published.seq;
        this.markReady();
        this.log.warn('session index re-projection failed; staying on the previous generation', {
          generation: published.seq,
          error: String(error),
        });
      } else {
        this.markDegraded('projection failed', error);
      }
    }
  }

  reconcileNow(): Promise<void> {
    return this.runWhileOpen(async () => {
      if (!this.readModelEnabled()) return;
      const manifest = await this.queryStore.getCheckpoint(SESSION_INDEX_MANIFEST);
      if (manifest === undefined) return;
      this.generation = manifest.seq;
      await this.reconcile(manifest.seq, 'manual');
    });
  }

  private async reconcile(
    generation: number,
    trigger: SessionIndexReconciledEvent['trigger'],
  ): Promise<void> {
    const run = async (): Promise<void> => {
      if (!this.shutdown.signal.aborted) await this.projector.reconcile(generation, trigger);
    };
    const flight = this.reconcileFlight?.then(run, run) ?? run();
    this.reconcileFlight = flight;
    try {
      await flight;
      this.unreconciledIds = new Set();
    } finally {
      if (this.reconcileFlight === flight) this.reconcileFlight = undefined;
    }
  }

  async reprojectNow(): Promise<void> {
    if (this.shutdown.signal.aborted || !this.readModelEnabled()) return;
    await this.ensureProjection(true);
  }

  stopReconcileLoop(): void {
    this.reconcileTimer.cancel();
  }

  private async tick(): Promise<void> {
    if (!this.readModelEnabled()) return;
    if (this.statusReason === SCHEMA_MISMATCH_REASON) return;
    if (this.state === 'degraded') {
      void this.prepare();
      return;
    }
    if (this.state !== 'ready') return;
    try {
      const manifest = await this.queryStore.getCheckpoint(SESSION_INDEX_MANIFEST);
      if (manifest === undefined) {
        this.markDegraded('published generation lost');
        void this.prepare();
        return;
      }
      if (manifest.schemaVersion !== SESSION_INDEX_SCHEMA_VERSION) {
        if ((manifest.schemaVersion ?? 0) > SESSION_INDEX_SCHEMA_VERSION) {
          this.markSchemaMismatch('session index schema is newer than this version');
        } else {
          this.markDegraded('session index schema mismatch');
          void this.prepare();
        }
        return;
      }
      this.generation = manifest.seq;
      if (await this.manifestFresh(manifest)) return;
      if (!(await this.manifestPrimariesFresh(manifest))) {
        await this.ensureProjection();
      } else {
        await this.reconcile(manifest.seq, 'interval');
      }
    } catch (error) {
      this.log.warn('session index reconciliation failed', { error: String(error) });
      if (error instanceof QueryStoreVersionMismatchError) {
        this.markSchemaMismatch('session index schema is newer than this version', error);
      }
    }
  }

  private markReady(): void {
    if (this.state === 'degraded') {
      this.log.info('session index read model recovered', { degradedCount: this.degradedCount });
    }
    this.state = 'ready';
    this.statusReason = undefined;
    this.lastDegradedKey = undefined;
    this.lastFallbackReason = undefined;
    this.ensureReconcileTimer();
    this.mirror.generationPublished();
  }

  private markSchemaMismatch(reason: string, error?: unknown): void {
    this.markDegraded(SCHEMA_MISMATCH_REASON, error ?? reason);
    this.statusReason = SCHEMA_MISMATCH_REASON;
    this.nextPrepareRetryAt = Number.POSITIVE_INFINITY;
    this.reconcileTimer.cancel();
  }

  private markDegraded(reason: string, error?: unknown): void {
    this.state = 'degraded';
    this.statusReason = reason;
    this.degradedCount += 1;
    this.nextPrepareRetryAt = Date.now() + DEGRADED_RETRY_MS;
    this.ensureReconcileTimer();
    const detail =
      error instanceof Error ? error.message : typeof error === 'string' ? error : undefined;
    const episodeKey = `${reason}:${detail ?? ''}`;
    if (episodeKey === this.lastDegradedKey) return;
    this.lastDegradedKey = episodeKey;
    this.log.warn('session index read model degraded; serving authoritative reads', {
      reason,
      ...(detail !== undefined ? { error: detail } : {}),
      degradedCount: this.degradedCount,
    });
    const properties: SessionIndexDegradedEvent = {
      reason,
      degraded_count: this.degradedCount,
    };
    if (error !== undefined) {
      properties.error_type = isError2(error)
        ? error.code
        : (sqliteErrorType(error) ?? (error instanceof Error ? error.name : 'Unknown'));
    }
    this.telemetry.track2('session_index_degraded', properties);
  }

  get(id: string): Promise<SessionSummary | undefined> {
    return this.runWhileOpen(() =>
      this.withReadModel(
        'get',
        () => this.getFromReadModel(id),
        () => this.getLegacy(id),
      ),
    );
  }

  listRecent(query: SessionListQuery): Promise<Page<SessionSummary>> {
    return this.runWhileOpen(() =>
      this.withReadModel(
        'list',
        () => this.listRecentFromReadModel(query),
        () => this.listLegacy(query),
      ),
    );
  }

  listByDirectory(query: SessionDirectoryQuery): Promise<SessionDirectoryPage> {
    return this.runWhileOpen(() =>
      this.withReadModel(
        'list_directory',
        () => this.listByDirectoryFromReadModel(query),
        () => this.listByDirectoryLegacy(query),
      ),
    );
  }

  count(query: SessionCountQuery): Promise<number> {
    return this.runWhileOpen(() =>
      this.withReadModel(
        'count',
        () => this.countFromReadModel(query),
        () => this.countLegacy(query),
      ),
    );
  }

  remove(id: string): Promise<void> {
    return this.runWhileOpen(async () => {
      const indexWriteInProgress = this.projectFlight !== undefined || this.reconcileFlight !== undefined;
      this.projector.invalidateScan(id);
      await this.mirror.evict(id);
      await Promise.allSettled([this.prepareFlight, this.projectFlight, this.reconcileFlight]);
      await this.withReadModel(
        'remove',
        (generation) =>
          indexWriteInProgress
            ? this.reconcile(generation, 'remove')
            : this.queryStore.delete(SESSION_COLLECTION, id),
        () => Promise.resolve(),
      );
      try {
        await markSessionDirty(this.storage, this.sessionsScope, id);
      } catch (error) {
        this.log.warn('session index dirty mark failed', { error: String(error) });
      }
    });
  }

  private async withReadModel<T>(
    operation: ReadOperation | 'remove',
    op: (generation: number) => Promise<T>,
    legacy: () => Promise<T>,
  ): Promise<T> {
    if (!this.readModelEnabled()) return legacy();
    const fallback = (reason: FallbackReason): Promise<T> =>
      operation === 'remove' ? legacy() : this.readLegacyWithTelemetry(operation, reason, legacy);
    if (this.state === 'uninitialized') {
      void this.prepare();
      return fallback('uninitialized');
    }
    if (this.state === 'degraded') {
      if (this.statusReason === SCHEMA_MISMATCH_REASON) return fallback('schema_mismatch');
      if (Date.now() >= this.nextPrepareRetryAt) {
        void this.prepare();
      } else if (this.generation === undefined) {
        return fallback('degraded');
      }
    }
    if (this.state === 'preparing' && this.projectFlight !== undefined && this.generation === undefined) {
      return fallback('preparing');
    }
    const pendingManifest = this.queryStore.getCheckpoint(SESSION_INDEX_MANIFEST);
    let manifest: Checkpoint | undefined;
    try {
      manifest =
        this.state === 'preparing'
          ? await this.withDeadline(pendingManifest, PREPARING_MANIFEST_WAIT_MS)
          : await pendingManifest;
    } catch (error) {
      if (error instanceof QueryStoreVersionMismatchError) {
        this.markSchemaMismatch('session index schema is newer than this version', error);
        return fallback('schema_mismatch');
      }
      this.markDegraded('read model read failed', error);
      return fallback('read_error');
    }
    if (manifest === undefined) {
      if (this.state === 'ready') {
        this.markDegraded('published generation lost');
        void this.prepare();
        return fallback('checkpoint_missing');
      }
      return fallback(this.state === 'preparing' ? 'checkpoint_timeout' : 'checkpoint_missing');
    }
    if (manifest.schemaVersion !== SESSION_INDEX_SCHEMA_VERSION) {
      if ((manifest.schemaVersion ?? 0) > SESSION_INDEX_SCHEMA_VERSION) {
        this.markSchemaMismatch('session index schema is newer than this version');
      } else if (this.state === 'ready') {
        this.markDegraded('session index schema mismatch');
        void this.prepare();
      }
      return fallback('schema_mismatch');
    }
    this.generation = manifest.seq;
    try {
      return await op(manifest.seq);
    } catch (error) {
      if (error instanceof InvalidGroupCursorError) throw error;
      if (error instanceof QueryStoreVersionMismatchError) {
        this.markSchemaMismatch('session index schema is newer than this version', error);
        return fallback('schema_mismatch');
      }
      this.markDegraded('read model read failed', error);
      return fallback('read_error');
    }
  }

  private async readLegacyWithTelemetry<T>(
    operation: ReadOperation,
    fallbackReason: FallbackReason,
    legacy: () => Promise<T>,
  ): Promise<T> {
    const startedAt = Date.now();
    try {
      return await legacy();
    } finally {
      const now = Date.now();
      if (
        fallbackReason !== this.lastFallbackReason ||
        now - this.lastFallbackReportedAt >= FALLBACK_REPORT_INTERVAL_MS
      ) {
        this.lastFallbackReason = fallbackReason;
        this.lastFallbackReportedAt = now;
        const durationMs = now - startedAt;
        this.log.info('session index read served from authoritative files', {
          operation,
          fallbackReason,
          durationMs,
        });
        this.telemetry.track2('session_index_read_fallback', {
          operation,
          fallback_reason: fallbackReason,
          duration_ms: durationMs,
        });
      }
    }
  }

  private async getFromReadModel(id: string): Promise<SessionSummary | undefined> {
    const queued = this.mirror.pending().find((summary) => summary.id === id);
    if (queued !== undefined) return queued;
    if (this.unreconciledIds.has(id)) return this.getLegacy(id);
    const cached: unknown = await this.queryStore.get(SESSION_COLLECTION, id);
    if (isSessionSummaryShape(cached)) return this.withProjectId(normalizeSessionDirs(cached));
    const summary = await this.getLegacy(id);
    if (summary !== undefined) this.mirror.record(summary);
    return summary;
  }

  /** A release without Tower Projects may have written the row; the session file still names the project. */
  private async withProjectId(row: SessionSummary): Promise<SessionSummary> {
    if (!lostProjectId(row)) return row;
    const summary = await this.getLegacy(row.id);
    if (summary?.kimiProjectId === undefined) return row;
    this.mirror.record(summary);
    return summary;
  }

  private async listRecentFromReadModel(query: SessionListQuery): Promise<Page<SessionSummary>> {
    if (query.sessionId !== undefined) {
      return singleSummaryPage(await this.getFromReadModel(query.sessionId), query);
    }

    const position = await this.resolveCursor(query);
    if (position === null) return { items: [] };
    const queued = this.mirror.pending();
    const queuedIds = new Set(queued.map((summary) => summary.id));
    const limit = query.limit ?? UNBOUNDED;
    const filter = this.listFilter(query, position);
    const target = limit === UNBOUNDED ? UNBOUNDED : limit + 1;
    const fetchPage = async (fetchLimit: number): Promise<SessionSummary[]> => {
      const page = await this.queryStore.pageByColumn<SessionSummary>(SESSION_COLLECTION, {
        column: 'updatedAt',
        dir: 'desc',
        filter,
        limit: fetchLimit,
      });
      return Promise.all(page.items.map((item) => this.withProjectId(normalizeSessionDirs(item))));
    };
    const raw = await fetchPage(target);
    const visible = raw.filter((summary) => !queuedIds.has(summary.id));
    const stored =
      visible.length === raw.length || raw.length < target || target === UNBOUNDED
        ? visible
        : (await fetchPage(target + queuedIds.size)).filter((summary) => !queuedIds.has(summary.id)).slice(0, target);
    const hasMore = stored.length > limit;
    const items = hasMore ? stored.slice(0, limit) : stored;
    return this.mergePending(
      { items, nextCursor: hasMore ? items.at(-1)!.id : undefined },
      query,
      queued,
      position,
    );
  }

  private async countFromReadModel(query: SessionCountQuery): Promise<number> {
    const queued = this.mirror.pending();
    const filter: Record<string, unknown> = {};
    applySharedQueryFilters(filter, query);
    if (queued.length > 0) filter['id'] = { $nin: queued.map((summary) => summary.id) };
    const stored = await this.queryStore.count(SESSION_COLLECTION, filter);
    const counted = queued.filter((summary) => matchesSharedQuery(summary, query));
    return stored + counted.length;
  }

  private async listByDirectoryFromReadModel(
    query: SessionDirectoryQuery,
  ): Promise<SessionDirectoryPage> {
    const limit = Math.max(1, query.limit);
    const pending = this.mirror.pending();
    if (pending.length === 0) {
      const page = await this.queryStore.pageByGroup<SessionSummary>(SESSION_COLLECTION, {
        groupBy: 'cwd',
        groupFallback: 'projectId',
        filter: directoryQueryFilter(query),
        limit,
        ...(query.cursor === undefined ? {} : { cursor: query.cursor }),
      });
      return foldDirectoryGroups(
        page.items.map((row) => ({ ...row, value: normalizeSessionDirs(row.value) })),
        page.total,
        page.nextCursor,
      );
    }

    const cursor = query.cursor === undefined ? undefined : decodeGroupCursor(query.cursor);
    const page = await this.queryStore.pageByGroup<SessionSummary>(SESSION_COLLECTION, {
      groupBy: 'cwd',
      groupFallback: 'projectId',
      filter: directoryQueryFilter(query, pending.map((summary) => summary.id)),
      limit,
      ...(query.cursor === undefined ? {} : { cursor: query.cursor }),
    });
    const rows: GroupPageRow<SessionSummary>[] = page.items.map((row) => ({
      ...row,
      value: normalizeSessionDirs(row.value),
    }));
    const storedByGroup = new Map(
      rows.map((row) => [row.groupKey, { latestAt: row.groupLatestAt, total: row.groupTotal }]),
    );
    const matchingPending = pending.filter((summary) => matchesDirectorySummary(summary, query));
    const pendingCountByGroup = new Map<string, number>();
    for (const summary of matchingPending) {
      const key = directoryGroupKey(directoryOf(summary));
      pendingCountByGroup.set(key, (pendingCountByGroup.get(key) ?? 0) + 1);
    }
    for (const summary of matchingPending) {
      const normalized = normalizeSessionDirs(summary);
      const groupKey = directoryGroupKey(directoryOf(normalized));
      const stored = storedByGroup.get(groupKey);
      const groupLatestAt = Math.max(normalized.updatedAt, stored?.latestAt ?? 0);
      const rowCursor: GroupCursor = {
        groupLatestAt,
        groupKey,
        updatedAt: normalized.updatedAt,
        id: normalized.id,
      };
      if (cursor !== undefined && compareGroupCursor(rowCursor, cursor) <= 0) continue;
      rows.push({
        value: normalized,
        groupKey,
        groupLatestAt,
        groupTotal: (stored?.total ?? 0) + (pendingCountByGroup.get(groupKey) ?? 1),
        cursor: rowCursor,
      });
    }
    rows.sort((a, b) => compareGroupCursor(a.cursor, b.cursor));
    const hasMore = rows.length > limit;
    const kept = hasMore ? rows.slice(0, limit) : rows;
    const total = cursor === undefined ? page.total + matchingPending.length : page.total;
    return foldDirectoryGroups(
      kept,
      total,
      hasMore ? encodeGroupCursor(kept.at(-1)!.cursor) : undefined,
    );
  }

  private async listByDirectoryLegacy(query: SessionDirectoryQuery): Promise<SessionDirectoryPage> {
    const limit = Math.max(1, query.limit);
    const cursor = query.cursor === undefined ? undefined : decodeGroupCursor(query.cursor);
    const scan = await this.projector.sharedScanForRead((value) => this.authoritativeScanFresh(value));
    const pendingById = new Map(this.mirror.pending().map((summary) => [summary.id, summary]));
    const stats = new Map<string, { latestAt: number; total: number }>();
    const matched: SessionSummary[] = [];
    const sources: readonly (readonly [readonly SessionSummary[], boolean])[] = [
      [scan.summaries, true],
      [[...pendingById.values()], false],
    ];
    for (const [list, skipPending] of sources) {
      for (let start = 0; start < list.length; start += LEGACY_GROUP_CHUNK_SIZE) {
        const end = Math.min(start + LEGACY_GROUP_CHUNK_SIZE, list.length);
        for (let index = start; index < end; index += 1) {
          const raw = list[index]!;
          if (skipPending && pendingById.has(raw.id)) continue;
          if (!matchesDirectorySummary(raw, query)) continue;
          const summary = normalizeSessionDirs(raw);
          matched.push(summary);
          const key = directoryGroupKey(directoryOf(summary));
          const stat = stats.get(key);
          if (stat === undefined) {
            stats.set(key, { latestAt: summary.updatedAt, total: 1 });
          } else {
            stat.total += 1;
            if (summary.updatedAt > stat.latestAt) stat.latestAt = summary.updatedAt;
          }
        }
        if (end < list.length) await yieldToEventLoop();
      }
    }
    await yieldToEventLoop();

    const rows: GroupPageRow<SessionSummary>[] = [];
    for (let start = 0; start < matched.length; start += LEGACY_GROUP_CHUNK_SIZE) {
      const end = Math.min(start + LEGACY_GROUP_CHUNK_SIZE, matched.length);
      for (let index = start; index < end; index += 1) {
        const summary = matched[index]!;
        const groupKey = directoryGroupKey(directoryOf(summary));
        const stat = stats.get(groupKey)!;
        const rowCursor: GroupCursor = {
          groupLatestAt: stat.latestAt,
          groupKey,
          updatedAt: summary.updatedAt,
          id: summary.id,
        };
        if (cursor !== undefined && compareGroupCursor(rowCursor, cursor) <= 0) continue;
        rows.push({
          value: summary,
          groupKey,
          groupLatestAt: stat.latestAt,
          groupTotal: stat.total,
          cursor: rowCursor,
        });
      }
      if (end < matched.length) await yieldToEventLoop();
    }
    rows.sort((a, b) => compareGroupCursor(a.cursor, b.cursor));
    await yieldToEventLoop();

    const hasMore = rows.length > limit;
    const kept = hasMore ? rows.slice(0, limit) : rows;
    return foldDirectoryGroups(
      kept,
      matched.length,
      hasMore ? encodeGroupCursor(kept.at(-1)!.cursor) : undefined,
    );
  }

  private mergePending(
    page: Page<SessionSummary>,
    query: SessionListQuery,
    queued: readonly SessionSummary[],
    position: CursorPosition | undefined,
  ): Page<SessionSummary> {
    const pending = queued.filter(
      (summary) =>
        matchesSharedQuery(summary, query) &&
        summaryMatchesChildOf(summary, query.childOf) &&
        (position === undefined || matchesCursor(summary, position)),
    );
    if (pending.length === 0) return page;
    const merged = new Map<string, SessionSummary>();
    for (const summary of pending) merged.set(summary.id, summary);
    for (const summary of page.items) {
      if (!merged.has(summary.id)) merged.set(summary.id, summary);
    }
    const items = [...merged.values()].toSorted(canonicalOrder);
    if (query.limit === undefined) return { items };
    const kept = items.slice(0, query.limit);
    const hasMore = page.nextCursor !== undefined || items.length > query.limit;
    return { items: kept, nextCursor: hasMore ? kept.at(-1)!.id : undefined };
  }

  private async resolveCursor(query: SessionListQuery): Promise<CursorPosition | null | undefined> {
    const id = query.before ?? query.after;
    if (id === undefined) return undefined;
    const queued = this.mirror.pending().find((summary) => summary.id === id);
    const stored: unknown = queued === undefined ? await this.queryStore.get(SESSION_COLLECTION, id) : undefined;
    const cursor = queued ?? (isSessionSummaryShape(stored) ? stored : undefined);
    if (cursor === undefined) return null;
    return { u: cursor.updatedAt, id, before: query.before !== undefined };
  }

  private listFilter(query: SessionListQuery, position?: CursorPosition): QueryFilter {
    const filter: Record<string, unknown> = {};
    applySharedQueryFilters(filter, query);
    if (query.childOf !== undefined) {
      filter[`custom.${PARENT_SESSION_ID_KEY}`] = query.childOf;
      filter[`custom.${CHILD_SESSION_KIND_KEY}`] = CHILD_SESSION_KIND;
    }
    if (position !== undefined) {
      const { u, id } = position;
      filter['$or'] = position.before
        ? [{ updatedAt: { $lt: u } }, { updatedAt: u, id: { $lt: id } }]
        : [{ updatedAt: { $gt: u } }, { updatedAt: u, id: { $gt: id } }];
    }
    return filter;
  }

  private get sessionsScope(): string {
    return this.bootstrap.scope('sessions');
  }

  private matchesLegacyQuery(summary: SessionSummary, query: SessionListQuery): boolean {
    return (
      matchesSharedQuery(summary, query) && summaryMatchesChildOf(summary, query.childOf)
    );
  }

  private resolveLegacyCursor(
    query: SessionListQuery,
    scan: AuthoritativeScan,
    pendingById: ReadonlyMap<string, SessionSummary>,
  ): CursorPosition | null | undefined {
    const id = query.before ?? query.after;
    if (id === undefined) return undefined;
    const cursor = pendingById.get(id) ?? scan.summaries.find((summary) => summary.id === id);
    if (cursor === undefined || !this.matchesLegacyQuery(cursor, query)) return null;
    return { u: cursor.updatedAt, id, before: query.before !== undefined };
  }

  private async listLegacy(query: SessionListQuery): Promise<Page<SessionSummary>> {
    if (query.sessionId !== undefined) {
      return singleSummaryPage(await this.getLegacy(query.sessionId), query);
    }

    const allowedProjects = query.projectIds === undefined ? undefined : new Set(query.projectIds);
    const scan = await this.projector.sharedScanForRead((value) => this.authoritativeScanFresh(value));
    const pendingById = new Map(this.mirror.pending().map((summary) => [summary.id, summary]));
    const position = this.resolveLegacyCursor(query, scan, pendingById);
    if (position === null) return { items: [] };
    const limit = query.limit ?? UNBOUNDED;
    const top = new SessionTopK(limit === UNBOUNDED ? UNBOUNDED : limit + 1);

    for (const summary of scan.summaries) {
      if (pendingById.has(summary.id)) continue;
      if (!matchesSharedQuery(summary, query, allowedProjects)) continue;
      if (!summaryMatchesChildOf(summary, query.childOf)) continue;
      if (position !== undefined && !matchesCursor(summary, position)) continue;
      top.offer(summary);
    }

    const merged = new Map<string, SessionSummary>();
    for (const summary of top.sorted()) merged.set(summary.id, summary);
    for (const summary of pendingById.values()) {
      if (!this.matchesLegacyQuery(summary, query)) continue;
      if (position !== undefined && !matchesCursor(summary, position)) continue;
      merged.set(summary.id, summary);
    }

    const sorted = [...merged.values()].toSorted(canonicalOrder);
    if (query.limit === undefined) return { items: sorted };
    const kept = sorted.slice(0, query.limit);
    return {
      items: kept,
      nextCursor: sorted.length > query.limit ? kept.at(-1)!.id : undefined,
    };
  }

  private authoritativeScanFresh(scan: AuthoritativeScan): Promise<boolean> {
    return this.projectSignalsFresh(scan.projectSignals, scan.primaryByProject);
  }

  private async refreshPrimaries(): Promise<void> {
    if (this.shutdown.signal.aborted) return;
    const next = await this.primaryByProject();
    const previous = this.primarySnapshot;
    this.primarySnapshot = next;
    if (previous !== undefined && samePrimaryByProject(previous, next)) return;
    if (!this.readModelEnabled() || this.state === 'uninitialized' || this.state === 'preparing') return;
    await this.ensureProjection();
  }

  private async primaryByProject(): Promise<Readonly<Record<string, string>>> {
    const projects = this.projects.current;
    if (projects === undefined) return {};
    return Object.fromEntries((await projects.list()).map((project) => [project.id, project.root]));
  }

  private async getLegacy(id: string): Promise<SessionSummary | undefined> {
    const primaryByProject = await this.primaryByProject();
    const hinted = await this.projectHintFor(id);
    if (hinted !== undefined) {
      const summary = await readSessionSummary(
        this.docs,
        this.sessionsScope,
        hinted,
        id,
        primaryByProject[hinted],
      );
      if (summary !== undefined) return summary;
    }
    for (const projectId of await listProjectIds(this.storage, this.sessionsScope)) {
      if (projectId === hinted) continue;
      const summary = await readSessionSummary(
        this.docs,
        this.sessionsScope,
        projectId,
        id,
        primaryByProject[projectId],
      );
      if (summary !== undefined) return summary;
    }
    return undefined;
  }

  private sessionIndexHint:
    | { readonly mtimeMs: number | undefined; readonly byId: ReadonlyMap<string, string> }
    | undefined;

  private async projectHintFor(id: string): Promise<string | undefined> {
    let mtimeMs: number | undefined;
    try {
      mtimeMs = await this.storage.mtime(SESSION_INDEX_SCOPE, SESSION_INDEX_KEY);
    } catch {
      return undefined;
    }
    const cached = this.sessionIndexHint;
    if (cached !== undefined && cached.mtimeMs === mtimeMs) return cached.byId.get(id);
    const byId = new Map<string, string>();
    if (mtimeMs !== undefined) {
      let entries;
      try {
        entries = await readSessionIndexEntries(this.storage);
      } catch {
        return undefined;
      }
      for (const entry of entries) {
        const projectId = this.projectIdFromSessionDir(entry.sessionDir);
        if (projectId !== undefined) byId.set(entry.sessionId, projectId);
      }
    }
    this.sessionIndexHint = { mtimeMs, byId };
    return byId.get(id);
  }

  private projectIdFromSessionDir(sessionDir: string): string | undefined {
    const root = this.storage.pathFor(this.sessionsScope, '');
    if (root === undefined) return undefined;
    const prefix = `${root.replaceAll('\\', '/').replace(/\/+$/, '')}/`;
    const normalized = sessionDir.replaceAll('\\', '/');
    if (!normalized.startsWith(prefix)) return undefined;
    const rest = normalized.slice(prefix.length);
    const slash = rest.indexOf('/');
    if (slash <= 0) return undefined;
    return rest.slice(0, slash);
  }

  private async countLegacy(query: SessionCountQuery): Promise<number> {
    const allowed = query.projectIds === undefined ? undefined : new Set(query.projectIds);
    const scan = await this.projector.sharedScanForRead((value) => this.authoritativeScanFresh(value));
    const pendingById = new Map(this.mirror.pending().map((summary) => [summary.id, summary]));
    let count = 0;

    for (const summary of scan.summaries) {
      if (pendingById.has(summary.id)) continue;
      if (matchesSharedQuery(summary, query, allowed)) count += 1;
    }
    for (const summary of pendingById.values()) {
      if (matchesSharedQuery(summary, query, allowed)) count += 1;
    }
    return count;
  }

  private readModelEnabled(): boolean {
    return databaseBaseEnabled(this.config);
  }
}

function samePrimaryByProject(
  left: Readonly<Record<string, string>> | undefined,
  right: Readonly<Record<string, string>>,
): boolean {
  if (left === undefined) return false;
  const leftIds = Object.keys(left);
  const rightIds = Object.keys(right);
  return leftIds.length === rightIds.length && leftIds.every((id) => left[id] === right[id]);
}

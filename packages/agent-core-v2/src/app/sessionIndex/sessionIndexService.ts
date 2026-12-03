import { realpathSync } from 'node:fs';
import { isAbsolute, join, relative } from 'node:path';

import { Disposable, MutableDisposable, type IDisposable } from '#/_base/di/lifecycle';
import { ref, type LiveRef } from '#/_base/di/instantiation';
import { IProjectService } from '#/app/project/project';
import { IProjectPersistence } from '#/app/project/projectPersistence';
import { LifecycleScope } from '#/app/scopes';
import { ScopeActivation, registerScopedService } from '#/_base/di/scope';
import { ILogService } from '#/_base/log/log';
import { IntervalTimer } from '#/_base/utils/timer';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IConfigService } from '#/app/config/config';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import type { SessionIndexDegradedEvent } from '#/app/telemetry/events';
import {
  SESSION_INDEX_KEY,
  SESSION_INDEX_SCOPE,
  readSessionIndexEntries,
} from '#/app/project/projectAlias';
import { isError2 } from '#/errors';
import { databaseBaseEnabled } from '#/persistence/configSection';
import { IAtomicDocumentStore } from '#/persistence/interface/atomicDocumentStore';
import {
  IQueryStore,
  type Checkpoint,
  type ColumnBounds,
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
  isContainmentSafeSessionId,
  type SessionCountQuery,
  type SessionIndexStatus,
  type SessionIndexState,
  type SessionListQuery,
  type SessionSummary,
} from './sessionIndex';
import { markSessionDirty, listDirtyMarks } from './sessionIndexDirtyJournal';
import {
  PARENT_INDEX_NAME,
  SESSION_INDEX_MANIFEST,
  SESSION_INDEX_SCHEMA_VERSION,
  recencyColumn,
  sessionCollection,
  sessionCountersCollection,
  stripRecencyField,
  type SessionProjectCounts,
} from './sessionIndexModel';
import { normalizeSessionDirs } from '#/session/workspaceContext/workspaceRoots';
import { SessionIndexProjector, type ReconcileResult } from './sessionIndexProjector';
import {
  listSessionIds,
  listProjectIds,
  readSessionSummary,
  summaryMatchesChildOf,
} from './sessionIndexSource';

const RECONCILE_INTERVAL_MS = 60_000;
const DEGRADED_RETRY_MS = 5_000;
const SCHEMA_MISMATCH_REASON = 'schema mismatch';
const TIE_REPAIR_LIMIT = 1_000;
const UNBOUNDED = Number.MAX_SAFE_INTEGER;

function canonicalOrder(a: SessionSummary, b: SessionSummary): number {
  if (a.updatedAt !== b.updatedAt) return b.updatedAt - a.updatedAt;
  return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
}

function isSessionSummaryShape(value: unknown): value is SessionSummary {
  if (value === null || typeof value !== 'object') return false;
  const summary = value as Record<string, unknown>;
  return (
    typeof summary['id'] === 'string' &&
    typeof summary['workspaceId'] === 'string' &&
    typeof summary['createdAt'] === 'number' &&
    typeof summary['updatedAt'] === 'number' &&
    typeof summary['archived'] === 'boolean' &&
    (summary['cwd'] === undefined ||
      (typeof summary['cwd'] === 'string' && summary['cwd'].length > 0))
  );
}

export class FileSessionIndex extends Disposable implements ISessionIndex {
  declare readonly _serviceBrand: undefined;

  private state: SessionIndexState = 'uninitialized';
  private generation: number | undefined;
  private statusReason: string | undefined;
  private degradedCount = 0;
  private nextPrepareRetryAt = 0;
  private lastDegradedKey: string | undefined;
  private prepareFlight: Promise<SessionIndexStatus> | undefined;
  private projectFlight: Promise<void> | undefined;
  private reconcileFlight: Promise<ReconcileResult> | undefined;
  private readonly reconcileTimer = this._register(new IntervalTimer({ unref: true }));
  private readonly projector: SessionIndexProjector;
  private primarySnapshot?: Readonly<Record<string, string>>;
  private primaryRefreshTail: Promise<void> = Promise.resolve();
  private readonly workspacePersistenceSubscription = this._register(
    new MutableDisposable<IDisposable>(),
  );

  constructor(
    @IBootstrapService private readonly bootstrap: IBootstrapService,
    @IFileSystemStorageService private readonly storage: IFileSystemStorageService,
    @IAtomicDocumentStore private readonly docs: IAtomicDocumentStore,
    @IQueryStore private readonly queryStore: IQueryStore,
    @IConfigService private readonly config: IConfigService,
    @ISessionIndexMirror private readonly mirror: ISessionIndexMirror,
    @ITelemetryService private readonly telemetry: ITelemetryService,
    @ILogService private readonly log: ILogService,
    @ref(IProjectService) private readonly workspaces: LiveRef<IProjectService>,
    @ref(IProjectPersistence) private readonly workspaceStore: LiveRef<IProjectPersistence>,
  ) {
    super();
    this.projector = new SessionIndexProjector({
      storage,
      docs,
      queryStore,
      log,
      sessionsScope: bootstrap.scope('sessions'),
      primaryByWorkspace: () => this.primaryByWorkspace(),
      isSafeBucket: (workspaceId) => this.isSafeBucketId(workspaceId),
      isSafeEntry: (workspaceId, sessionId) => this.isSafeSessionEntry(workspaceId, sessionId),
    });
    const subscribe = (): void => {
      this.workspacePersistenceSubscription.value = this.workspaceStore.current?.onDidChange(() => {
        this.primaryRefreshTail = this.primaryRefreshTail.then(
          () => this.refreshPrimaries(),
          () => this.refreshPrimaries(),
        );
        void this.primaryRefreshTail.catch((error) => {
          this.log.warn('session index primary refresh failed', { error: String(error) });
        });
      });
    };
    this._register(this.workspaceStore.onDidChange(subscribe));
    subscribe();
  }

  private ensureReconcileTimer(): void {
    if (!this.reconcileTimer.isSet()) {
      this.reconcileTimer.cancelAndSet(() => void this.tick(), RECONCILE_INTERVAL_MS);
    }
  }

  async prepare(options?: { deadlineMs?: number }): Promise<SessionIndexStatus> {
    if (!this.readModelEnabled()) return this.status();
    this.prepareFlight ??= this.doPrepare(options?.deadlineMs).finally(() => {
      this.prepareFlight = undefined;
    });
    return this.prepareFlight;
  }

  status(): SessionIndexStatus {
    return {
      state: this.readModelEnabled() ? this.state : 'uninitialized',
      generation: this.generation,
      reason: this.statusReason,
      degradedCount: this.degradedCount,
    };
  }

  private async doPrepare(deadlineMs?: number): Promise<SessionIndexStatus> {
    if (this.state === 'ready') return this.status();
    this.state = 'preparing';
    try {
      this.primarySnapshot ??= await this.primaryByWorkspace();
      const manifest = await this.queryStore.getCheckpoint(SESSION_INDEX_MANIFEST);
      if (
        manifest !== undefined &&
        manifest.schemaVersion !== SESSION_INDEX_SCHEMA_VERSION
      ) {
        this.markSchemaMismatch();
      } else if (manifest === undefined) {
        const projection = this.ensureProjection();
        if (deadlineMs === undefined) {
          await projection;
        } else {
          await Promise.race([
            projection,
            new Promise((resolve) => {
              setTimeout(resolve, deadlineMs);
            }),
          ]);
        }
        const published = await this.queryStore.getCheckpoint(SESSION_INDEX_MANIFEST);
        if (published !== undefined) {
          this.generation = published.seq;
          this.markReady();
        }
      } else {
        this.generation = manifest.seq;
        await this.ensureSchema(manifest.seq);
        if (!(await this.manifestPrimariesFresh(manifest))) {
          const projection = this.ensureProjection();
          if (deadlineMs === undefined) {
            await projection;
          } else {
            await Promise.race([
              projection,
              new Promise((resolve) => {
                setTimeout(resolve, deadlineMs);
              }),
            ]);
          }
        } else if (!(await this.manifestFresh(manifest))) {
          try {
            const reconciliation = this.reconcile(manifest.seq);
            if (deadlineMs === undefined) {
              await reconciliation;
            } else {
              await Promise.race([
                reconciliation,
                new Promise((resolve) => {
                  setTimeout(resolve, deadlineMs);
                }),
              ]);
            }
          } catch (error) {
            const published = await this.queryStore
              .getCheckpoint(SESSION_INDEX_MANIFEST)
              .catch(() => undefined);
            if (published === undefined) throw error;
            this.log.warn('session index startup reconciliation failed; serving the published generation', {
              error: String(error),
            });
          }
        }
        const published = await this.queryStore.getCheckpoint(SESSION_INDEX_MANIFEST);
        if (published !== undefined && published.schemaVersion === SESSION_INDEX_SCHEMA_VERSION) {
          this.generation = published.seq;
          this.markReady();
        }
      }
    } catch (error) {
      this.markDegraded('prepare failed', error);
    }
    return this.status();
  }

  private async manifestPrimariesFresh(manifest: Checkpoint): Promise<boolean> {
    return samePrimaryByProject(manifest.workspacePrimaries, await this.primaryByWorkspace());
  }

  private async manifestFresh(manifest: Checkpoint): Promise<boolean> {
    const signals = manifest.workspaceSignals;
    if (signals === undefined) return false;
    try {
      const [marks, workspaceIds, primaries] = await Promise.all([
        listDirtyMarks(this.storage, this.sessionsScope),
        listProjectIds(this.storage, this.sessionsScope),
        this.primaryByWorkspace(),
      ]);
      if (!samePrimaryByProject(manifest.workspacePrimaries, primaries)) return false;
      if (marks.length > 0) return false;
      if (workspaceIds.length !== Object.keys(signals).length) return false;
      for (const workspaceId of workspaceIds) {
        const recorded = signals[workspaceId];
        if (recorded === undefined) return false;
        const current = await this.storage.mtime(this.sessionsScope, workspaceId);
        if (current !== recorded) return false;
      }
      return true;
    } catch (error) {
      this.log.warn('session index freshness check failed; treating the index as stale', {
        error: String(error),
      });
      return false;
    }
  }

  private ensureProjection(): Promise<void> {
    this.projectFlight ??= this.runProjection().finally(() => {
      this.projectFlight = undefined;
    });
    return this.projectFlight;
  }

  private async runProjection(): Promise<void> {
    const startedAt = Date.now();
    try {
      const manifest = await this.queryStore.getCheckpoint(SESSION_INDEX_MANIFEST);
      const next = (manifest?.seq ?? 0) + 1;
      const result = await this.projector.project(next);
      this.generation = result.generation;
      this.markReady();
      this.telemetry.track2('session_index_projected', {
        duration_ms: Date.now() - startedAt,
        session_count: result.sessions,
        generation: result.generation,
      });
    } catch (error) {
      const published = await this.queryStore
        .getCheckpoint(SESSION_INDEX_MANIFEST)
        .catch(() => undefined);
      if (published !== undefined) {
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

  async reconcileNow(): Promise<void> {
    if (!this.readModelEnabled()) return;
    const manifest = await this.queryStore.getCheckpoint(SESSION_INDEX_MANIFEST);
    if (manifest === undefined) return;
    this.generation = manifest.seq;
    await this.reconcile(manifest.seq);
  }

  private async reconcile(generation: number): Promise<void> {
    const run = () => this.projector.reconcile(generation);
    const flight = this.reconcileFlight?.then(run, run) ?? run();
    this.reconcileFlight = flight;
    try {
      await flight;
    } finally {
      if (this.reconcileFlight === flight) this.reconcileFlight = undefined;
    }
  }

  async reprojectNow(): Promise<void> {
    if (!this.readModelEnabled()) return;
    await this.ensureProjection();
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
      this.generation = manifest.seq;
      if (await this.manifestFresh(manifest)) return;
      if (!(await this.manifestPrimariesFresh(manifest))) {
        await this.ensureProjection();
      } else {
        await this.reconcile(manifest.seq);
      }
    } catch (error) {
      this.log.warn('session index reconciliation failed', { error: String(error) });
    }
  }

  private markReady(): void {
    if (this.state === 'degraded') {
      this.log.info('session index read model recovered', { degradedCount: this.degradedCount });
    }
    this.state = 'ready';
    this.statusReason = undefined;
    this.lastDegradedKey = undefined;
    this.ensureReconcileTimer();
  }

  private markSchemaMismatch(): void {
    this.markDegraded(SCHEMA_MISMATCH_REASON);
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
        : error instanceof Error
          ? error.name
          : 'Unknown';
    }
    this.telemetry.track2('session_index_degraded', properties);
  }

  private async ensureSchema(generation: number): Promise<void> {
    await this.queryStore.ensureIndex(sessionCollection(generation), {
      kind: 'value',
      name: PARENT_INDEX_NAME,
      field: `custom.${PARENT_SESSION_ID_KEY}`,
    });
  }

  async get(id: string): Promise<SessionSummary | undefined> {
    if (!isContainmentSafeSessionId(id)) return undefined;
    const summary = await this.withReadModel(
      (generation) => this.getFromReadModel(generation, id),
      () => this.getLegacy(id),
    );
    if (summary !== undefined) {
      const realRoot = this.resolveRealSessionsRoot();
      if (
        !this.isSafeBucketId(summary.workspaceId, realRoot) ||
        !this.isSafeSessionEntry(summary.workspaceId, summary.id, realRoot)
      ) {
        return undefined;
      }
    }
    return summary;
  }

  async listRecent(query: SessionListQuery): Promise<Page<SessionSummary>> {
    let effectiveQuery = query;
    if (query.workspaceIds !== undefined) {
      const realRoot = this.resolveRealSessionsRoot();
      const safeWorkspaceIds = query.workspaceIds.filter((id) => this.isSafeBucketId(id, realRoot));
      if (safeWorkspaceIds.length === 0) return { items: [] };
      effectiveQuery = { ...query, workspaceIds: safeWorkspaceIds };
    }
    return this.withReadModel(
      async (generation) => {
        const page = await this.listRecentFromReadModel(generation, effectiveQuery);
        if (page.items.length === 0 && effectiveQuery.workspaceIds !== undefined) {
          const cursorId = effectiveQuery.before ?? effectiveQuery.after;
          if (cursorId !== undefined) {
            if (!isContainmentSafeSessionId(cursorId)) return page;
            const cursor = await this.get(cursorId);
            if (cursor === undefined) return page;
          }
          const legacy = await this.listLegacy(effectiveQuery);
          if (legacy.items.length > 0) return legacy;
        }
        return page;
      },
      () => this.listLegacy(effectiveQuery),
    );
  }

  async count(query: SessionCountQuery): Promise<number> {
    let effectiveQuery = query;
    if (query.workspaceIds !== undefined) {
      const realRoot = this.resolveRealSessionsRoot();
      const safeWorkspaceIds = query.workspaceIds.filter((id) => this.isSafeBucketId(id, realRoot));
      if (safeWorkspaceIds.length === 0) return 0;
      effectiveQuery = { ...query, workspaceIds: safeWorkspaceIds };
    }
    return this.withReadModel(
      (generation) => this.countFromReadModel(generation, effectiveQuery),
      () => this.countLegacy(effectiveQuery),
    );
  }

  async remove(id: string): Promise<void> {
    const indexWriteInProgress = this.projectFlight !== undefined || this.reconcileFlight !== undefined;
    this.projector.invalidateScan();
    await this.mirror.evict(id);
    await Promise.allSettled([this.prepareFlight, this.projectFlight, this.reconcileFlight]);
    await this.withReadModel(
      (generation) =>
        indexWriteInProgress
          ? this.reconcile(generation)
          : this.queryStore.delete(sessionCollection(generation), id),
      () => Promise.resolve(),
    );
    try {
      await markSessionDirty(this.storage, this.sessionsScope, id);
    } catch (error) {
      this.log.warn('session index dirty mark failed', { error: String(error) });
    }
  }

  private async withReadModel<T>(
    op: (generation: number) => Promise<T>,
    legacy: () => Promise<T>,
  ): Promise<T> {
    if (!this.readModelEnabled()) return legacy();
    if (this.state === 'uninitialized') {
      void this.prepare();
      return legacy();
    }
    if (this.state === 'preparing') return legacy();
    if (this.state === 'degraded') {
      if (this.statusReason !== SCHEMA_MISMATCH_REASON && Date.now() >= this.nextPrepareRetryAt) {
        void this.prepare();
      }
      return legacy();
    }
    let manifest: Checkpoint | undefined;
    try {
      manifest = await this.queryStore.getCheckpoint(SESSION_INDEX_MANIFEST);
    } catch (error) {
      this.markDegraded('read model read failed', error);
      return legacy();
    }
    if (manifest === undefined) {
      this.markDegraded('published generation lost');
      void this.prepare();
      return legacy();
    }
    this.generation = manifest.seq;
    try {
      return await op(manifest.seq);
    } catch (error) {
      this.markDegraded('read model read failed', error);
      return legacy();
    }
  }

  private async getFromReadModel(
    generation: number,
    id: string,
  ): Promise<SessionSummary | undefined> {
    const queued = this.mirror.pending().find((summary) => summary.id === id);
    if (queued !== undefined) return queued;
    const cached: unknown = await this.queryStore.get(sessionCollection(generation), id);
    if (isSessionSummaryShape(cached)) return normalizeSessionDirs(stripRecencyField(generation, cached));
    const summary = await this.getLegacy(id);
    if (summary !== undefined) this.mirror.record(summary);
    return summary;
  }

  private async listRecentFromReadModel(
    generation: number,
    query: SessionListQuery,
  ): Promise<Page<SessionSummary>> {
    const collection = sessionCollection(generation);
    if (query.sessionId !== undefined) {
      const summary = await this.getFromReadModel(generation, query.sessionId);
      const items =
        summary !== undefined && (!summary.archived || query.includeArchived === true)
          ? [summary]
          : [];
      return { items: query.limit !== undefined ? items.slice(0, query.limit) : items };
    }

    const cursor = await this.resolveCursor(generation, query);
    if (cursor === undefined) return { items: [] };
    const queued = this.mirror.pending();
    const queuedIds = new Set(queued.map((summary) => summary.id));
    const limit = query.limit ?? UNBOUNDED;
    const filter = { ...this.baseFilter(query), ...cursor.filter };
    const column = recencyColumn(generation);
    const notQueued = (record: SessionSummary): boolean => !queuedIds.has(record.id);
    const strip = (record: SessionSummary): SessionSummary => normalizeSessionDirs(stripRecencyField(generation, record));
    const fetchVisible = async (
      fetch: (fetchLimit: number) => Promise<SessionSummary[]>,
      fetchLimit: number,
    ): Promise<SessionSummary[]> => {
      const rows = await fetch(fetchLimit);
      const visible = rows.filter(notQueued);
      if (visible.length === rows.length || rows.length < fetchLimit) return visible.map(strip);
      const widened = await fetch(fetchLimit + queuedIds.size);
      return widened.filter(notQueued).slice(0, fetchLimit).map(strip);
    };

    const page =
      query.childOf !== undefined
        ? await this.windowedPage(
            (bounds, fetchLimit) =>
              fetchVisible((rowLimit) => {
                const base = this.queryStore
                  .query<SessionSummary>(collection)
                  .where(filter)
                  .orderBy('updatedAt', 'desc')
                  .limit(rowLimit);
                const q =
                  Object.keys(bounds).length > 0 ? base.whereColumn(column, bounds) : base;
                return q.execute().then((p) => [...p.items]);
              }, fetchLimit),
            cursor.bounds,
            limit,
          )
        : await this.windowedPage(
            (bounds, fetchLimit) =>
              fetchVisible(
                (rowLimit) =>
                  this.queryStore
                    .pageByColumn<SessionSummary>(collection, {
                      column,
                      dir: 'desc',
                      filter,
                      bounds,
                      limit: rowLimit,
                    })
                    .then((p) => [...p.items]),
                fetchLimit,
              ),
            cursor.bounds,
            limit,
          );
    return this.mergePending(page, query, queued, cursor.position);
  }

  private async countFromReadModel(
    generation: number,
    query: SessionCountQuery,
  ): Promise<number> {
    const counters = sessionCountersCollection(generation);
    const restricted = query.workspaceIds;
    const workspaceIds = restricted ?? (await this.queryStore.listKeys(counters));
    const counts = await this.queryStore.getMany<SessionProjectCounts>(counters, workspaceIds);
    let total = 0;
    for (const entry of counts.values()) {
      total += query.includeArchived === true ? entry.active + entry.archived : entry.active;
    }
    const pending = this.mirror
      .pending()
      .filter((summary) => restricted === undefined || restricted.includes(summary.workspaceId));
    if (pending.length === 0) return total;
    const stored = await this.queryStore.getMany<SessionSummary>(
      sessionCollection(generation),
      pending.map((summary) => summary.id),
    );
    const weight = (archived: boolean): number =>
      query.includeArchived === true || !archived ? 1 : 0;
    for (const summary of pending) {
      const old = stored.get(summary.id);
      total += weight(summary.archived) - (old === undefined ? 0 : weight(old.archived));
    }
    return total;
  }

  private async windowedPage(
    fetch: (bounds: ColumnBounds, limit: number) => Promise<SessionSummary[]>,
    bounds: ColumnBounds,
    limit: number,
  ): Promise<Page<SessionSummary>> {
    const raw = await fetch(bounds, limit + 1);
    if (raw.length <= limit) {
      return { items: raw.toSorted(canonicalOrder) };
    }
    const minUpdatedAt = Math.min(...raw.map((summary) => summary.updatedAt));
    const tie = await fetch({ gte: minUpdatedAt, lte: minUpdatedAt }, TIE_REPAIR_LIMIT);
    const merged = new Map<string, SessionSummary>();
    for (const summary of tie) merged.set(summary.id, summary);
    for (const summary of raw) merged.set(summary.id, summary);
    const items = [...merged.values()].toSorted(canonicalOrder);
    const kept = items.slice(0, limit);
    const hasMore = items.length > limit || tie.length >= TIE_REPAIR_LIMIT;
    return { items: kept, nextCursor: hasMore ? kept.at(-1)!.id : undefined };
  }

  private mergePending(
    page: Page<SessionSummary>,
    query: SessionListQuery,
    queued: readonly SessionSummary[],
    position?: { u: number; id: string; before: boolean },
  ): Page<SessionSummary> {
    const pending = queued.filter(
      (summary) =>
        (position === undefined || summary.id !== position.id) &&
        (query.workspaceIds === undefined || query.workspaceIds.includes(summary.workspaceId)) &&
        (query.includeArchived === true || !summary.archived) &&
        summaryMatchesChildOf(summary, query.childOf) &&
        (position === undefined ||
          (position.before
            ? summary.updatedAt < position.u ||
              (summary.updatedAt === position.u && summary.id < position.id)
            : summary.updatedAt > position.u ||
              (summary.updatedAt === position.u && summary.id > position.id))),
    );
    if (pending.length === 0) return page;
    const merged = new Map<string, SessionSummary>();
    for (const summary of pending) merged.set(summary.id, summary);
    for (const summary of page.items) {
      if (position !== undefined && summary.id === position.id) continue;
      if (!merged.has(summary.id)) merged.set(summary.id, summary);
    }
    const items = [...merged.values()].toSorted(canonicalOrder);
    if (query.limit === undefined) return { items };
    const kept = items.slice(0, query.limit);
    const hasMore = page.nextCursor !== undefined || items.length > query.limit;
    return { items: kept, nextCursor: hasMore ? kept.at(-1)!.id : undefined };
  }

  private async resolveCursor(
    generation: number,
    query: SessionListQuery,
  ): Promise<
    | { filter: QueryFilter; bounds: ColumnBounds; position?: { u: number; id: string; before: boolean } }
    | undefined
  > {
    const id = query.before ?? query.after;
    if (id === undefined) return { filter: {}, bounds: {} };
    if (!isContainmentSafeSessionId(id)) return undefined;
    let u: number | undefined;
    const storedValue: unknown = await this.queryStore.get(sessionCollection(generation), id);
    const storedUpdatedAt =
      storedValue !== null &&
      typeof storedValue === 'object' &&
      typeof (storedValue as Record<string, unknown>)['updatedAt'] === 'number'
        ? ((storedValue as Record<string, unknown>)['updatedAt'] as number)
        : undefined;

    if (storedUpdatedAt !== undefined) {
      u = storedUpdatedAt;
      if (!isSessionSummaryShape(storedValue)) {
        const summary =
          this.mirror.pending().find((item) => item.id === id) ??
          (await this.getLegacy(id));
        if (summary !== undefined) {
          this.mirror.record(summary);
        }
      }
    } else {
      const summary =
        this.mirror.pending().find((item) => item.id === id) ??
        (await this.getLegacy(id));
      if (summary !== undefined) {
        this.mirror.record(summary);
        u = summary.updatedAt;
      }
    }
    if (u === undefined) return undefined;
    if (query.before !== undefined) {
      return {
        bounds: { lte: u },
        filter: {
          $or: [
            { updatedAt: { $lt: u } },
            { updatedAt: u, id: { $lt: id } },
          ],
        },
        position: { u, id, before: true },
      };
    }
    return {
      bounds: { gte: u },
      filter: {
        $or: [
          { updatedAt: { $gt: u } },
          { updatedAt: u, id: { $gt: id } },
        ],
      },
      position: { u, id, before: false },
    };
  }

  private baseFilter(query: SessionListQuery): QueryFilter {
    const filter: Record<string, unknown> = {};
    if (query.workspaceIds !== undefined) {
      filter['workspaceId'] =
        query.workspaceIds.length === 1
          ? query.workspaceIds[0]
          : { $in: [...query.workspaceIds] };
    }
    if (query.childOf !== undefined) {
      filter[`custom.${PARENT_SESSION_ID_KEY}`] = query.childOf;
      filter[`custom.${CHILD_SESSION_KIND_KEY}`] = CHILD_SESSION_KIND;
    }
    if (query.includeArchived !== true) filter['archived'] = { $ne: true };
    return filter;
  }

  private get sessionsScope(): string {
    return this.bootstrap.scope('sessions');
  }

  private async listLegacy(query: SessionListQuery): Promise<Page<SessionSummary>> {
    if (query.sessionId !== undefined) {
      if (!isContainmentSafeSessionId(query.sessionId)) return { items: [] };
      const summary = await this.getLegacy(query.sessionId);
      const items =
        summary !== undefined && (!summary.archived || query.includeArchived === true)
          ? [summary]
          : [];
      return { items: query.limit !== undefined ? items.slice(0, query.limit) : items };
    }

    const collected = (await this.collectAuthoritative(query.workspaceIds)).filter(
      (summary) =>
        (query.includeArchived === true || !summary.archived) &&
        summaryMatchesChildOf(summary, query.childOf),
    );
    const items = collected.toSorted(canonicalOrder);

    let start = 0;
    let end = items.length;
    const cursorId = query.before ?? query.after;
    if (cursorId !== undefined) {
      const index = items.findIndex((summary) => summary.id === cursorId);
      if (index === -1) return { items: [] };
      if (query.before !== undefined) start = index + 1;
      else end = index;
    }
    const window = items.slice(start, end);
    if (query.limit === undefined) return { items: window };
    const kept = window.slice(0, query.limit);
    return {
      items: kept,
      nextCursor: window.length > query.limit ? kept.at(-1)!.id : undefined,
    };
  }

  private async refreshPrimaries(): Promise<void> {
    const next = await this.primaryByWorkspace();
    const previous = this.primarySnapshot;
    this.primarySnapshot = next;
    if (previous !== undefined && samePrimaryByProject(previous, next)) return;
    if (!this.readModelEnabled() || this.state === 'uninitialized' || this.state === 'preparing') return;
    await this.ensureProjection();
  }

  private async primaryByWorkspace(): Promise<Readonly<Record<string, string>>> {
    const workspaces = this.workspaces.current;
    if (workspaces === undefined) return {};
    return Object.fromEntries((await workspaces.list()).map((workspace) => [workspace.id, workspace.root]));
  }

  private async getLegacy(id: string): Promise<SessionSummary | undefined> {
    if (!isContainmentSafeSessionId(id)) return undefined;
    const realRoot = this.resolveRealSessionsRoot();
    const primaryByWorkspace = await this.primaryByWorkspace();
    const hinted = await this.workspaceHintFor(id);
    if (
      hinted !== undefined &&
      this.isSafeBucketId(hinted, realRoot) &&
      this.isSafeSessionEntry(hinted, id, realRoot)
    ) {
      const summary = await readSessionSummary(
        this.docs,
        this.sessionsScope,
        hinted,
        id,
        primaryByWorkspace[hinted],
      );
      if (summary !== undefined) return summary;
    }
    for (const workspaceId of await listProjectIds(this.storage, this.sessionsScope)) {
      if (
        workspaceId === hinted ||
        !this.isSafeBucketId(workspaceId, realRoot) ||
        !this.isSafeSessionEntry(workspaceId, id, realRoot)
      ) {
        continue;
      }
      const summary = await readSessionSummary(
        this.docs,
        this.sessionsScope,
        workspaceId,
        id,
        primaryByWorkspace[workspaceId],
      );
      if (summary !== undefined) return summary;
    }
    return undefined;
  }

  private sessionIndexHint:
    | { readonly mtimeMs: number | undefined; readonly byId: ReadonlyMap<string, string> }
    | undefined;

  private async workspaceHintFor(id: string): Promise<string | undefined> {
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
        const workspaceId = this.workspaceIdFromSessionDir(entry.sessionDir);
        if (workspaceId !== undefined) byId.set(entry.sessionId, workspaceId);
      }
    }
    this.sessionIndexHint = { mtimeMs, byId };
    return byId.get(id);
  }

  private workspaceIdFromSessionDir(sessionDir: string): string | undefined {
    const root = this.storage.pathFor(this.sessionsScope, '');
    if (root === undefined) return undefined;
    const prefix = root.endsWith('/') ? root : `${root}/`;
    if (!sessionDir.startsWith(prefix)) return undefined;
    const rest = sessionDir.slice(prefix.length);
    const slash = rest.indexOf('/');
    if (slash <= 0) return undefined;
    return rest.slice(0, slash);
  }

  private async countLegacy(query: SessionCountQuery): Promise<number> {
    let count = 0;
    for (const summary of await this.collectAuthoritative(query.workspaceIds)) {
      if (query.includeArchived === true || !summary.archived) count += 1;
    }
    return count;
  }

  private async collectAuthoritative(
    workspaceIds: readonly string[] | undefined,
  ): Promise<SessionSummary[]> {
    const realRoot = this.resolveRealSessionsRoot();
    const bucketCache = new Map<string, boolean>();
    const isBucketSafe = (id: string): boolean => {
      let cached = bucketCache.get(id);
      if (cached === undefined) {
        cached = this.isSafeBucketId(id, realRoot);
        bucketCache.set(id, cached);
      }
      return cached;
    };
    const safeWorkspaceIds =
      workspaceIds === undefined ? undefined : workspaceIds.filter((id) => isBucketSafe(id));
    if (workspaceIds !== undefined && safeWorkspaceIds!.length === 0) {
      return [];
    }
    const primaryByWorkspace = await this.primaryByWorkspace();
    let collected: SessionSummary[];
    if (this.readModelEnabled()) {
      const { summaries } = await this.projector.sharedScanForRead();
      collected = (
        safeWorkspaceIds === undefined
          ? summaries.filter((summary) => isBucketSafe(summary.workspaceId))
          : summaries.filter((summary) => safeWorkspaceIds.includes(summary.workspaceId))
      ).filter((summary) => this.isSafeSessionEntry(summary.workspaceId, summary.id, realRoot));
    } else {
      const knownIds = new Set(
        (await listProjectIds(this.storage, this.sessionsScope)).filter((id) => isBucketSafe(id)),
      );
      const ids =
        safeWorkspaceIds === undefined
          ? [...knownIds]
          : safeWorkspaceIds.filter((id) => knownIds.has(id));
      collected = [];
      for (const workspaceId of ids) {
        for (const sessionId of await listSessionIds(this.storage, this.sessionsScope, workspaceId)) {
          if (!this.isSafeSessionEntry(workspaceId, sessionId, realRoot)) continue;
          const summary = await readSessionSummary(
            this.docs,
            this.sessionsScope,
            workspaceId,
            sessionId,
            primaryByWorkspace[workspaceId],
          );
          if (summary !== undefined) collected.push(summary);
        }
      }
    }
    const pending = this.mirror.pending();
    if (pending.length === 0) return collected;
    const byId = new Map(collected.map((summary) => [summary.id, summary]));
    for (const summary of pending) {
      if (safeWorkspaceIds !== undefined && !safeWorkspaceIds.includes(summary.workspaceId)) continue;
      byId.set(summary.id, summary);
    }
    return [...byId.values()];
  }

  private resolveRealSessionsRoot(): string | undefined {
    const root = this.storage.pathFor(this.sessionsScope, '');
    if (root === undefined) return undefined;
    try {
      return realpathSync(root);
    } catch {
      return undefined;
    }
  }

  private isSafeBucketId(id: string, realRoot?: string): boolean {
    if (!id || id === '.' || id === '..' || id.includes('/') || id.includes('\\') || id.includes('\0')) {
      return false;
    }
    const root = this.storage.pathFor(this.sessionsScope, '');
    if (root !== undefined) {
      const target = this.storage.pathFor(this.sessionsScope, id);
      if (target === undefined) return false;
      const rel = relative(root, target);
      if (rel.startsWith('..') || isAbsolute(rel) || rel !== id) return false;
      const canonicalRoot = realRoot ?? this.resolveRealSessionsRoot();
      if (canonicalRoot !== undefined) {
        try {
          const realTarget = realpathSync(target);
          const realRel = relative(canonicalRoot, realTarget);
          if (realRel.startsWith('..') || isAbsolute(realRel) || realRel !== id) return false;
        } catch {
          return true;
        }
      }
    }
    return true;
  }

  private isSafeSessionEntry(workspaceId: string, sessionId: string, realRoot?: string): boolean {
    if (!isContainmentSafeSessionId(sessionId)) return false;
    const root = this.storage.pathFor(this.sessionsScope, '');
    if (root === undefined) return true;
    const target = this.storage.pathFor(this.sessionsScope, `${workspaceId}/${sessionId}`);
    if (target === undefined) return false;
    const lexicalRel = relative(root, target);
    if (!lexicalRel || lexicalRel.startsWith('..') || isAbsolute(lexicalRel)) return false;
    const canonicalRoot = realRoot ?? this.resolveRealSessionsRoot();
    if (canonicalRoot === undefined) return true;
    try {
      const realTarget = realpathSync(target);
      const realRel = relative(canonicalRoot, realTarget);
      if (!realRel || realRel.startsWith('..') || isAbsolute(realRel)) return false;
    } catch {
      return true;
    }
    try {
      const realState = realpathSync(join(target, 'session-meta', 'state.json'));
      const stateRel = relative(canonicalRoot, realState);
      if (!stateRel || stateRel.startsWith('..') || isAbsolute(stateRel)) return false;
    } catch {
      return true;
    }
    return true;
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

registerScopedService(
  LifecycleScope.App,
  ISessionIndex,
  FileSessionIndex,
  ScopeActivation.OnScopeCreated,
  'sessionIndex',
);

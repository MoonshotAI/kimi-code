import { Disposable, toDisposable } from '#/_base/di/lifecycle';
import { ILogService } from '#/_base/log/log';
import { TimeoutTimer } from '#/_base/utils/timer';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IConfigService } from '#/app/config/config';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import { databaseBaseEnabled } from '#/persistence/configSection';
import { IQueryStore } from '#/persistence/interface/queryStore';
import { IFileSystemStorageService } from '#/persistence/interface/storage';

import { ISessionIndexMirror, type SessionSummary } from './sessionIndex';
import { markSessionDirty } from './sessionIndexDirtyJournal';
import {
  SESSION_COLLECTION,
  SESSION_INDEX_MANIFEST,
  SESSION_INDEX_SCHEMA_VERSION,
} from './sessionIndexModel';

const FLUSH_INTERVAL_MS = 100;
const FLUSH_BATCH_SIZE = 200;
const MAX_PENDING = 10_000;
const MAX_CONSECUTIVE_FAILURES = 5;

type FlushOutcome = 'flushed' | 'awaitingGeneration' | 'failed';

const pendingDrains = new Set<Promise<void>>();

export async function drainSessionIndexMirror(): Promise<void> {
  await Promise.all(pendingDrains);
}

export class SessionIndexMirror extends Disposable implements ISessionIndexMirror {
  declare readonly _serviceBrand: undefined;

  private readonly pendingMap = new Map<string, SessionSummary>();
  private readonly pendingMarks = new Set<Promise<void>>();
  private readonly markingSessions = new Map<string, { again: boolean }>();
  private readonly timer = this._register(new TimeoutTimer());
  private flushing: Promise<void> | undefined;
  private flushRequested = false;
  private consecutiveFailures = 0;
  private disposed = false;
  private overflowLogged = false;
  private readonly sessionsScope: string;

  constructor(
    @IQueryStore private readonly queryStore: IQueryStore,
    @IConfigService private readonly config: IConfigService,
    @ITelemetryService private readonly telemetry: ITelemetryService,
    @ILogService private readonly log: ILogService,
    @IFileSystemStorageService private readonly storage: IFileSystemStorageService,
    @IBootstrapService bootstrap: IBootstrapService,
  ) {
    super();
    this.sessionsScope = bootstrap.scope('sessions');
    this._register(
      toDisposable(() => {
        this.disposed = true;
        const pending = Promise.all(this.pendingMarks)
          .catch(() => {})
          .then(() => this.drain().catch(() => {}));
        pendingDrains.add(pending);
        void pending.finally(() => pendingDrains.delete(pending));
      }),
    );
  }

  record(summary: SessionSummary): void {
    if (this.disposed) return;
    this.markDirty(summary.id);
    if (!databaseBaseEnabled(this.config)) return;
    if (this.pendingMap.size >= MAX_PENDING && !this.pendingMap.has(summary.id)) {
      if (!this.overflowLogged) {
        this.overflowLogged = true;
        this.log.warn('session index mirror queue full; dropping summaries until it drains', {
          pending: this.pendingMap.size,
        });
        this.telemetry.track2('session_index_mirror_overflow', {
          pending_count: this.pendingMap.size,
        });
      }
      return;
    }
    this.overflowLogged = false;
    this.pendingMap.set(summary.id, summary);
    if (this.pendingMap.size >= FLUSH_BATCH_SIZE) {
      this.flushRequested = true;
      void this.flush();
    } else {
      this.scheduleFlush();
    }
  }

  private markDirty(sessionId: string): void {
    const marking = this.markingSessions.get(sessionId);
    if (marking !== undefined) {
      marking.again = true;
      return;
    }
    const entry = { again: false };
    this.markingSessions.set(sessionId, entry);
    const mark = this.writeMarks(sessionId, entry);
    this.pendingMarks.add(mark);
    void mark.finally(() => this.pendingMarks.delete(mark));
  }

  private async writeMarks(sessionId: string, entry: { again: boolean }): Promise<void> {
    try {
      do {
        entry.again = false;
        await markSessionDirty(this.storage, this.sessionsScope, sessionId).catch((error) => {
          this.log.debug('session index dirty mark failed', { error: String(error) });
        });
      } while (entry.again);
    } finally {
      this.markingSessions.delete(sessionId);
    }
  }

  generationPublished(): void {
    if (this.pendingMap.size > 0) this.scheduleFlush();
  }

  pending(): readonly SessionSummary[] {
    return [...this.pendingMap.values()];
  }

  async evict(id: string): Promise<void> {
    this.pendingMap.delete(id);
    await this.flushing;
    this.pendingMap.delete(id);
  }

  async drain(): Promise<void> {
    this.timer.cancel();
    while (this.pendingMap.size > 0) {
      const before = this.pendingMap.size;
      await this.flush();
      if (this.pendingMap.size >= before) {
        this.log.warn('session index mirror drain made no progress; leaving the rest dirty', {
          pending: this.pendingMap.size,
        });
        return;
      }
    }
  }

  private scheduleFlush(): void {
    this.flushRequested = true;
    if (this.disposed || this.timer.isSet()) return;
    this.timer.cancelAndSet(() => void this.flush(), FLUSH_INTERVAL_MS);
  }

  private flush(): Promise<void> {
    if (this.flushing !== undefined) return this.flushing;
    this.flushRequested = false;
    this.flushing = this.flushChunk()
      .then((outcome) => {
        const retry =
          this.flushRequested ||
          outcome === 'flushed' ||
          (outcome === 'failed' && this.consecutiveFailures < MAX_CONSECUTIVE_FAILURES);
        if (retry && this.pendingMap.size > 0) this.scheduleFlush();
      })
      .finally(() => {
        this.flushing = undefined;
      });
    return this.flushing;
  }

  private async flushChunk(): Promise<FlushOutcome> {
    const chunk = [...this.pendingMap.entries()].slice(0, FLUSH_BATCH_SIZE);
    if (chunk.length === 0) return 'flushed';
    try {
      const manifest = await this.queryStore.getCheckpoint(SESSION_INDEX_MANIFEST);
      if (manifest === undefined || manifest.schemaVersion !== SESSION_INDEX_SCHEMA_VERSION) {
        return 'awaitingGeneration';
      }
      await this.queryStore.batch(
        chunk.map(([id, summary]) => ({
          kind: 'put' as const,
          collection: SESSION_COLLECTION,
          key: id,
          value: summary,
        })),
      );
      for (const [id, summary] of chunk) {
        if (this.pendingMap.get(id) === summary) this.pendingMap.delete(id);
      }
      if (this.consecutiveFailures > 0) {
        this.log.info('session index mirror flush recovered', {
          afterFailures: this.consecutiveFailures,
          pending: this.pendingMap.size,
        });
      }
      this.consecutiveFailures = 0;
      return 'flushed';
    } catch (error) {
      this.consecutiveFailures += 1;
      if (this.consecutiveFailures === 1) {
        this.log.warn('failed to flush session index mirror chunk', {
          pending: this.pendingMap.size,
          error: String(error),
        });
      }
      if (this.consecutiveFailures === MAX_CONSECUTIVE_FAILURES) {
        this.log.warn('session index mirror giving up until the next record; reconciliation will heal', {
          pending: this.pendingMap.size,
          failures: this.consecutiveFailures,
        });
        this.telemetry.track2('session_index_mirror_give_up', {
          pending_count: this.pendingMap.size,
          consecutive_failures: this.consecutiveFailures,
        });
      }
      return 'failed';
    }
  }
}

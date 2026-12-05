import { Disposable, toDisposable } from '#/_base/di/lifecycle';
import { LifecycleScope } from '#/app/scopes';
import { ScopeActivation, registerScopedService } from '#/_base/di/scope';
import { ILogService } from '#/_base/log/log';
import { IntervalTimer } from '#/_base/utils/timer';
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

const pendingDrains = new Set<Promise<void>>();

export async function drainSessionIndexMirror(): Promise<void> {
  await Promise.all(pendingDrains);
}

export class SessionIndexMirror extends Disposable implements ISessionIndexMirror {
  declare readonly _serviceBrand: undefined;

  private readonly pendingMap = new Map<string, SessionSummary>();
  private readonly pendingMarks = new Set<Promise<void>>();
  private readonly timer = this._register(new IntervalTimer({ unref: true }));
  private flushing: Promise<void> | undefined;
  private consecutiveFailures = 0;
  private giveUpTracked = false;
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
    const mark = markSessionDirty(this.storage, this.sessionsScope, summary.id).catch((error) => {
      this.log.debug('session index dirty mark failed', { error: String(error) });
    });
    this.pendingMarks.add(mark);
    void mark.finally(() => this.pendingMarks.delete(mark));
    if (!databaseBaseEnabled(this.config)) return;
    if (this.pendingMap.size >= MAX_PENDING && !this.pendingMap.has(summary.id)) {
      if (!this.overflowLogged) {
        this.overflowLogged = true;
        this.log.warn('session index mirror queue full; dropping summaries until it drains', {
          pending: this.pendingMap.size,
        });
      }
      return;
    }
    this.overflowLogged = false;
    this.pendingMap.set(summary.id, summary);
    if (this.pendingMap.size >= FLUSH_BATCH_SIZE) {
      void this.flush();
    } else if (!this.timer.isSet()) {
      this.timer.cancelAndSet(() => void this.flush(), FLUSH_INTERVAL_MS);
    }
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

  private flush(): Promise<void> {
    this.flushing ??= this.flushChunk().finally(() => {
      this.flushing = undefined;
      if (
        !this.disposed &&
        this.pendingMap.size > 0 &&
        this.consecutiveFailures < MAX_CONSECUTIVE_FAILURES
      ) {
        this.timer.cancelAndSet(() => void this.flush(), FLUSH_INTERVAL_MS);
      }
    });
    return this.flushing;
  }

  private async flushChunk(): Promise<void> {
    const chunk = [...this.pendingMap.entries()].slice(0, FLUSH_BATCH_SIZE);
    if (chunk.length === 0) return;
    try {
      const manifest = await this.queryStore.getCheckpoint(SESSION_INDEX_MANIFEST);
      if (manifest === undefined || manifest.schemaVersion !== SESSION_INDEX_SCHEMA_VERSION) {
        this.consecutiveFailures += 1;
        return;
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
      this.giveUpTracked = false;
    } catch (error) {
      this.consecutiveFailures += 1;
      if (this.consecutiveFailures === 1) {
        this.log.warn('failed to flush session index mirror chunk', {
          pending: this.pendingMap.size,
          error: String(error),
        });
      }
      if (this.consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
        this.log.warn('session index mirror giving up until the next record; reconciliation will heal', {
          pending: this.pendingMap.size,
          failures: this.consecutiveFailures,
        });
        if (!this.giveUpTracked) {
          this.giveUpTracked = true;
          this.telemetry.track2('session_index_mirror_give_up', {
            pending_count: this.pendingMap.size,
            consecutive_failures: this.consecutiveFailures,
          });
        }
      }
    }
  }
}

registerScopedService(
  LifecycleScope.App,
  ISessionIndexMirror,
  SessionIndexMirror,
  ScopeActivation.OnScopeCreated,
  'sessionIndex',
);

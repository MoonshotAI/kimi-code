import { Disposable } from '#/_base/di/lifecycle';
import type { IAgentScopeHandle } from '#/_base/di/scope';
import { onUnexpectedError } from '#/_base/errors/unexpectedError';
import { ISessionEventBus } from '#/app/event/eventBus';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentToolExecutorService } from '#/agent/toolExecutor/toolExecutor';
import { SubagentSuspended } from '#/features/swarm/session/sessionSwarmService';
import { IAgentLifecycleService, MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import { ILogService } from '#/_base/log/log';
import { IEventDispatcher } from '#/state/eventDispatcher';

import { SubagentCancelled, SubagentCompleted, SubagentFailed, SubagentStarted } from './mirrorAgentRun';
import {
  ISessionSubagentScopeCacheService,
  resolveSubagentScopeCacheSize,
  resolveSubagentScopeEvictTimeoutMs,
} from './subagentScopeCache';

const MAX_EVICT_ATTEMPTS = 3;
const DEFERRED_WARN_AFTER_MS = 30 * 60_000;
const OVER_CAPACITY_REPORT_INTERVAL_MS = 10 * 60_000;

type BusyReason = 'turn-running' | 'requests-pending' | 'task-running';

type EvictOutcome = 'removed' | 'missing' | 'closing' | 'deferred' | 'timeout' | 'failed';

export class SessionSubagentScopeCacheService
  extends Disposable
  implements ISessionSubagentScopeCacheService
{
  declare readonly _serviceBrand: undefined;

  private readonly capacity: number;
  private readonly removeTimeoutMs: number;
  private readonly retired = new Map<string, number>();
  private readonly closing = new Set<string>();
  private readonly deferred = new Map<string, { readonly since: number; warned: boolean }>();
  private lastOverCapacityReportAt: number | undefined;
  private evictions: Promise<void> = Promise.resolve();

  constructor(
    @IAgentLifecycleService private readonly agentLifecycle: IAgentLifecycleService,
    @ISessionEventBus bus: ISessionEventBus,
    @ILogService private readonly log: ILogService,
  ) {
    super();
    this.capacity = resolveSubagentScopeCacheSize();
    this.removeTimeoutMs = resolveSubagentScopeEvictTimeoutMs();
    if (this.capacity === 0) return;
    this._register(
      bus.subscribe(SubagentCompleted, (event) => {
        this.retire(event.subagentId);
      }),
    );
    this._register(
      bus.subscribe(SubagentFailed, (event) => {
        this.retire(event.subagentId);
      }),
    );
    this._register(
      bus.subscribe(SubagentCancelled, (event) => {
        this.retire(event.subagentId);
      }),
    );
    this._register(
      bus.subscribe(SubagentStarted, (event) => {
        this.revive(event.subagentId);
      }),
    );
    this._register(
      bus.subscribe(SubagentSuspended, (event) => {
        this.revive(event.subagentId);
      }),
    );
    this._register(
      this.agentLifecycle.onDidCreate((agent) => {
        this.revive(agent.agentId);
      }),
    );
    this._register(
      this.agentLifecycle.onDidCreateScope(({ context, restoredForAccess }) => {
        if (restoredForAccess === true && context.agentId !== MAIN_AGENT_ID) {
          this.retire(context.agentId);
        }
      }),
    );
    this._register(
      this.agentLifecycle.onWillClose((agent) => {
        this.closing.add(agent.agentId);
      }),
    );
    this._register(
      this.agentLifecycle.onDidClose((agent) => {
        this.closing.delete(agent.agentId);
        this.revive(agent.agentId);
      }),
    );
  }

  private retire(agentId: string): void {
    this.retired.delete(agentId);
    this.retired.set(agentId, 0);
    this.evictions = this.evictions.then(() => this.evictOverflow()).catch(onUnexpectedError);
  }

  private revive(agentId: string): void {
    this.retired.delete(agentId);
    this.deferred.delete(agentId);
  }

  private async evictOverflow(): Promise<void> {
    try {
      await this.evictOldest();
    } finally {
      this.reportOverCapacity();
    }
  }

  private async evictOldest(): Promise<void> {
    const skipped = new Set<string>();
    while (this.retired.size > this.capacity) {
      const candidate = this.oldestCandidate(skipped);
      if (candidate === undefined) return;
      const [agentId, attempts] = candidate;
      this.retired.delete(agentId);
      const outcome = await this.evict(agentId);
      if (outcome !== 'deferred') this.deferred.delete(agentId);
      if (outcome === 'removed' || outcome === 'missing') continue;
      skipped.add(agentId);
      if (outcome === 'deferred') {
        this.log.debug('subagent scope eviction deferred; agent still busy', { agentId });
        if (!this.retired.has(agentId)) this.retired.set(agentId, attempts);
        this.noteDeferred(agentId);
        continue;
      }
      if (outcome === 'closing' || outcome === 'failed') {
        if (!this.retired.has(agentId)) this.retired.set(agentId, attempts);
        continue;
      }
      const nextAttempt = attempts + 1;
      if (nextAttempt >= MAX_EVICT_ATTEMPTS) {
        this.log.warn('subagent scope eviction abandoned; agent still busy', {
          agentId,
          attempts: nextAttempt,
        });
      }
      if (!this.retired.has(agentId)) this.retired.set(agentId, nextAttempt);
    }
  }

  private noteDeferred(agentId: string): void {
    const now = Date.now();
    let entry = this.deferred.get(agentId);
    if (entry === undefined) {
      entry = { since: now, warned: false };
      this.deferred.set(agentId, entry);
    }
    if (entry.warned || now - entry.since < DEFERRED_WARN_AFTER_MS) return;
    entry.warned = true;
    const handle = this.agentLifecycle.handleOf(agentId);
    this.log.warn('subagent scope is still in memory; its eviction keeps being deferred', {
      agentId,
      deferredMs: now - entry.since,
      reason: handle === undefined ? undefined : this.busyReason(handle),
    });
  }

  private reportOverCapacity(): void {
    if (this.retired.size <= this.capacity) return;
    const now = Date.now();
    if (
      this.lastOverCapacityReportAt !== undefined &&
      now - this.lastOverCapacityReportAt < OVER_CAPACITY_REPORT_INTERVAL_MS
    ) {
      return;
    }
    this.lastOverCapacityReportAt = now;
    let abandoned = 0;
    for (const attempts of this.retired.values()) {
      if (attempts >= MAX_EVICT_ATTEMPTS) abandoned += 1;
    }
    this.log.info('subagent scope cache is over capacity after an eviction pass', {
      capacity: this.capacity,
      finished: this.retired.size,
      deferred: this.deferred.size,
      abandoned,
      resident: this.agentLifecycle.list().length,
    });
  }

  private oldestCandidate(skipped: ReadonlySet<string>): [string, number] | undefined {
    for (const entry of this.retired) {
      if (entry[1] < MAX_EVICT_ATTEMPTS && !skipped.has(entry[0])) return entry;
    }
    return undefined;
  }

  private async evict(agentId: string): Promise<EvictOutcome> {
    const context = this.agentLifecycle.get(agentId);
    if (context === undefined) return this.closing.has(agentId) ? 'closing' : 'missing';
    const handle = this.agentLifecycle.handleOf(agentId);
    if (handle === undefined) return this.closing.has(agentId) ? 'closing' : 'missing';
    if (this.busy(handle)) return 'deferred';
    try {
      if ((await this.flushWithinTimeout(handle)) === 'pending') {
        this.log.warn('subagent scope eviction skipped; wire flush did not finish in time', {
          agentId,
          waitedMs: this.removeTimeoutMs,
        });
        return 'timeout';
      }
    } catch (error) {
      this.log.warn('subagent scope eviction skipped; wire flush failed', { agentId, error });
      return 'failed';
    }
    if (this.agentLifecycle.handleOf(agentId) !== handle) {
      return this.closing.has(agentId) ? 'closing' : 'missing';
    }
    if (this.busy(handle)) return 'deferred';
    const startedAt = Date.now();
    const removal = this.agentLifecycle.remove(context).then(
      () => 'removed' as const,
      (error: unknown) => ({ error }),
    );
    let timer: ReturnType<typeof setTimeout> | undefined;
    const outcome = await Promise.race([
      removal,
      new Promise<'timeout'>((resolve) => {
        timer = setTimeout(() => resolve('timeout'), this.removeTimeoutMs);
      }),
    ]);
    if (timer !== undefined) clearTimeout(timer);
    const durationMs = Date.now() - startedAt;
    if (outcome === 'timeout') {
      this.log.warn('subagent scope eviction timed out; moving on to the next eviction', {
        agentId,
        durationMs,
      });
      return 'timeout';
    }
    if (outcome === 'removed') {
      this.log.info('subagent scope evicted', {
        agentId,
        durationMs,
        finished: this.retired.size,
        resident: this.agentLifecycle.list().length,
      });
      return 'removed';
    }
    const gone = this.agentLifecycle.get(agentId) === undefined && !this.closing.has(agentId);
    this.log.warn('subagent scope eviction failed', {
      agentId,
      durationMs,
      error: outcome.error,
    });
    return gone ? 'removed' : 'failed';
  }

  private async flushWithinTimeout(handle: IAgentScopeHandle): Promise<'flushed' | 'pending'> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        handle.accessor
          .get(IEventDispatcher)
          .flush()
          .then(() => 'flushed' as const),
        new Promise<'pending'>((resolve) => {
          timer = setTimeout(() => resolve('pending'), this.removeTimeoutMs);
        }),
      ]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  private busy(handle: IAgentScopeHandle): boolean {
    return this.busyReason(handle) !== undefined;
  }

  private busyReason(handle: IAgentScopeHandle): BusyReason | undefined {
    const snapshot = handle.accessor.get(IAgentLoopService).snapshot();
    if (snapshot.state === 'running') return 'turn-running';
    if (snapshot.hasPendingRequests) return 'requests-pending';
    const taskRunning = handle.accessor.get(IAgentToolExecutorService).handlers().some((handler) => {
      const status = handler.snapshot().status;
      return status === 'running' || status === 'stopping';
    });
    return taskRunning ? 'task-running' : undefined;
  }
}

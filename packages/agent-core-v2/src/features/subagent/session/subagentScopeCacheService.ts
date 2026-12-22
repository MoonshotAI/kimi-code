import { Disposable } from '#/_base/di/lifecycle';
import type { IAgentScopeHandle } from '#/_base/di/scope';
import { onUnexpectedError } from '#/_base/errors/unexpectedError';
import { ISessionEventBus } from '#/app/event/eventBus';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentToolExecutorService } from '#/agent/toolExecutor/toolExecutor';
import { SubagentSuspended } from '#/features/swarm/session/sessionSwarmService';
import { IAgentLifecycleService } from '#/session/agentLifecycle/agentLifecycle';
import { agentAccessOf, type AgentAccess } from '#/session/agentLifecycle/agentAccess';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { ILogService } from '#/_base/log/log';
import { IEventDispatcher } from '#/state/eventDispatcher';

import { RetiredScopes, type EvictOutcome, type RetiredScope } from './+retiredScopes';
import { SubagentCancelled, SubagentCompleted, SubagentFailed, SubagentStarted } from './mirrorAgentRun';
import {
  ISessionSubagentScopeCacheService,
  resolveSubagentScopeCacheSize,
  resolveSubagentScopeEvictTimeoutMs,
} from './subagentScopeCache';

export class SessionSubagentScopeCacheService
  extends Disposable
  implements ISessionSubagentScopeCacheService
{
  declare readonly _serviceBrand: undefined;

  private readonly capacity: number;
  private readonly removeTimeoutMs: number;
  private readonly scopes: RetiredScopes;
  private evictions: Promise<void> = Promise.resolve();
  private readonly access: AgentAccess | undefined;

  constructor(
    @IAgentLifecycleService private readonly agentLifecycle: IAgentLifecycleService,
    @ISessionEventBus bus: ISessionEventBus,
    @ILogService private readonly log: ILogService,
    @ISessionContext session: ISessionContext,
  ) {
    super();
    this.capacity = resolveSubagentScopeCacheSize();
    this.removeTimeoutMs = resolveSubagentScopeEvictTimeoutMs();
    this.scopes = new RetiredScopes(session.sessionId);
    if (this.capacity === 0) return;

    this.access = agentAccessOf(agentLifecycle);
    const schedule = (): void => {
      this.evictions = this.evictions.then(() => this.evictOverflow()).catch(onUnexpectedError);
    };
    const retire = ({ subagentId }: { subagentId: string }): void => {
      this.access?.markActive(subagentId);
      const generation = agentLifecycle.get(subagentId)?.generation;
      this.scopes.update(subagentId, { type: 'retire', generation });
      schedule();
    };
    const revive = ({ subagentId }: { subagentId: string }): void => {
      this.access?.markActive(subagentId);
      this.scopes.update(subagentId, { type: 'revive' });
    };
    if (this.access) {
      this._register(this.access.onLastRelease(({ agentId, generation, cold }) => {
        if (cold) this.scopes.update(agentId, { type: 'retire', generation });
        schedule();
      }));
    }
    this._register(bus.subscribe(SubagentCompleted, retire));
    this._register(bus.subscribe(SubagentFailed, retire));
    this._register(bus.subscribe(SubagentCancelled, retire));
    this._register(bus.subscribe(SubagentStarted, revive));
    this._register(bus.subscribe(SubagentSuspended, revive));
    this._register(agentLifecycle.onDidCreate(({ agentId }) => {
      this.scopes.update(agentId, { type: this.access ? 'created' : 'revive' });
    }));
    this._register(
      agentLifecycle.onWillClose(({ agentId, generation }) => {
        this.scopes.update(agentId, { type: 'willClose', generation });
      }),
    );
    this._register(agentLifecycle.onDidClose(({ agentId, generation }) => {
      const live = this.access && agentLifecycle.get(agentId);
      if (live && live.generation !== generation) return;
      this.scopes.update(agentId, { type: 'didClose' });
    }));
  }

  private async evictOverflow(): Promise<void> {
    const skipped = new Set<string>();
    while (!this._store.isDisposed) {
      const candidate = this.scopes.takeOverflow(this.capacity, skipped, !!this.access);
      if (candidate === undefined) return;
      const { agentId } = candidate;
      const outcome = await this.evict(candidate);
      if (this.access) {
        if (!this.scopes.current(candidate)) continue;
        this.scopes.update(agentId, { type: 'revive' });
      }
      if (outcome === 'removed' || outcome === 'missing') continue;
      skipped.add(agentId);
      if (outcome === 'deferred') {
        this.log.debug('subagent scope eviction deferred; agent still busy', { agentId });
      }
      const attempts = this.scopes.requeue(candidate, outcome);
      if (attempts !== undefined) {
        this.log.warn('subagent scope eviction abandoned; agent still busy', { agentId, attempts });
      }
    }
  }

  private async evict(candidate: RetiredScope): Promise<EvictOutcome> {
    const { agentId } = candidate;
    const context = this.agentLifecycle.get(agentId);
    if (context === undefined) return this.scopes.unavailable(agentId);
    if (this.access && context.generation !== candidate.generation) return 'missing';
    if (this.access?.held(agentId)) return 'deferred';
    const handle = this.agentLifecycle.handleOf(agentId);
    if (handle === undefined) return this.scopes.unavailable(agentId);
    if (this.busy(handle)) return 'deferred';
    try {
      await handle.accessor.get(IEventDispatcher).flush();
    } catch (error) {
      this.log.warn('subagent scope eviction skipped; wire flush failed', { agentId, error });
      return 'failed';
    }
    if (this._store.isDisposed) return 'missing';
    if (this.agentLifecycle.handleOf(agentId) !== handle) {
      return this.scopes.unavailable(agentId);
    }
    if (this.busy(handle)) return 'deferred';
    if (this.access) {
      if (!this.scopes.current(candidate) || this.agentLifecycle.get(agentId) !== context) return 'missing';
      if (this.access.held(agentId)) return 'deferred';
    }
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
      this.log.debug('subagent scope evicted', { agentId, durationMs });
      return 'removed';
    }
    const gone = this.agentLifecycle.get(agentId) === undefined && this.scopes.unavailable(agentId) === 'missing';
    this.log.warn('subagent scope eviction failed', {
      agentId,
      durationMs,
      error: outcome.error,
    });
    return gone ? 'removed' : 'failed';
  }

  private busy(handle: IAgentScopeHandle): boolean {
    const snapshot = handle.accessor.get(IAgentLoopService).snapshot();
    if (snapshot.state === 'running' || snapshot.hasPendingRequests) return true;
    return handle.accessor.get(IAgentToolExecutorService).handlers().some((handler) => {
      const status = handler.snapshot().status;
      return status === 'running' || status === 'stopping';
    });
  }
}

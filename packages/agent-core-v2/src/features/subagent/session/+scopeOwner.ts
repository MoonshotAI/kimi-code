import { Disposable, DisposableStore, toDisposable } from '#/_base/di/lifecycle';
import type { ILogService } from '#/_base/log/log';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentToolExecutorService } from '#/agent/toolExecutor/toolExecutor';
import { IAgentFullCompactionService } from '#/features/compaction/fullCompaction';
import { interactions } from '#/human/interaction/facade';
import { INTERACTION_TAG_AGENT_ID, INTERACTION_TAG_SESSION_ID } from '#/human/interaction/interaction';
import type { AgentAccess } from '#/session/agentLifecycle/agentAccess';
import { MAIN_AGENT_ID, type IAgentLifecycleService } from '#/session/agentLifecycle/agentLifecycle';
import { IEventDispatcher } from '#/state/eventDispatcher';
import { IWireService } from '#/wire/wire';
import { processScopeBudget, type ScopeKey, type ScopeOwner } from '../+app/scopeBudget';

export class SessionScopeOwner extends Disposable {
  private readonly registration: ReturnType<typeof processScopeBudget.register>;
  private readonly waiting = new Map<number, DisposableStore>();

  constructor(
    private readonly sessionId: string,
    private readonly lifecycle: IAgentLifecycleService,
    private readonly access: AgentAccess,
    capacity: number,
    timeoutMs: number,
    log: ILogService,
  ) {
    super();
    this.registration = this._register(
      processScopeBudget.register({
        capacity,
        timeoutMs,
        blocked: (item) => this.blocked(item),
        flush: async ({ agentId }) => {
          const handle = lifecycle.handleOf(agentId)!;
          await handle.accessor.get(IEventDispatcher).flush();
          if (lifecycle.handleOf(agentId) !== handle) return;
          return handle.accessor.get(IWireService).confirmedLength();
        },
        remove: ({ agentId, generation }) => {
          const live = lifecycle.get(agentId);
          if (!live || live.generation !== generation || access.held(agentId)) {
            throw new Error('Subagent changed during eviction');
          }
          return lifecycle.remove(live);
        },
        warn: (message, details) => log.warn(message, details),
      }),
    );
    this._register(
      toDisposable(() => {
        for (const store of this.waiting.values()) store.dispose();
        this.waiting.clear();
      }),
    );
    this._register(
      access.onLastRelease(({ agentId, cold }) => {
        if (cold) this.retire(agentId);
        this.registration.wake();
      }),
    );
    this._register(
      lifecycle.onWillClose((item) => {
        this.clear(item.generation);
        this.registration.willClose(item);
      }),
    );
    this._register(lifecycle.onDidClose(this.registration.didClose));
  }

  retire(agentId: string): void {
    if (agentId === MAIN_AGENT_ID) return;
    this.access.markActive(agentId);
    const agent = this.lifecycle.get(agentId);
    const handle = this.lifecycle.handleOf(agentId);
    if (!agent || !handle) return;
    const weight = handle.accessor.get(IWireService).lengthSnapshot();
    this.registration.retire({ agentId, generation: agent.generation, ...weight });
  }

  revive(agentId: string): void {
    this.access.markActive(agentId);
    const agent = this.lifecycle.get(agentId);
    if (!agent) return;
    this.clear(agent.generation);
    this.registration.revive(agent);
  }

  private clear(generation: number): void {
    this.waiting.get(generation)?.dispose();
    this.waiting.delete(generation);
  }

  private blocked({ agentId, generation }: ScopeKey): ReturnType<ScopeOwner['blocked']> {
    const handle = this.lifecycle.handleOf(agentId);
    if (!handle || this.lifecycle.get(agentId)?.generation !== generation) return 'unavailable';
    if (this.access.held(agentId)) return 'lease';
    const watch = (subscribe: (store: DisposableStore, wake: () => void) => void) => {
      if (this.waiting.has(generation)) return;
      const store = new DisposableStore();
      this.waiting.set(generation, store);
      subscribe(store, () => {
        if (this.waiting.get(generation) !== store) return;
        this.clear(generation);
        this.registration.wake();
      });
    };
    if (
      interactions.findOne({
        resolved: false,
        tags: { [INTERACTION_TAG_SESSION_ID]: this.sessionId, [INTERACTION_TAG_AGENT_ID]: agentId },
      })
    ) {
      watch((store, wake) => store.add(toDisposable(interactions.onDidChangePending(wake))));
      return 'interaction';
    }
    const compaction = handle.accessor.get(IAgentFullCompactionService);
    if (compaction.busy) {
      watch((store, wake) => {
        store.add(compaction.onDidChangePendingManual(wake));
        store.add(compaction.onDidFinishCompaction(wake));
      });
      return 'compaction';
    }
    const handler = handle.accessor
      .get(IAgentToolExecutorService)
      .handlers()
      .find((tool) => {
        const { status } = tool.snapshot();
        return status === 'running' || status === 'stopping';
      });
    if (handler) {
      watch((store, wake) =>
        store.add(
          toDisposable(
            handler.observe((event) => {
              if (event.type === 'change' && event.snapshot.status !== event.previous.status) wake();
            }),
          ),
        ),
      );
      return 'tool';
    }
    const loop = handle.accessor.get(IAgentLoopService);
    const snapshot = loop.snapshot();
    if (
      snapshot.state === 'running' ||
      snapshot.activeTurnId !== undefined ||
      snapshot.activePromptId !== undefined ||
      snapshot.turn ||
      snapshot.queue.length ||
      snapshot.hasPendingRequests ||
      snapshot.paused
    ) {
      watch((store, wake) => {
        store.add(toDisposable(loop.loop.onDidChangeQueue(wake)));
        store.add(
          toDisposable(
            loop.loop.subscribe((event) => {
              if (event.type === 'turn.ended' || event.type === 'prompt.canceled') wake();
            }),
          ),
        );
        if (snapshot.state === 'running' || snapshot.hasPendingRequests) void loop.settled().then(wake, wake);
      });
      return 'loop';
    }
    this.clear(generation);
    return undefined;
  }
}

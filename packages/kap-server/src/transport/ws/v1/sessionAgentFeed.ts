import {
  CRON_STALE_THRESHOLD_MS,
  IAgentCronService,
  IAgentLoopService,
  IAgentTodoService,
  IEventBus,
  MAIN_AGENT_ID,
  onCoreLoopEvent,
  type IAgentLifecycleService,
  type IAgentScopeHandle,
  type IDisposable,
} from '@moonshot-ai/agent-core-v2';
import { Event } from '@moonshot-ai/agent-core-v2/_base/event';

import type { CronJobState } from '../../../protocol/rest-cron';
import type {
  AgentEventMessage,
  AgentFeedMessage,
  AgentState,
  ContextEventMessage,
  ContextState,
  CronEventMessage,
  GoalEventMessage,
  GoalState,
  QueueEventMessage,
  TodoEventMessage,
} from '../../../protocol/ws-agent';
import {
  optionalService,
  readAgentState,
  readContextState,
  readCronJobs,
  readGoalState,
  readQueueItems,
  readTodoItems,
} from './agentState';

export const CONTEXT_FRAME_INTERVAL_MS = 250;

const TURN_EVENT_TYPES = ['turn.started', 'step.started', 'turn.resumed', 'turn.ended'] as const;

const STATE_EVENT_TYPES = [
  'compaction.started',
  'compaction.completed',
  'compaction.cancelled',
  'compaction.blocked',
  'compaction.schedule_changed',
  'agent.status.updated',
  'goal.updated',
] as const;

export type AgentFeedSend = (agentId: string, message: AgentFeedMessage) => void;

export interface AgentFeedLogger {
  warn(obj: unknown, msg: string): void;
}

export class SessionAgentFeed implements IDisposable {
  private readonly watches = new Map<string, AgentWatch>();
  private readonly lifecycleWatches: readonly IDisposable[];

  constructor(
    private readonly sessionId: string,
    private readonly agents: IAgentLifecycleService,
    private readonly send: AgentFeedSend,
    onDidPolicyChange: Event<void> = Event.None as Event<void>,
    private readonly contextIntervalMs = CONTEXT_FRAME_INTERVAL_MS,
    private readonly logger?: AgentFeedLogger,
    private readonly isRegistered: (agentId: string) => boolean = () => false,
  ) {
    for (const agent of agents.list()) this.watch(agent.agentId, false);
    this.lifecycleWatches = [
      agents.onDidCreate((agent) => {
        this.watch(agent.agentId, true);
      }),
      agents.onWillClose((agent) => {
        this.watches.get(agent.agentId)?.captureBeforeClose();
      }),
      agents.onDidClose((agent) => {
        this.close(agent.agentId, agent.agentId !== MAIN_AGENT_ID && this.isRegistered(agent.agentId));
      }),
      onDidPolicyChange(() => {
        this.refresh();
      }),
    ];
  }

  refresh(): void {
    for (const watch of this.watches.values()) watch.refresh();
  }

  agentIds(): readonly string[] {
    return [...this.watches.keys()];
  }

  snapshot(agentId: string): AgentFeedMessage[] {
    return this.watches.get(agentId)?.snapshot() ?? [];
  }

  dispose(): void {
    for (const watch of this.lifecycleWatches) watch.dispose();
    for (const watch of this.watches.values()) watch.dispose();
    this.watches.clear();
  }

  private watch(agentId: string, announce: boolean): void {
    if (this.watches.has(agentId)) return;
    const handle = this.agents.handleOf(agentId);
    if (handle === undefined) return;
    this.watches.set(
      agentId,
      new AgentWatch(
        this.sessionId,
        agentId,
        handle,
        this.send,
        this.contextIntervalMs,
        announce,
        this.logger,
      ),
    );
  }

  private close(agentId: string, unloaded = false): void {
    const watch = this.watches.get(agentId);
    if (watch === undefined) return;
    this.watches.delete(agentId);
    watch.close(unloaded);
  }
}

class AgentWatch implements IDisposable {
  private flushQueued = false;
  private disposed = false;
  private lastState: AgentState;
  private lastAgent?: string;
  private lastGoal?: string;
  private lastTodo?: string;
  private lastCron?: string;
  private lastQueue?: string;
  private readonly canceledPromptIds = new Set<string>();
  private lastContext?: string;
  private pendingContext?: ContextState;
  private contextTimer?: ReturnType<typeof setTimeout>;
  private staleTimer?: ReturnType<typeof setTimeout>;
  private readonly subscriptions: IDisposable[] = [];

  constructor(
    private readonly sessionId: string,
    private readonly agentId: string,
    private readonly handle: IAgentScopeHandle,
    private readonly send: AgentFeedSend,
    private readonly contextIntervalMs: number,
    announce: boolean,
    private readonly logger?: AgentFeedLogger,
  ) {
    this.lastState = readAgentState(handle, loopRunning(handle));
    const bus = optionalService(handle, IEventBus);
    if (bus !== undefined) {
      for (const type of TURN_EVENT_TYPES) {
        this.subscriptions.push(
          onCoreLoopEvent(bus, type, () => {
            this.schedule();
          }),
        );
      }
      this.subscriptions.push(
        onCoreLoopEvent(bus, 'prompt.canceled', (event) => {
          if (event.canceled) {
            this.canceledPromptIds.add(event.promptId);
            this.schedule();
          }
          if (event.startingTurnId === undefined) return;
          const loop = optionalService(this.handle, IAgentLoopService)?.loop;
          if (loop === undefined) return;
          void loop.waitForIdle().then(
            () => this.schedule(),
            () => this.schedule(),
          );
        }),
      );
      for (const type of STATE_EVENT_TYPES) {
        this.subscriptions.push(
          bus.subscribe(type, () => {
            this.schedule();
          }),
        );
      }
    }
    const todo = optionalService(handle, IAgentTodoService);
    if (todo !== undefined) {
      this.subscriptions.push(
        todo.onDidChange(() => {
          this.schedule();
        }),
      );
    }
    if (this.agentId === MAIN_AGENT_ID) {
      const cron = optionalService(handle, IAgentCronService);
      if (cron !== undefined) {
        this.subscriptions.push(
          cron.onDidChange(() => {
            this.schedule();
          }),
        );
      }
    }
    const loopService = optionalService(handle, IAgentLoopService);
    if (typeof loopService?.onDidChangeQueuedSteers === 'function') {
      this.subscriptions.push(
        loopService.onDidChangeQueuedSteers(() => {
          this.schedule();
        }),
      );
    }
    const loop = loopService?.loop;
    if (loop !== undefined && typeof loop.onDidChangeQueue === 'function') {
      this.subscriptions.push({
        dispose: loop.onDidChangeQueue(() => {
          this.schedule();
        }),
      });
    }
    if (announce) this.schedule();
    else this.prime();
  }

  snapshot(): AgentFeedMessage[] {
    const messages: AgentFeedMessage[] = [];
    try {
      messages.push(this.agentMessage());
      const context = this.tryReadContext('snapshot');
      if (context !== undefined) messages.push(this.contextMessage(context));
      if (this.agentId === MAIN_AGENT_ID) messages.push(this.goalMessage(readGoalState(this.handle)));
      messages.push(this.todoMessage());
      if (this.agentId === MAIN_AGENT_ID) messages.push(this.cronMessage());
      messages.push(this.queueMessage());
    } catch (error) {
      this.warnReadFailure('snapshot', error);
    }
    return messages;
  }

  dispose(): void {
    this.disposed = true;
    this.canceledPromptIds.clear();
    for (const subscription of this.subscriptions) subscription.dispose();
    this.subscriptions.length = 0;
    if (this.contextTimer !== undefined) clearTimeout(this.contextTimer);
    this.contextTimer = undefined;
    if (this.staleTimer !== undefined) clearTimeout(this.staleTimer);
    this.staleTimer = undefined;
  }

  captureBeforeClose(): void {
    if (this.disposed) return;
    this.lastState = readAgentState(this.handle, false);
  }

  refresh(): void {
    this.schedule();
  }

  close(unloaded = false): void {
    this.dispose();
    const { pending_compaction: _pendingCompaction, ...restState } = this.lastState;
    this.send(this.agentId, {
      type: 'agent',
      ...this.frameFields(),
      ...restState,
      status: unloaded ? 'idle' : 'ended',
      compacting: false,
      compacting_started_at: undefined,
    });
  }

  private schedule(): void {
    if (this.flushQueued || this.disposed) return;
    this.flushQueued = true;
    queueMicrotask(() => {
      this.flushQueued = false;
      if (this.disposed) return;
      try {
        this.flush();
      } catch (error) {
        this.warnReadFailure('flush', error);
      }
    });
  }

  private prime(): void {
    try {
      this.lastAgent = agentKey(this.agentMessage());
      if (this.agentId === MAIN_AGENT_ID) {
        this.lastGoal = goalKey(readGoalState(this.handle));
        this.lastCron = cronKey(this.cronMessage());
      }
      this.lastTodo = todoKey(this.todoMessage());
      this.lastQueue = queueKey(this.queueMessage());
      const context = this.tryReadContext('prime');
      this.lastContext = context === undefined ? undefined : JSON.stringify(context);
    } catch (error) {
      this.warnReadFailure('prime', error);
    }
  }

  private tryReadContext(stage: 'prime' | 'snapshot' | 'flush'): ContextState | undefined {
    try {
      return readContextState(this.handle);
    } catch (error) {
      this.lastContext = undefined;
      this.warnReadFailure(stage, error);
      return undefined;
    }
  }

  private warnReadFailure(stage: 'prime' | 'snapshot' | 'flush', error: unknown): void {
    this.logger?.warn(
      { sessionId: this.sessionId, agentId: this.agentId, stage, err: error },
      `agent state ${stage} failed`,
    );
  }

  private flush(): void {
    const agent = this.agentMessage();
    const nextAgent = agentKey(agent);
    if (nextAgent !== this.lastAgent) {
      this.lastAgent = nextAgent;
      this.send(this.agentId, agent);
    }

    if (this.agentId === MAIN_AGENT_ID) {
      const goal = readGoalState(this.handle);
      const nextGoal = goalKey(goal);
      if (nextGoal !== this.lastGoal) {
        this.lastGoal = nextGoal;
        this.send(this.agentId, this.goalMessage(goal));
      }
      const cron = this.cronMessage();
      const nextCron = cronKey(cron);
      if (nextCron !== this.lastCron) {
        this.lastCron = nextCron;
        this.send(this.agentId, cron);
      }
    }

    const todo = this.todoMessage();
    const nextTodo = todoKey(todo);
    if (nextTodo !== this.lastTodo) {
      this.lastTodo = nextTodo;
      this.send(this.agentId, todo);
    }

    const queue = this.queueMessage();
    const nextQueue = queueKey(queue);
    if (nextQueue !== this.lastQueue || this.canceledPromptIds.size > 0) {
      this.lastQueue = nextQueue;
      const canceledPromptIds = [...this.canceledPromptIds];
      this.canceledPromptIds.clear();
      this.send(this.agentId, {
        ...queue,
        ...(canceledPromptIds.length > 0 ? { canceled_prompt_ids: canceledPromptIds } : {}),
      });
    }

    const context = this.tryReadContext('flush');
    if (context === undefined) return;
    const nextContext = JSON.stringify(context);
    if (nextContext === this.lastContext) return;
    this.lastContext = nextContext;
    this.pendingContext = context;
    if (this.contextTimer !== undefined) return;
    this.contextTimer = setTimeout(() => {
      this.contextTimer = undefined;
      const pending = this.pendingContext;
      this.pendingContext = undefined;
      if (pending !== undefined && !this.disposed) {
        this.send(this.agentId, this.contextMessage(pending));
      }
    }, this.contextIntervalMs);
    this.contextTimer.unref?.();
  }

  private agentMessage(): AgentEventMessage {
    this.lastState = readAgentState(this.handle, loopRunning(this.handle));
    return {
      type: 'agent',
      ...this.frameFields(),
      ...this.lastState,
    };
  }

  private contextMessage(context: ContextState): ContextEventMessage {
    return { type: 'context', ...this.frameFields(), ...context };
  }

  private goalMessage(goal: GoalState | undefined): GoalEventMessage {
    return { type: 'goal', ...this.frameFields(), goal };
  }

  private todoMessage(): TodoEventMessage {
    return { type: 'todo', ...this.frameFields(), items: readTodoItems(this.handle) };
  }

  private cronNow(): number {
    const cron = optionalService(this.handle, IAgentCronService);
    return typeof cron?.now === 'function' ? cron.now() : Date.now();
  }

  private cronMessage(): CronEventMessage {
    const sampledAt = this.cronNow();
    const jobs = readCronJobs(this.handle, sampledAt);
    this.syncStaleTimer(jobs, sampledAt);
    return { type: 'cron', ...this.frameFields(), jobs };
  }

  private syncStaleTimer(jobs: readonly CronJobState[], sampledAt: number): void {
    if (this.staleTimer !== undefined) {
      clearTimeout(this.staleTimer);
      this.staleTimer = undefined;
    }
    if (this.disposed) return;
    let earliest: number | undefined;
    for (const job of jobs) {
      if (!job.recurring || job.stale) continue;
      const createdAt = Date.parse(job.created_at);
      if (!Number.isFinite(createdAt)) continue;
      const remaining = createdAt + CRON_STALE_THRESHOLD_MS - sampledAt;
      if (remaining <= 0) continue;
      if (earliest === undefined || remaining < earliest) earliest = remaining;
    }
    if (earliest === undefined) return;
    const elapsed = Math.max(0, this.cronNow() - sampledAt);
    const delay = Math.max(1, Math.min(earliest - elapsed + 1, 2_147_483_647));
    this.staleTimer = setTimeout(() => {
      this.staleTimer = undefined;
      this.schedule();
    }, delay);
    this.staleTimer.unref?.();
  }

  private queueMessage(): QueueEventMessage {
    return { type: 'queue', ...this.frameFields(), inputs: readQueueItems(this.handle) };
  }

  private frameFields(): { session_id: string; agent_id: string; event_created_at: string } {
    return {
      session_id: this.sessionId,
      agent_id: this.agentId,
      event_created_at: new Date().toISOString(),
    };
  }
}

function agentKey(message: AgentEventMessage): string {
  return JSON.stringify({ ...message, event_created_at: undefined });
}

function goalKey(goal: GoalState | undefined): string {
  return goal === undefined ? '' : JSON.stringify({ ...goal, wall_clock_ms: undefined });
}

function todoKey(message: TodoEventMessage): string {
  return JSON.stringify(message.items);
}

function cronKey(message: CronEventMessage): string {
  return JSON.stringify(message.jobs);
}

function queueKey(message: QueueEventMessage): string {
  return JSON.stringify(message.inputs);
}

function loopRunning(handle: IAgentScopeHandle): boolean {
  return optionalService(handle, IAgentLoopService)?.snapshot().state === 'running';
}

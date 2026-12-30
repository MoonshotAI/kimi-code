import type { TurnOutcome } from '@moonshot-ai/core/loop/index';

import { Disposable, DisposableStore, toDisposable, type IDisposable } from '#/_base/di/lifecycle';
import type { ServiceIdentifier } from '#/_base/di/instantiation';
import {
  type IAgentScopeHandle,
} from '#/_base/di/scope';
import { Emitter, type Event } from '#/_base/event';
import { defineState } from '#/state/state';
import { IEventBus } from '#/app/event/eventBus';
import { IEventDispatcher } from '#/state/eventDispatcher';
import { AgentLoopEvent } from '#/agent/loop/agentLoopEvent';
import { IAgentLoopService } from '#/agent/loop/loop';
import type { TurnEndReason } from '#/agent/loop/outcome';
import { IAgentToolExecutorService } from '#/agent/toolExecutor/toolExecutor';
import { ContextUndone } from '#/agent/undo/undoService';
import { TaskStarted, TaskTerminatedNotice } from '#/features/task/agent/taskOps';
import { IAgentFullCompactionService } from '#/features/compaction/fullCompaction';
import {
  CompactionCancelled,
  CompactionCompleted,
  CompactionScheduleChanged,
  CompactionStarted,
} from '#/features/compaction/compactionOps';
import { IAgentLifecycleService, MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import {
  INTERACTION_TAG_SESSION_ID,
  type Interaction,
} from '#/human/interaction/interaction';
import { interactions } from '#/human/interaction/facade';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { ISessionStateService } from '#/session/state/sessionState';

import {
  ISessionActivityView,
  type SessionActivityCause,
  type SessionActivityChangedEvent,
  type SessionActivityState,
  type SessionPendingInteraction,
  type SessionTurnOutcome,
} from './sessionActivity';

interface AgentWorkFold {
  turnActive: boolean;
  queueBusy: boolean;
  background: ReadonlySet<string>;
  compacting: boolean;
  lastTurnReason?: SessionTurnOutcome;
}

export const sessionActivityFoldsKey = defineState<Map<string, AgentWorkFold>>(
  'sessionActivity.folds',
  () => new Map(),
);
export const sessionActivityCurrentKey = defineState<SessionActivityState>('sessionActivity.current', () => ({
  busy: false,
  mainTurnActive: false,
  pendingInteraction: 'none',
  lastTurnReason: undefined,
}));

export class SessionActivityView extends Disposable implements ISessionActivityView {
  declare readonly _serviceBrand: undefined;

  private readonly _onDidChange = this._register(new Emitter<SessionActivityChangedEvent>());
  readonly onDidChange: Event<SessionActivityChangedEvent> = this._onDidChange.event;

  private readonly agentSubscriptions = new Map<string, IDisposable>();
  private readonly activeStepTurns = new Map<string, number>();
  private readonly promptOnlyTurnIds = new Map<string, Set<number>>();
  private activeAt = Date.now();

  constructor(
    @ISessionStateService private readonly states: ISessionStateService,
    @IAgentLifecycleService private readonly agents: IAgentLifecycleService,
    @ISessionContext private readonly ctx: ISessionContext,
  ) {
    super();
    if (!this.states.has(sessionActivityFoldsKey)) this.states.contributeState(sessionActivityFoldsKey);
    if (!this.states.has(sessionActivityCurrentKey)) this.states.contributeState(sessionActivityCurrentKey);
    for (const agent of this.agents.list()) {
      const handle = this.agents.handleOf(agent.agentId);
      if (handle !== undefined) this.attachAgent(handle);
    }
    this.current = this.aggregate();
    this._register(
      this.agents.onDidCreateScope(({ handle }) => {
        this.attachAgent(handle);
        this.recompute('agent_lifecycle');
      }),
    );
    this._register(
      this.agents.onDidClose((agent) => {
        this.agentSubscriptions.get(agent.agentId)?.dispose();
        this.agentSubscriptions.delete(agent.agentId);
        this.activeStepTurns.delete(agent.agentId);
        this.promptOnlyTurnIds.delete(agent.agentId);
        if (this.folds.delete(agent.agentId)) this.recompute('agent_lifecycle');
      }),
    );
    this._register(
      toDisposable(
        interactions.onDidChangePending(() => this.recompute('interaction')),
      ),
    );
    this._register(
      toDisposable(() => {
        for (const subscription of this.agentSubscriptions.values()) subscription.dispose();
        this.agentSubscriptions.clear();
      }),
    );
  }

  private get folds(): Map<string, AgentWorkFold> {
    return this.states.get(sessionActivityFoldsKey);
  }

  private get current(): SessionActivityState {
    return this.states.get(sessionActivityCurrentKey);
  }

  private set current(value: SessionActivityState) {
    this.states.set(sessionActivityCurrentKey, value);
  }

  state(): SessionActivityState {
    return this.current;
  }

  lastActiveAt(): number {
    return this.activeAt;
  }

  private attachAgent(handle: IAgentScopeHandle): void {
    if (this.folds.has(handle.id)) return;
    this.folds.set(handle.id, seedFold(handle));
    const bus = tryGet(handle, IEventBus);
    if (bus === undefined) return;
    const subscriptions = new DisposableStore();
    const coreLoop = tryGet(handle, IAgentLoopService)?.loop;
    if (coreLoop !== undefined && typeof coreLoop.onDidChangeQueue === 'function') {
      subscriptions.add({
        dispose: coreLoop.onDidChangeQueue(() => this.syncLoopWork(handle.id)),
      });
    }
    if (coreLoop !== undefined && typeof coreLoop.onDidChangeState === 'function') {
      subscriptions.add({
        dispose: coreLoop.onDidChangeState(() => this.syncLoopWork(handle.id)),
      });
    }
    const compaction = tryGet(handle, IAgentFullCompactionService);
    if (compaction !== undefined && typeof compaction.onDidChangePendingManual === 'function') {
      subscriptions.add(
        compaction.onDidChangePendingManual(() => this.syncCompacting(handle.id)),
      );
    }
    subscriptions.add(
      bus.subscribe(AgentLoopEvent, (envelope) => {
        const event = envelope.event;
        if (event.type === 'prompt.submitted' || event.type === 'prompt.notified') {
          this.syncLoopWork(handle.id);
          return;
        }
        if (event.type === 'prompt.canceled') {
          this.syncLoopWork(handle.id);
          return;
        }
        if (event.type === 'turn.starting') {
          this.syncLoopWork(handle.id);
          return;
        }
        if (event.type === 'turn.started') {
          if (event.promptOnly === true && event.startBlocked !== true) {
            let promptOnly = this.promptOnlyTurnIds.get(handle.id);
            if (promptOnly === undefined) {
              promptOnly = new Set();
              this.promptOnlyTurnIds.set(handle.id, promptOnly);
            }
            promptOnly.add(event.turnId);
          }
          this.syncLoopWork(handle.id);
          return;
        }
        if (event.type === 'message.appended') {
          if (
            event.blocked !== true &&
            (event.source === 'normal' || event.source === 'notify') &&
            this.promptOnlyTurnIds.get(handle.id)?.has(event.turnId) === true
          ) {
            this.markTurnStarted(handle.id, event.turnId);
          }
          return;
        }
        if (event.type === 'step.started') {
          this.markTurnStarted(handle.id, event.turnId);
          return;
        }
        if (event.type === 'turn.resumed') {
          this.markTurnStarted(handle.id, event.turnId);
          return;
        }
        if (event.type !== 'turn.ended') return;
        this.promptOnlyTurnIds.get(handle.id)?.delete(event.turnId);
        const hadActiveStep = this.activeStepTurns.get(handle.id) === event.turnId;
        if (hadActiveStep) this.activeStepTurns.delete(handle.id);
        const stillRunning = tryGet(handle, IAgentLoopService)?.loop?.state.status === 'running';
        this.patchFold(handle.id, (fold) => ({
          ...fold,
          ...this.readLoopWork(handle.id, stillRunning),
          lastTurnReason:
            handle.id === MAIN_AGENT_ID && hadActiveStep
              ? sessionOutcomeOf(event.outcome)
              : fold.lastTurnReason,
        }));
      }),
    );
    subscriptions.add(
      bus.subscribe(ContextUndone, () =>
        this.patchFold(handle.id, (fold) => ({ ...fold, lastTurnReason: recordedTurnReason(handle) })),
      ),
    );
    subscriptions.add(
      bus.subscribe(TaskStarted, (event) =>
        this.patchFold(handle.id, (fold) => ({
          ...fold,
          background: new Set(fold.background).add(event.info.taskId),
        })),
      ),
    );
    subscriptions.add(
      bus.subscribe(TaskTerminatedNotice, (event) =>
        this.patchFold(handle.id, (fold) => {
          if (!fold.background.has(event.info.taskId)) return fold;
          const background = new Set(fold.background);
          background.delete(event.info.taskId);
          return { ...fold, ...this.readLoopWork(handle.id, fold.turnActive), background };
        }),
      ),
    );
    const syncCompacting = (): void => this.syncCompacting(handle.id);
    subscriptions.add(bus.subscribe(CompactionStarted, syncCompacting));
    subscriptions.add(bus.subscribe(CompactionCompleted, syncCompacting));
    subscriptions.add(bus.subscribe(CompactionCancelled, syncCompacting));
    subscriptions.add(bus.subscribe(CompactionScheduleChanged, syncCompacting));
    const dispatcher = tryGet(handle, IEventDispatcher);
    if (dispatcher !== undefined) {
      subscriptions.add(
        dispatcher.afterRestore('sessionActivity', () => {
          this.folds.set(handle.id, seedFold(handle));
          this.recompute('agent_lifecycle');
        }),
      );
    }
    this.agentSubscriptions.set(handle.id, subscriptions);
  }

  private markTurnStarted(agentId: string, turnId: number): void {
    this.activeStepTurns.set(agentId, turnId);
    this.patchFold(agentId, (fold) => ({
      ...fold,
      ...this.readLoopWork(agentId, true),
      lastTurnReason: agentId === MAIN_AGENT_ID ? undefined : fold.lastTurnReason,
    }));
  }

  private syncLoopWork(agentId: string): void {
    this.patchFold(agentId, (fold) => ({ ...fold, ...this.readLoopWork(agentId, fold.turnActive) }));
  }

  private syncCompacting(agentId: string): void {
    const handle = this.agents.handleOf(agentId);
    if (handle === undefined) return;
    const compacting = readCompacting(handle);
    this.patchFold(agentId, (fold) => (fold.compacting === compacting ? fold : { ...fold, compacting }));
  }

  private readLoopWork(agentId: string, eventTurnActive: boolean): { turnActive: boolean; queueBusy: boolean } {
    const handle = this.agents.handleOf(agentId);
    if (handle === undefined) return { turnActive: eventTurnActive, queueBusy: false };
    const state = tryGet(handle, IAgentLoopService)?.loop?.state;
    if (state === undefined) return { turnActive: eventTurnActive, queueBusy: false };
    const turnActive = state.status === 'running' && eventTurnActive;
    const unannouncedTurn = state.turn !== undefined && !turnActive;
    const pendingNotify = !state.held && state.inbox.notify.length > 0;
    return {
      turnActive,
      queueBusy: state.inbox.normal.length > 0 || pendingNotify || unannouncedTurn,
    };
  }

  private patchFold(agentId: string, patch: (fold: AgentWorkFold) => AgentWorkFold): void {
    const previous = this.folds.get(agentId);
    if (previous === undefined) return;
    const next = patch(previous);
    if (
      previous.turnActive === next.turnActive &&
      previous.queueBusy === next.queueBusy &&
      previous.background === next.background &&
      previous.compacting === next.compacting &&
      previous.lastTurnReason === next.lastTurnReason
    ) {
      return;
    }
    this.folds.set(agentId, next);
    let cause: SessionActivityCause | undefined;
    if (!previous.turnActive && next.turnActive) cause = 'turn_started';
    else if (previous.turnActive && !next.turnActive) cause = 'turn_ended';
    else if (
      previous.queueBusy !== next.queueBusy ||
      previous.background.size !== next.background.size ||
      previous.compacting !== next.compacting
    ) {
      cause = 'background';
    }
    else if (agentId === MAIN_AGENT_ID && previous.lastTurnReason !== next.lastTurnReason) {
      cause = 'turn_ended';
    }
    if (cause !== undefined) this.recompute(cause);
  }

  private recompute(cause: SessionActivityCause): void {
    const next = this.aggregate();
    if (activityEquals(this.current, next)) return;
    this.current = next;
    this.activeAt = Date.now();
    this._onDidChange.fire({ state: next, cause });
  }

  private aggregate(): SessionActivityState {
    let busy = false;
    for (const fold of this.folds.values()) {
      if (fold.turnActive || fold.queueBusy || fold.background.size > 0 || fold.compacting) {
        busy = true;
        break;
      }
    }
    return {
      busy,
      mainTurnActive: this.folds.get(MAIN_AGENT_ID)?.turnActive ?? false,
      pendingInteraction: resolvePendingInteraction(
        interactions.findAll({
          resolved: false,
          tags: { [INTERACTION_TAG_SESSION_ID]: this.ctx.sessionId },
        }),
      ),
      lastTurnReason: this.folds.get(MAIN_AGENT_ID)?.lastTurnReason,
    };
  }
}

function tryGet<T>(handle: IAgentScopeHandle, id: ServiceIdentifier<T>): T | undefined {
  try {
    return handle.accessor.get(id);
  } catch {
    return undefined;
  }
}

function readCompacting(handle: IAgentScopeHandle): boolean {
  const compaction = tryGet(handle, IAgentFullCompactionService);
  if (compaction === undefined) return false;
  return compaction.compacting !== null || (compaction.pendingManual ?? null) !== null;
}

function recordedTurnReason(handle: IAgentScopeHandle): SessionTurnOutcome | undefined {
  if (handle.id !== MAIN_AGENT_ID) return undefined;
  const loop = tryGet(handle, IAgentLoopService);
  if (loop === undefined) return undefined;
  const lastEnded = loop.lastRecordedTurnOutcome();
  return lastEnded === undefined ? undefined : mapTurnReason(lastEnded.reason);
}

function seedFold(handle: IAgentScopeHandle): AgentWorkFold {
  const loop = tryGet(handle, IAgentLoopService);
  const toolExecutor = tryGet(handle, IAgentToolExecutorService);
  const loopState = loop?.loop?.state;
  return {
    turnActive: false,
    queueBusy:
      loopState !== undefined &&
      (loopState.inbox.normal.length > 0 ||
        (!loopState.held && loopState.inbox.notify.length > 0) ||
        loopState.status === 'running'),
    background: new Set(toolExecutor?.handlers().flatMap((handler) =>
      handler.snapshot().fields.task === undefined ? [] : [handler.taskId]
    ) ?? []),
    compacting: readCompacting(handle),
    lastTurnReason:
      loop?.snapshot().state === 'running' ? undefined : recordedTurnReason(handle),
  };
}

function sessionOutcomeOf(outcome: TurnOutcome): SessionTurnOutcome {
  switch (outcome.type) {
    case 'done':
      return 'completed';
    case 'aborted':
      return 'cancelled';
    case 'failed':
    case 'blocked':
      return 'failed';
  }
}

function resolvePendingInteraction(pending: readonly Interaction[]): SessionPendingInteraction {
  if (pending.some((interaction) => interaction.kind === 'approval')) return 'approval';
  if (pending.some((interaction) => interaction.kind === 'question')) return 'question';
  return 'none';
}

function activityEquals(a: SessionActivityState, b: SessionActivityState): boolean {
  return (
    a.busy === b.busy &&
    a.mainTurnActive === b.mainTurnActive &&
    a.pendingInteraction === b.pendingInteraction &&
    a.lastTurnReason === b.lastTurnReason
  );
}

function mapTurnReason(reason: TurnEndReason): SessionTurnOutcome {
  switch (reason) {
    case 'completed':
      return 'completed';
    case 'cancelled':
      return 'cancelled';
    case 'failed':
    case 'blocked':
      return 'failed';
  }
}

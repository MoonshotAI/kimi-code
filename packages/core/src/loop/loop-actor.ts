import { createActor, type Actor, type ActorControl } from '#/actor/index';
import type { Message, PromptOrigin, ToolCall, ToolDescription, UserMessage,
} from '#/llm/message';
import { createPolicyRegistry, type PolicyRegistry } from '#/llm/policy/registry';
import { parseToolCallArguments } from '#/tool/args';
import { isToolDetachAck } from '#/tool/tool-executor';
import type { ToolExecutionResponse, ToolExecutionSnapshot, ToolHandlerEvent, ToolResult } from '#/tool/types';
import { isUserCancellation, onAbort } from '#/utils/abort';
import type { WaitOpts } from '#/utils/wait';
import type { CreateLoopOptions, Loop, LoopToolExecutor } from './create-loop';
import type { LoopInput, UnfinishedTurn } from './contract/command';
import type { ContextCheckpoint, LoopAck, LoopEmitted, ToolStartPrepared, TurnContinuation } from './contract/emitted';
import type { LoopGate, LoopHold, LoopHoldKind, QuiesceAndCloseOptions } from './contract/hold';
import type { HookPoint, LoopHooks } from './contract/hook';
import type { Inbox, QueuedItem, RemindMessage } from './contract/inbox';
import {
  CLOSED,
  CRASHED,
  STEERED,
  type AsyncToolOutcome,
  type RawToolOutcome,
  type StepOutcome,
  type ToolCallOutcome,
  type TurnOutcome,
} from './contract/outcome';
import type { LoopProfile } from './contract/profile';
import { isMessage, isObject } from './guards';
import {
  hookFailedEvent,
  hookFailureReports,
  runtimeFailure,
  type HookFailureReport,
} from '#/hook/loop/failure';
import {
  runTurnStarting,
  type TurnStartingRun,
} from '#/hook/loop/run';
import type { FullLoopLlmRequester, LoopLlmRunObserver, LoopRequestRuntime } from './request';
import { createRawLoopRequester } from './requester';
import { loopProjection, type LoopRecord, type LoopRecordState } from './record';
import {
  canContinue,
  isResumable,
  normalizeUserMessage,
  trailingCalls,
  type LoopState,
  type LoopTurn,
} from './state';
import type { LiveTool } from './live';
import {
  abortedToolOutcome,
  blockedToolOutcome,
  completionMessage,
  rawToolOutcome,
  resolveCompletionMessage,
  settledToolIsError,
  toolOutcomeMessage,
  type ToolCompletionFactory,
  type ToolResultFields,
} from './tool/outcome';
import { createWaitForTasks, type WaitForTasks } from './tool/tasks';
import {
  createTurn,
  createTurnHookRegistry,
  type Turn,
  type TurnEnding,
  type TurnHookContext,
  type TurnInput,
  type TurnMessage,
  type TurnRuntime,
  type TurnState,
  type TurnToolBatch,
  type TurnToolBatchResult,
  type TurnToolCallResult,
} from './turn';

type LoopCommand =
  | { type: 'input.run_turn'; message: UserMessage }
  | { type: 'input.submit'; message: UserMessage }
  | { type: 'input.cancel'; promptId: string }
  | { type: 'input.move_queued'; promptId: string; beforePromptId?: string }
  | { type: 'input.steer'; promptIds: readonly string[] }
  | { type: 'input.notify'; message: UserMessage }
  | { type: 'input.remind'; message: RemindMessage }
  | { type: 'input.abort_tool'; toolCallId: string }
  | { type: 'input.detach_tool'; toolCallId: string }
  | { type: 'input.set_context'; messages: Message[]; checkpoint?: ContextCheckpoint }
  | { type: 'input.set_system_prompt'; systemPrompt: string }
  | { type: 'input.set_tools'; tools: ToolDescription[] };

interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
  reject(error: unknown): void;
}

function deferred<T>(): Deferred<T> {
  let resolve: (value: T) => void = () => undefined;
  let reject: (error: unknown) => void = () => undefined;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

function isStepBoundaryPoint(point: HookPoint): boolean {
  return point === 'step.starting' || point === 'step.stopping' || point === 'step.continuing';
}

function toolReady(snapshot: ToolExecutionSnapshot<ToolResultFields>): boolean {
  return snapshot.phase === 'execute' ||
    snapshot.status === 'success' ||
    snapshot.status === 'failed' ||
    snapshot.status === 'aborted';
}

function fallbackToolArgs(toolCall: ToolCall): unknown {
  if (toolCall.argumentsError !== undefined) return undefined;
  const parsed = parseToolCallArguments(toolCall.arguments);
  return parsed.parseFailed ? undefined : parsed.data;
}

function toolOutcomeOf(slot: LiveTool): ToolCallOutcome {
  const result = slot.result!;
  const outcome = result.outcome;
  const message = toolOutcomeMessage(slot.toolCall, result, {
    isError: settledToolIsError(slot.handler.snapshot()),
  });
  const stop = {
    ...(result.stopTurn === true ? { stopTurn: true as const } : {}),
    ...(result.stopTurnReason === undefined ? {} : { stopTurnReason: result.stopTurnReason }),
  };
  switch (outcome.type) {
    case 'success':
      return { type: 'succeeded', message, ...stop };
    case 'aborted':
      return { type: 'aborted', message, reason: outcome.error.data ?? outcome.error.reason, ...stop };
    default:
      return { type: 'failed', message, error: outcome.error, ...stop };
  }
}

function asyncOutcomeOf(slot: LiveTool): AsyncToolOutcome {
  const outcome = slot.result!.outcome;
  if (outcome.type === 'success') return { type: 'succeeded' };
  if (outcome.type === 'aborted') {
    return { type: 'aborted', reason: outcome.error.data ?? outcome.error.reason };
  }
  return { type: 'failed', error: outcome.error.data ?? outcome.error.reason };
}

interface OutboxEntry {
  readonly message: UserMessage;
  readonly steer: boolean;
}

class LoopMailbox {
  private normal: UserMessage[];
  private outbox: OutboxEntry[];
  private reminders: RemindMessage[];

  constructor(
    input: LoopInput['inbox'],
    private readonly emit: (event: LoopEmitted) => void,
    private readonly onQueueChange: () => void,
  ) {
    this.normal = [...(input?.normal ?? [])];
    this.outbox = (input?.notify ?? []).map((message) => ({ message, steer: false }));
    this.reminders = [...(input?.remind ?? [])];
  }

  get snapshot(): Inbox {
    return {
      normal: [...this.normal],
      notify: this.outbox.map((entry) => entry.message),
      remind: [...this.reminders],
    };
  }

  get hasTrigger(): boolean {
    return this.normal.length > 0 || this.outbox.length > 0;
  }

  get hasNormal(): boolean {
    return this.normal.length > 0;
  }

  get hasNotify(): boolean {
    return this.outbox.length > 0;
  }

  get hasReminders(): boolean {
    return this.reminders.length > 0;
  }

  submit(message: UserMessage): LoopAck<'prompt.submitted'> {
    this.normal.push(message);
    this.onQueueChange();
    const ack: LoopAck<'prompt.submitted'> = { type: 'prompt.submitted', message };
    this.emit(ack);
    return ack;
  }

  move(promptId: string, beforePromptId?: string): boolean {
    const from = this.normal.findIndex((message) => message.attributes?.promptId === promptId);
    if (from < 0) return false;
    if (beforePromptId !== undefined && beforePromptId !== promptId) {
      if (!this.normal.some((message) => message.attributes?.promptId === beforePromptId)) return false;
    }
    if (beforePromptId === promptId) return true;
    const [entry] = this.normal.splice(from, 1);
    const to = beforePromptId === undefined
      ? this.normal.length
      : this.normal.findIndex((message) => message.attributes?.promptId === beforePromptId);
    this.normal.splice(to, 0, entry!);
    this.onQueueChange();
    return true;
  }

  notify(message: UserMessage): LoopAck<'prompt.notified'> {
    return this.pushOutbox(message, false);
  }

  sendNow(message: UserMessage): LoopAck<'prompt.notified'> {
    return this.pushOutbox(message, true);
  }

  private pushOutbox(message: UserMessage, steer: boolean): LoopAck<'prompt.notified'> {
    this.outbox.push({ message, steer });
    const ack: LoopAck<'prompt.notified'> = { type: 'prompt.notified', message };
    this.emit(ack);
    return ack;
  }

  remind(messages: readonly RemindMessage[]): LoopAck<'prompt.reminded'> | undefined {
    this.reminders.push(...messages);
    let ack: LoopAck<'prompt.reminded'> | undefined;
    for (const message of messages) {
      ack = { type: 'prompt.reminded', message };
      this.emit(ack);
    }
    return ack;
  }

  steer(promptIds: readonly string[]): LoopAck<'prompt.steered'> {
    const wanted = new Set(promptIds);
    const messages = this.normal.filter(
      (message) => message.attributes?.promptId !== undefined && wanted.has(message.attributes.promptId),
    );
    const ids = messages.map((message) => message.attributes!.promptId!);
    if (messages.length === 0) {
      const ack: LoopAck<'prompt.steered'> = { type: 'prompt.steered', promptIds: ids };
      this.emit(ack);
      return ack;
    }
    const moved = new Set(messages);
    this.normal = this.normal.filter((message) => !moved.has(message));
    this.outbox.push(...messages.map((message) => ({ message, steer: true })));
    this.onQueueChange();
    const ack: LoopAck<'prompt.steered'> = { type: 'prompt.steered', promptIds: ids, messages };
    this.emit(ack);
    return ack;
  }

  cancel(promptId: string): LoopAck<'prompt.canceled'> {
    const normal = this.normal.filter((message) => message.attributes?.promptId !== promptId);
    const outbox = this.outbox.filter((entry) => entry.message.attributes?.promptId !== promptId);
    const removedNormal = normal.length !== this.normal.length;
    const canceled = removedNormal || outbox.length !== this.outbox.length;
    if (removedNormal) {
      this.normal = normal;
      this.onQueueChange();
    }
    this.outbox = outbox;
    const ack: LoopAck<'prompt.canceled'> = {
      type: 'prompt.canceled',
      promptId,
      canceled,
    };
    this.emit(ack);
    return ack;
  }

  queue(messages: readonly UserMessage[]): void {
    this.outbox.push(...messages.map((message) => ({ message, steer: false })));
  }

  cancelAll(): void {
    const promptIds = new Set<string>();
    for (const message of [...this.normal, ...this.outbox.map((entry) => entry.message)]) {
      const promptId = message.attributes?.promptId;
      if (typeof promptId === 'string') promptIds.add(promptId);
    }
    this.clearTriggers();
    for (const promptId of promptIds) {
      this.emit({ type: 'prompt.canceled', promptId, canceled: true });
    }
  }

  clearTriggers(): void {
    if (this.normal.length > 0) {
      this.normal = [];
      this.onQueueChange();
    }
    this.outbox = [];
  }

  restore(pending: readonly QueuedItem[]): void {
    const restored: Inbox = { normal: [], notify: [], remind: [] };
    for (const item of pending) {
      if (item.kind === 'remind') restored.remind.push(item.message);
      else restored[item.kind].push(item.message);
    }
    if (restored.normal.length > 0) {
      this.normal = [...restored.normal, ...this.normal];
      this.onQueueChange();
    }
    this.outbox = [...restored.notify.map((message) => ({ message, steer: false })), ...this.outbox];
    this.reminders = [...restored.remind, ...this.reminders];
  }

  take(id: number, isolateNormal = false): TurnInput | undefined {
    if (this.outbox.some((entry) => entry.steer)) return this.takeOutbox(id);
    const normalHead = this.normal[0];
    if (normalHead !== undefined) {
      this.normal = this.normal.slice(1);
      this.onQueueChange();
      return this.promptTurn(id, 'normal', normalHead, this.outbox.map((entry) => entry.message), isolateNormal);
    }
    if (this.outbox.length === 0) return undefined;
    return this.takeOutbox(id);
  }

  private takeOutbox(id: number): TurnInput {
    const [head, ...rest] = this.outbox;
    this.outbox = rest;
    return this.promptTurn(id, 'notify', head!.message, rest.map((entry) => entry.message), false);
  }

  private promptTurn(
    id: number,
    trigger: 'normal' | 'notify',
    head: UserMessage,
    remainingNotify: readonly UserMessage[],
    isolateNormal: boolean,
  ): TurnInput {
    const promptOnly =
      head.attributes?.promptOnly === true ||
      (!isolateNormal && remainingNotify.some((entry) => entry.attributes?.promptOnly !== true));
    const reminders = promptOnly ? [] : this.drainReminders();
    const pending: QueuedItem[] = [
      { kind: trigger, message: head },
      ...reminders.map((message) => ({ kind: 'remind' as const, message })),
    ];
    return {
      id,
      kind: 'prompt',
      trigger,
      initialPending: pending,
      promptOnly,
      bypassMaxSteps: pending.some((item) => item.kind !== 'remind' && item.message.attributes?.bypassMaxSteps === true),
      step: 0,
    };
  }

  drainReminders(): RemindMessage[] {
    const messages = this.reminders;
    this.reminders = [];
    return messages;
  }
}

type LoopActorState =
  | { readonly status: 'idle'; readonly pendingContinue?: { readonly force: boolean } }
  | {
      readonly status: 'running';
      readonly machine: Turn;
      pending: TurnMessage[];
      starting: boolean;
      announced: boolean;
      startBlocked: boolean;
      inputsAppended: boolean;
      stepStarted: boolean;
      opening?: UserMessage;
      readonly openingOrigin?: PromptOrigin;
      ownedPromptIds: string[];
      cancelledPromptIds: string[];
      readonly completion?: Deferred<TurnOutcome>;
      abortListener?: Disposable;
      continueAfterAbort?: boolean;
    }
  | { readonly status: 'resetting' };

type RunningTurn = Extract<LoopActorState, { status: 'running' }>;
type LoopControl = ActorControl<LoopActorState, LoopEmitted>;

function toQueuedItem(item: TurnMessage): QueuedItem {
  if (item.kind === 'remind') return { kind: 'remind', message: item.message };
  return { kind: item.kind, message: item.message };
}

function promptIdOf(item: TurnMessage): string | undefined {
  return item.kind === 'remind' ? undefined : item.message.attributes?.promptId;
}

const DEFAULT_QUIESCE_CLOSE_TIMEOUT_MS = 3_000;

function turnOf(state: LoopActorState): RunningTurn | undefined {
  return state.status === 'running' ? state : undefined;
}

interface ActiveToolBatch extends TurnToolBatch {
  readonly results: (TurnToolCallResult | undefined)[];
  failure?: unknown;
  resolve(result: TurnToolBatchResult): void;
}

class LoopActor implements Loop {
  readonly executor: LoopToolExecutor;
  readonly policy: PolicyRegistry;
  readonly waitForTasks: WaitForTasks;
  readonly requester: FullLoopLlmRequester;

  private readonly hook: Partial<LoopHooks>;
  private readonly turnHooks = createTurnHookRegistry();
  private readonly turnRuntime: TurnRuntime;
  private readonly projection = loopProjection();
  private readonly actor: Actor<LoopActorState, LoopEmitted>;
  private mailbox: LoopMailbox;
  private lastTurn: LoopTurn | undefined;
  private readonly toolContext?: CreateLoopOptions['toolContext'];
  private readonly llmObserver?: LoopLlmRunObserver;
  private readonly completionFactory?: CreateLoopOptions['completionMessage'];
  private readonly shouldQueueTaskNotification?: CreateLoopOptions['shouldQueueTaskNotification'];
  private readonly abortGraceMs: number;
  private held = true;
  private durable: LoopRecordState;
  private readonly tools = new Map<string, LiveTool>();
  private toolBatch: ActiveToolBatch | undefined;
  private completedToolBatch: { readonly turnId: number; readonly step: number; readonly result: TurnToolBatchResult } | undefined;
  private requesterTemplate: FullLoopLlmRequester | undefined;
  private revision = 0;
  private seq = 0;
  private readonly completionWaiters = new Set<() => void>();
  private readonly detachedCloseWaiters = new Set<() => void>();
  private closeFailure: { readonly error: unknown } | undefined;
  private completionHandoff = false;
  private activeHold: LoopHold | undefined;
  private readonly gates = new Set<LoopGate>();
  private quiescingForClose = false;
  private quiesceAndClosePromise: Promise<void> | undefined;
  private parkedNormal = false;
  private readonly queueListeners = new Set<() => void>();
  private queueChangeScheduled = false;
  private readonly stateListeners = new Set<() => void>();
  private stateChangeScheduled = false;

  constructor(options: CreateLoopOptions) {
    const input = options.input ?? {};
    const invalid = inputError(input);
    if (invalid !== undefined) throw new TypeError(invalid);
    this.revision = input.historyRevision ?? 0;
    const unfinished = input.unfinished;
    const profile = input.profile ?? {};
    this.durable = {
      ...this.projection.initial(),
      profile: cloneProfile(profile),
      messages: [...(input.messages ?? [])],
      nextTurnId: Math.max(input.nextTurnId ?? 0, unfinished === undefined ? 0 : unfinished.turnId + 1),
      ...(unfinished === undefined ? {} : { unfinished: { ...unfinished } }),
    };
    this.mailbox = new LoopMailbox(input.inbox, (event) => this.recordMailboxEvent(event), () => this.scheduleQueueChanged());
    this.requesterTemplate = options.requester;
    this.executor = options.executor;
    this.toolContext = options.toolContext;
    this.llmObserver = options.llmObserver;
    this.completionFactory = options.completionMessage;
    this.shouldQueueTaskNotification = options.shouldQueueTaskNotification;
    this.abortGraceMs = options.abortGraceMs ?? 2_500;
    this.hook = options.hook ?? {};
    this.policy = createPolicyRegistry();
    this.requester = createRawLoopRequester(
      () => {
        const base = this.requesterTemplate;
        if (base === undefined) throw new Error('loop has no full core requester');
        return base;
      },
      () => this.durable.messages,
      () => this.durable.profile,
      () => this.policy.asPolicy(),
      () => this.llmObserver,
    );
    this.waitForTasks = createWaitForTasks(() =>
      Array.from(this.tools.values()).filter((slot) => slot.detached && !slot.done),
    );
    this.actor = createActor<LoopActorState, LoopEmitted>({
      initial: { status: 'idle' },
      onListenerError: options.onListenerError,
      onEmit: (event) => {
        this.durable = this.projection.reduce(this.durable, {
          seq: this.seq,
          time: 0,
          event: event as LoopRecord,
        });
        this.seq += 1;
        if (event.type === 'context.settled') this.revision += 1;
      },
      onSchedule: (ctrl) => {
        if (ctrl.state.status !== 'idle' || this.hasPendingCompletions || !this.schedulingAllowed()) return;
        if (ctrl.state.pendingContinue !== undefined) {
          const { force } = ctrl.state.pendingContinue;
          ctrl.setState({ status: 'idle' });
          this.continueTurn(ctrl, force);
          return;
        }
        this.schedule(ctrl);
      },
      onClose: (ctrl) => this.closeRuntime(ctrl),
      isIdle: (state) => state.status === 'idle' && !this.hasPendingCompletions && !this.canSchedule(state),
    });
    this.turnHooks.registerTurnHooks({
      starting: (event, ctx) => this.actor.act(() => this.ownerStarting(event, ctx)),
      requesting: (event, ctx) => this.actor.act(() => this.ownerRequesting(event, ctx)),
      continuing: (event, ctx) => this.actor.act(() => this.ownerContinuing(event, ctx)),
      ending: (event, ctx) => this.actor.act(() => this.ownerEnding(event, ctx)),
    });
    const rootSignal = this.actor.act((ctrl) => ctrl.rootSignal);
    this.turnRuntime = {
      requester: () => this.requesterTemplate,
      llmObserver: this.llmObserver,
      policy: this.policy,
      executeBatch: (batch) => this.actor.act(() => this.executeToolBatch(batch)),
      abortBatch: (batch, reason, options) => this.actor.act(() => this.abortToolBatch(batch, reason, options)),
      hooks: this.turnHooks.hook,
      extensions: this.hook,
      read: () => ({ messages: this.durable.messages, profile: this.durable.profile }),
      emit: (event) => {
        const live = this.turn;
        if (live !== undefined && 'turnId' in event && live.machine.id === event.turnId) {
          if (event.type === 'message.appended' && (event.source === 'normal' || event.source === 'notify')) {
            if (event.blocked !== true) live.inputsAppended = true;
            if (event.message.role === 'user') {
              if (
                event.blocked !== true &&
                (live.opening === undefined ||
                  (event.promptId !== undefined && live.opening.attributes?.promptId === event.promptId))
              ) {
                live.opening = event.message;
              }
              if (event.promptId !== undefined && !live.ownedPromptIds.includes(event.promptId)) {
                live.ownedPromptIds.push(event.promptId);
              }
            }
          } else if (event.type === 'step.started') {
            live.stepStarted = true;
          } else if (event.type === 'turn.ended') {
            const stateOutcome = live.machine.state.outcome;
            const outcome: TurnOutcome = event.outcome.type !== 'aborted' && stateOutcome?.type === 'aborted'
              ? stateOutcome
              : event.outcome;
            if (!live.announced) {
              this.announceTurn(live, live.cancelledPromptIds.length > 0 ? live.cancelledPromptIds : undefined);
            }
            if (this.open() && live.pending.length > 0 && !live.startBlocked) {
              this.releasePromptOwnership(live, live.pending, []);
            }
            const continuation = this.postTurnContinuation(live, outcome);
            this.lastTurn = this.turnSnapshot(live);
            this.record({
              ...event,
              outcome,
              promptIds: [...live.ownedPromptIds],
              ...(continuation === undefined ? {} : { continuation }),
            });
            this.finishTurn(live, outcome);
            return;
          }
        }
        this.record(event);
      },
      transition: (run) => this.transition(run),
      report: (point, event, reports, notify) => {
        if (this.turn?.machine.id === event.turnId) this.report(point, this.turn, event.step, reports, notify);
      },
      peekInput: (turnId) => {
        const turn = this.turn;
        if (turn?.machine.id !== turnId) return undefined;
        return turn.pending[0];
      },
      queueInput: (turnId, items, at) => {
        const turn = this.turn;
        if (turn?.machine.id !== turnId || items.length === 0) return;
        turn.pending = at === 'head' ? [...items, ...turn.pending] : [...turn.pending, ...items];
      },
      committed: (turnId, item) => {
        const turn = this.turn;
        if (turn?.machine.id !== turnId) return;
        turn.pending = turn.pending.filter((pending) => pending !== item);
      },
      signal: rootSignal,
      abortGraceMs: this.abortGraceMs,
    };
  }

  private get turn(): RunningTurn | undefined {
    return turnOf(this.actor.state);
  }

  private get phase(): 'idle' | 'running' | 'closed' {
    if (this.actor.closing || this.actor.closed) return 'closed';
    return this.actor.state.status === 'running' ? 'running' : 'idle';
  }

  private get resetting(): boolean {
    return this.actor.state.status === 'resetting';
  }

  private recordMailboxEvent(event: LoopEmitted): void {
    if (event.type === 'prompt.steered') {
      const activeTurnId = this.turn !== undefined && !this.turn.starting ? this.turn.machine.id : undefined;
      this.record(activeTurnId === undefined ? event : { ...event, activeTurnId });
      return;
    }
    this.record(event);
  }

  private turnSnapshot(turn: RunningTurn): LoopTurn {
    const state = turn.machine.state;
    const startBlocked = turn.startBlocked;
    const gatePassed = !turn.starting && !startBlocked && (
      state.kind === 'resume' || turn.inputsAppended || turn.stepStarted || state.promptOnly
    );
    const opening = turn.opening;
    const promptIds = [...turn.ownedPromptIds];
    const headPromptId = opening?.attributes?.promptId ?? promptIds[0];
    const origin: PromptOrigin | undefined = opening?.attributes?.origin;
    return {
      id: state.id,
      kind: state.kind,
      trigger: state.trigger,
      step: state.step,
      bypassMaxSteps: state.bypassMaxSteps,
      promptOnly: state.promptOnly,
      pending: turn.pending.map(toQueuedItem),
      starting: turn.starting,
      startBlocked,
      gatePassed,
      promptIds,
      ...(headPromptId === undefined ? {} : { headPromptId }),
      ...(origin === undefined ? {} : { origin }),
      ...(opening === undefined ? {} : { message: opening }),
    };
  }

  get state(): LoopState {
    const { profile, messages, nextTurnId, unfinished, danglingToolCallIds } = this.durable;
    const live = this.turn;
    const current: LoopTurn | undefined = live !== undefined
      ? this.turnSnapshot(live)
      : unfinished === undefined ? undefined : {
          id: unfinished.turnId,
          kind: 'resume',
          trigger: unfinished.trigger,
          step: unfinished.step,
          bypassMaxSteps: false,
          promptOnly: false,
          pending: [],
          starting: false,
          startBlocked: false,
          gatePassed: false,
          promptIds: [],
        };
    return {
      status: this.phase === 'running' ? 'running' : unfinished !== undefined ? 'interrupted' : 'idle',
      held: this.held,
      ...(this.lastTurn === undefined ? {} : { lastTurn: this.lastTurn }),
      resetting: this.resetting,
      hold: this.activeHold?.kind,
      gated: this.gates.size > 0,
      quiescing: this.quiescingForClose,
      hasPendingWork: this.hasPendingWork(this.actor.state),
      inbox: this.mailbox.snapshot,
      profile,
      messages,
      nextTurnId,
      danglingToolCallIds,
      completionPending: this.hasPendingCompletions,
      calls: Array.from(this.tools.values(), (slot) => ({
        toolCall: slot.toolCall,
        turnId: slot.turnId,
        detached: slot.detached,
      })),
      ...(current === undefined ? {} : { turn: current }),
    };
  }

  get historyRevision(): number {
    return this.revision;
  }

  get baseRequester(): FullLoopLlmRequester | undefined {
    return this.requesterTemplate;
  }

  operation<T>(create: (runtime: LoopRequestRuntime) => T): T {
    return create({
      historyRevision: () => this.revision,
    });
  }

  private open(): boolean {
    return this.phase !== 'closed';
  }

  private check(command: LoopCommand): void {
    const reason = commandError(command);
    if (reason !== undefined) throw new TypeError(reason);
  }

  private record<E extends LoopEmitted>(event: E): E {
    if (this.actor.closed) return event;
    return this.actor.act((ctrl) => ctrl.emit(event));
  }

  private transition<T>(run: () => T): T {
    return this.actor.act(() => run());
  }

  private postTurnContinuation(turn: RunningTurn, outcome: TurnOutcome): TurnContinuation | undefined {
    const held = outcome.type === 'aborted' && turn.continueAfterAbort === true ? false : this.held;
    return this.resolveContinuation(held, turn);
  }

  private resolveContinuation(held: boolean, turn?: RunningTurn): TurnContinuation | undefined {
    if (!this.open()) return undefined;
    if (this.hasFollowUpTurn(held, turn)) return 'turn';
    return this.hasActiveBackgroundTasks ? 'background' : 'none';
  }

  private hasFollowUpTurn(held: boolean, turn?: RunningTurn): boolean {
    if (!held && (this.mailbox.hasTrigger || (!this.quiescingForClose && turn?.pending.some((item) => item.kind !== 'remind') === true))) return true;
    for (const slot of this.tools.values()) {
      if (slot.completionPending === true && (this.shouldQueueTaskNotification?.(slot.handler.taskId) ?? true)) {
        return true;
      }
    }
    return false;
  }

  private get hasPendingCompletions(): boolean {
    for (const slot of this.tools.values()) {
      if (slot.completionPending === true) return true;
    }
    return false;
  }

  private get hasActiveBackgroundTasks(): boolean {
    for (const slot of this.tools.values()) {
      if (slot.detached && !slot.done) return true;
    }
    return false;
  }

  private get hasDetachedTools(): boolean {
    for (const slot of this.tools.values()) {
      if (slot.detached) return true;
    }
    return false;
  }

  private schedulingAllowed(): boolean {
    return this.activeHold?.kind !== 'quiescence' && this.gates.size === 0 && !this.quiescingForClose;
  }

  private hasPendingWork(state: LoopActorState): boolean {
    if (!this.open()) return false;
    if (state.status !== 'idle' || state.pendingContinue !== undefined) return true;
    if (this.durable.unfinished !== undefined || this.hasPendingCompletions || this.completionHandoff) return true;
    if (this.mailbox.hasTrigger) return true;
    return !this.held && this.mailbox.hasReminders;
  }

  private canSchedule(state: LoopActorState): boolean {
    return (
      this.open() &&
      state.status === 'idle' &&
      state.pendingContinue === undefined &&
      this.schedulingAllowed() &&
      !this.held &&
      !this.hasPendingCompletions &&
      (this.mailbox.hasTrigger || this.mailbox.hasReminders)
    );
  }

  private schedule(ctrl: LoopControl): boolean {
    if (!this.canSchedule(ctrl.state)) return false;
    const isolateNormal = this.parkedNormal && this.mailbox.hasNormal;
    this.parkedNormal = false;
    const next = this.mailbox.hasTrigger ? this.mailbox.take(this.durable.nextTurnId, isolateNormal) : undefined;
    this.closeUnfinished(next !== undefined);
    if (next === undefined) {
      this.flushReminders();
      return true;
    }
    this.activate(ctrl, next);
    return true;
  }

  private activate(
    ctrl: LoopControl,
    input: TurnInput,
    completion?: Deferred<TurnOutcome>,
  ): RunningTurn | undefined {
    if (ctrl.state.status !== 'idle' || this.turn !== undefined) return undefined;
    const isResume = input.kind === 'resume';
    const opening = isResume
      ? input.trigger === 'continue'
        ? undefined
        : this.durable.messages.findLast(
            (message): message is UserMessage => message.role === 'user' && message.attributes?.promptId !== undefined,
          )
      : input.kind === 'continue'
        ? undefined
        : (input.initialPending.find((item) => item.kind !== 'remind')?.message as UserMessage | undefined);
    const ownedPromptIds = isResume
      ? (opening?.attributes?.promptId === undefined ? [] : [opening.attributes.promptId])
      : input.initialPending.flatMap((item) => {
          const id = promptIdOf(item);
          return id === undefined ? [] : [id];
        });
    const machine = createTurn(input, this.turnRuntime);
    const turn: RunningTurn = {
      status: 'running',
      machine,
      pending: [...input.initialPending],
      starting: !isResume,
      announced: isResume,
      startBlocked: false,
      inputsAppended: false,
      stepStarted: false,
      ...(opening === undefined ? {} : { opening }),
      ...(opening?.attributes?.origin === undefined ? {} : { openingOrigin: opening.attributes.origin }),
      ownedPromptIds,
      cancelledPromptIds: [],
      completion,
    };
    this.held = false;
    ctrl.setState(turn);
    this.scheduleStateChanged();
    const origin = turn.openingOrigin;
    if (isResume) {
      this.record({
        type: 'turn.resumed',
        turnId: input.id,
        step: input.step,
        trigger: input.trigger,
        ...(origin === undefined ? {} : { origin }),
        promptIds: [],
      });
    } else {
      this.record({
        type: 'turn.starting',
        turnId: input.id,
        trigger: input.trigger,
        ...(origin === undefined ? {} : { origin }),
        promptIds: [...ownedPromptIds],
      });
    }
    ctrl.defer(() => {
      if (this.isCurrent(turn)) turn.machine.start();
    });
    return turn;
  }

  private releaseIntake(): void {
    if (!this.resetting) this.held = false;
  }

  private abortRequest(): void {
    this.turn?.machine.interrupt(STEERED);
  }

  submit(message: UserMessage): LoopAck<'prompt.submitted'> | undefined {
    const normalized = normalizeUserMessage(message);
    this.check({ type: 'input.submit', message: normalized });
    if (!this.open()) return undefined;
    return this.actor.act(() => {
      if (!this.open()) return undefined;
      const ack = this.mailbox.submit(normalized);
      if (!this.schedulingAllowed()) this.parkedNormal = true;
      this.releaseIntake();
      return ack;
    });
  }

  moveQueued(promptId: string, beforePromptId?: string): boolean {
    this.check({ type: 'input.move_queued', promptId, beforePromptId });
    if (!this.open()) return false;
    return this.actor.act(() => {
      if (!this.open()) return false;
      return this.mailbox.move(promptId, beforePromptId);
    });
  }

  onDidChangeQueue(listener: () => void): () => void {
    this.queueListeners.add(listener);
    return () => {
      this.queueListeners.delete(listener);
    };
  }

  onDidChangeState(listener: () => void): () => void {
    this.stateListeners.add(listener);
    return () => {
      this.stateListeners.delete(listener);
    };
  }

  private scheduleQueueChanged(): void {
    this.scheduleStateChanged();
    if (this.queueChangeScheduled || this.actor.closed) return;
    this.queueChangeScheduled = true;
    this.actor.act((ctrl) => {
      ctrl.afterDeliver(() => {
        this.queueChangeScheduled = false;
        for (const listener of this.queueListeners) listener();
      });
    });
  }

  private scheduleStateChanged(): void {
    if (this.stateChangeScheduled || this.actor.closed) return;
    this.stateChangeScheduled = true;
    this.actor.act((ctrl) => {
      ctrl.afterDeliver(() => {
        this.stateChangeScheduled = false;
        for (const listener of this.stateListeners) listener();
      });
    });
  }

  notify(message: UserMessage): LoopAck<'prompt.notified'> | undefined {
    const normalized = normalizeUserMessage(message);
    this.check({ type: 'input.notify', message: normalized });
    if (!this.open()) return undefined;
    return this.actor.act(() => {
      if (!this.open()) return undefined;
      const ack = this.mailbox.notify(normalized);
      this.releaseIntake();
      return ack;
    });
  }

  recordNotification(message: UserMessage): LoopAck<'prompt.notified'> | undefined {
    const normalized = normalizeUserMessage({
      ...message,
      attributes: { ...message.attributes, promptOnly: true },
    });
    this.check({ type: 'input.notify', message: normalized });
    if (!this.open()) return undefined;
    return this.actor.act(() => {
      if (!this.open()) return undefined;
      const ack = this.mailbox.notify(normalized);
      this.held = true;
      return ack;
    });
  }

  remind(...messages: readonly RemindMessage[]): LoopAck<'prompt.reminded'> | undefined {
    for (const message of messages) this.check({ type: 'input.remind', message });
    if (!this.open() || messages.length === 0) return undefined;
    return this.actor.act(() => {
      if (!this.open()) return undefined;
      return this.mailbox.remind(messages);
    });
  }

  steer(promptIds: readonly string[]): LoopAck<'prompt.steered'> | undefined {
    this.check({ type: 'input.steer', promptIds });
    if (!this.open()) return undefined;
    return this.actor.act(() => {
      if (!this.open()) return undefined;
      const ack = this.mailbox.steer(promptIds);
      if ((ack.messages?.length ?? 0) > 0) {
        this.releaseIntake();
        if (this.turn?.machine.state.phase === 'requesting') this.abortRequest();
      }
      return ack;
    });
  }

  sendNow(message: UserMessage): LoopAck<'prompt.notified'> | undefined {
    const normalized = normalizeUserMessage(message);
    this.check({ type: 'input.notify', message: normalized });
    if (!this.open()) return undefined;
    return this.actor.act(() => {
      if (!this.open()) return undefined;
      const ack = this.mailbox.sendNow(normalized);
      this.releaseIntake();
      this.abortRequest();
      return ack;
    });
  }

  sendNowQueued(promptIds: readonly string[]): void {
    this.check({ type: 'input.steer', promptIds });
    if (!this.open()) return;
    this.actor.act(() => {
      if (!this.open()) return;
      const ids = new Set(promptIds);
      if (ids.size !== promptIds.length) return;
      const inbox = this.mailbox.snapshot;
      const normal = new Set(inbox.normal.map((item) => item.attributes?.promptId));
      const notify = new Set(inbox.notify.map((item) => item.attributes?.promptId));
      if (![...ids].every((id) => normal.has(id) || notify.has(id))) return;
      const pending = promptIds.filter((id) => normal.has(id));
      if (pending.length > 0) this.mailbox.steer(pending);
      this.releaseIntake();
      this.abortRequest();
    });
  }

  cancel(promptId: string): LoopAck<'prompt.canceled'> | undefined {
    this.check({ type: 'input.cancel', promptId });
    if (!this.open()) return undefined;
    return this.actor.act(() => {
      if (!this.open()) return undefined;
      return this.mailbox.cancel(promptId);
    });
  }

  private releasePromptOwnership(
    turn: RunningTurn,
    items: readonly TurnMessage[],
    remainingPending: readonly TurnMessage[] = turn.pending,
  ): void {
    const removed = new Set<string>();
    for (const item of items) {
      const id = promptIdOf(item);
      if (id !== undefined) removed.add(id);
    }
    if (removed.size === 0) return;
    turn.ownedPromptIds = turn.ownedPromptIds.filter((id) => !removed.has(id));
    const openingId = turn.opening?.attributes?.promptId;
    if (openingId !== undefined && removed.has(openingId)) {
      const next = remainingPending.find((item) => {
        if (item.kind === 'remind') return false;
        const id = promptIdOf(item);
        return id === undefined || !removed.has(id);
      });
      turn.opening = next === undefined || next.kind === 'remind' ? undefined : next.message;
    }
  }

  cancelStarting(promptId: string, reason?: unknown): LoopAck<'prompt.canceled'> | undefined {
    this.check({ type: 'input.cancel', promptId });
    if (!this.open()) return undefined;
    return this.actor.act(() => {
      if (!this.open()) return undefined;
      const missed: LoopAck<'prompt.canceled'> = { type: 'prompt.canceled', promptId, canceled: false };
      const turn = this.turn;
      if (turn === undefined || !turn.starting || turn.machine.state.kind === 'resume') return missed;
      const removed = turn.pending.filter(
        (item) => item.kind !== 'remind' && item.message.attributes?.promptId === promptId,
      );
      if (removed.length === 0) return missed;
      turn.pending = turn.pending.filter(
        (item) => item.kind === 'remind' || item.message.attributes?.promptId !== promptId,
      );
      this.releasePromptOwnership(turn, removed);
      if (!turn.announced) {
        for (const item of removed) {
          const id = promptIdOf(item);
          if (id !== undefined && !turn.cancelledPromptIds.includes(id)) turn.cancelledPromptIds.push(id);
        }
      }
      const ack: LoopAck<'prompt.canceled'> = {
        type: 'prompt.canceled',
        promptId,
        canceled: true,
      };
      this.record(ack);
      this.scheduleQueueChanged();
      this.requestAbort(turn, reason, !this.held, true);
      return ack;
    });
  }

  private withdrawUncommittedInputs(turn: RunningTurn, userOnly: boolean): boolean {
    if (turn.machine.state.kind === 'resume') return false;
    const rest: TurnMessage[] = [];
    const withdrawn: TurnMessage[] = [];
    for (const item of turn.pending) {
      const promptId = item.kind === 'remind' ? undefined : item.message.attributes?.promptId;
      const originKind = item.message.attributes?.origin?.kind;
      const nonUser = (!turn.starting || item.kind === 'notify') && originKind !== undefined && originKind !== 'user';
      if (promptId === undefined || (userOnly && nonUser)) {
        rest.push(item);
        continue;
      }
      withdrawn.push(item);
      if (!turn.announced && !turn.cancelledPromptIds.includes(promptId)) turn.cancelledPromptIds.push(promptId);
      this.record({
        type: 'prompt.canceled',
        promptId,
        canceled: true,
      });
    }
    if (withdrawn.length === 0) return false;
    turn.pending = rest;
    this.releasePromptOwnership(turn, withdrawn);
    this.scheduleQueueChanged();
    return true;
  }

  start(): void {
    if (!this.open()) return;
    this.actor.act(() => {
      if (!this.open()) return;
      this.releaseIntake();
    });
  }

  resume(): void {
    if (this.durable.unfinished === undefined || !isResumable(this.durable)) return;
    this.continue();
  }

  continue(options?: { readonly force?: boolean }): void {
    if (!this.open()) return;
    const force = options?.force === true;
    this.actor.act((ctrl) => {
      ctrl.defer((nextCtrl) => {
        if (!this.open() || nextCtrl.state.status !== 'idle' || !this.schedulingAllowed()) return;
        this.drainDetachedCompletions();
        if (this.hasPendingCompletions) {
          nextCtrl.setState({ status: 'idle', pendingContinue: { force } });
          return;
        }
        this.continueTurn(nextCtrl, force);
      });
    });
  }

  abort(reason?: unknown, options?: { readonly continue?: boolean }): void {
    if (!this.open()) return;
    const continueAfterAbort = options?.continue === true;
    this.actor.act((ctrl) => {
      ctrl.defer(() => {
        if (!this.open()) return;
        this.requestAbort(this.turn, reason, continueAfterAbort);
      });
    });
  }

  abortTool(toolCallId: string, reason?: unknown): void {
    this.check({ type: 'input.abort_tool', toolCallId });
    if (!this.open()) return;
    this.actor.act((ctrl) => {
      ctrl.defer(() => this.abortToolCall(toolCallId, reason));
    });
  }

  detachTool(toolCallId: string, text?: string, completion?: ToolCompletionFactory): void {
    this.check({ type: 'input.detach_tool', toolCallId });
    if (!this.open()) return;
    this.actor.act((ctrl) => {
      if (!this.open()) return;
      for (const slot of Array.from(this.tools.values())) {
        if (slot.toolCall.id === toolCallId && !slot.detached) {
          slot.completion = completion;
          const acknowledgement = text ?? `moved to background by the user: ${slot.toolCall.name} (tool_call_id=${toolCallId})`;
          const response = slot.handler.detach(acknowledgement, {
            content: [{ type: 'text', text: acknowledgement }],
          });
          if (response !== undefined) ctrl.defer(() => this.respondToTool(slot, response));
        }
      }
    });
  }

  async reset(prepare: () => Promise<LoopInput>): Promise<void> {
    if (!this.open() || this.actor.state.status !== 'idle') {
      throw new Error('Loop reset requires an idle open loop');
    }
    const previousHeld = this.held;
    const liveToolCallIds = new Set(
      Array.from(this.tools.values()).filter((slot) => slot.detached).map((slot) => slot.toolCall.id),
    );
    this.actor.act((ctrl) => {
      this.held = true;
      ctrl.setState({ status: 'resetting' });
    });
    if (!this.open()) return;
    try {
      const input = await prepare();
      if (!this.open()) return;
      this.actor.act((ctrl) => {
        if (!this.open() || ctrl.state.status !== 'resetting') return;
        const invalid = inputError(input);
        if (invalid !== undefined) throw new TypeError(invalid);
        const live = this.mailbox.snapshot;
        const restored = input.inbox ?? {};
        const normal = mergeResetEntries(live.normal, restored.normal ?? [], liveToolCallIds);
        const notify = mergeResetEntries(live.notify, restored.notify ?? [], liveToolCallIds);
        const remind = mergeResetEntries(live.remind, restored.remind ?? [], liveToolCallIds);
        const unfinished = input.unfinished;
        const profile = input.profile ?? this.durable.profile;
        const nextTurnId = Math.max(
          this.durable.nextTurnId,
          input.nextTurnId ?? 0,
          unfinished === undefined ? 0 : unfinished.turnId + 1,
        );
        const revision = Math.max(this.revision, input.historyRevision ?? 0);
        this.durable = {
          ...this.projection.initial(),
          profile: cloneProfile(profile),
          messages: [...(input.messages ?? [])],
          nextTurnId,
          ...(unfinished === undefined ? {} : { unfinished: { ...unfinished } }),
        };
        this.revision = revision;
        this.lastTurn = undefined;
        this.mailbox = new LoopMailbox({ normal, notify, remind }, (event) => this.recordMailboxEvent(event), () => this.scheduleQueueChanged());
        this.scheduleQueueChanged();
        this.toolBatch = undefined;
        this.completedToolBatch = undefined;
        this.completionHandoff = false;
        this.held = true;
        ctrl.setState({ status: 'idle' });
      });
    } catch (error) {
      if (this.open()) {
        this.actor.act((ctrl) => {
          if (!this.open() || ctrl.state.status !== 'resetting') return;
          this.held = previousHeld;
          ctrl.setState({ status: 'idle' });
        });
      }
      throw error;
    }
  }

  setRequester(requester: FullLoopLlmRequester | undefined): void {
    if (!this.open()) return;
    this.actor.act(() => {
      if (!this.open()) return;
      this.requesterTemplate = requester;
    });
  }

  setContext(
    messages: Message[],
    reason?: string,
    checkpoint?: ContextCheckpoint,
  ): LoopAck<'context.settled' | 'context.rejected'> | undefined {
    this.check({ type: 'input.set_context', messages, checkpoint });
    if (!this.open()) return undefined;
    return this.actor.act(() => {
      if (!this.open()) return undefined;
      const fields = {
        messages,
        reason,
        ...(checkpoint?.keepFrom === undefined ? {} : { keepFrom: checkpoint.keepFrom }),
        ...(checkpoint?.fields === undefined ? {} : { fields: checkpoint.fields }),
      };
      if (!this.editable()) return this.record({ type: 'context.rejected', ...fields });
      return this.record({ type: 'context.settled', ...fields });
    });
  }

  private editable(): boolean {
    if (this.phase === 'running') {
      const phase = this.turn?.machine.state.phase;
      return phase === 'ending' || phase === 'stepStarting';
    }
    return this.phase === 'idle' && this.durable.unfinished === undefined;
  }

  setSystemPrompt(systemPrompt: string): LoopAck<'system_prompt.settled'> | undefined {
    this.check({ type: 'input.set_system_prompt', systemPrompt });
    if (!this.open()) return undefined;
    return this.actor.act(() => {
      if (!this.open()) return undefined;
      return this.record({ type: 'system_prompt.settled', systemPrompt });
    });
  }

  setTools(tools: readonly ToolDescription[]): LoopAck<'tools.settled'> | undefined {
    this.check({ type: 'input.set_tools', tools: [...tools] });
    if (!this.open()) return undefined;
    return this.actor.act(() => {
      if (!this.open()) return undefined;
      return this.record({ type: 'tools.settled', tools: [...tools] });
    });
  }

  seedProfile(profile: LoopProfile): void {
    const invalid = inputError({ profile });
    if (invalid !== undefined) throw new TypeError(invalid);
    if (!this.open()) return;
    this.actor.act((ctrl) => {
      if (!this.open()) return;
      if (ctrl.state.status !== 'idle') {
        throw new Error('Loop seedProfile requires an idle open loop');
      }
      this.durable = {
        ...this.durable,
        profile: cloneProfile(profile),
      };
    });
  }

  subscribe(listener: (event: LoopEmitted) => void): () => void {
    return this.actor.subscribe(listener);
  }

  wait<T extends LoopEmitted['type']>(type: T, opts?: WaitOpts<LoopAck<T>>): Promise<LoopAck<T>> {
    return this.actor.wait(type, opts);
  }

  runTurn(message: UserMessage, opts?: { readonly signal?: AbortSignal }): Promise<TurnOutcome> {
    const signal = opts?.signal;
    if (signal?.aborted) return Promise.resolve({ type: 'aborted', reason: signal.reason });
    try {
      this.check({ type: 'input.run_turn', message });
      if (!this.open() || this.actor.state.status !== 'idle' || !this.schedulingAllowed()) {
        return Promise.reject(new Error('runTurn is only accepted while idle'));
      }
      return this.actor.act((ctrl) => {
        if (!this.open() || ctrl.state.status !== 'idle' || !this.schedulingAllowed()) {
          throw new Error('runTurn is only accepted while idle');
        }
        const completion = deferred<TurnOutcome>();
        this.closeUnfinished(true);
        this.record({ type: 'prompt.submitted', message });
        const turn = this.activate(ctrl, {
          id: this.durable.nextTurnId,
          kind: 'prompt',
          trigger: 'normal',
          initialPending: [
            { kind: 'normal', message },
            ...this.mailbox.drainReminders().map((reminder) => ({ kind: 'remind' as const, message: reminder })),
          ],
          promptOnly: false,
          bypassMaxSteps: message.attributes?.bypassMaxSteps === true,
          step: 0,
        }, completion)!;
        if (signal !== undefined) {
          turn.abortListener = onAbort(signal, this.actor.bind(() => {
            if (this.turn !== turn || !this.open()) return;
            this.requestAbort(turn, signal.reason, false);
          }));
        }
        return completion.promise;
      });
    } catch (error) {
      return Promise.reject(error);
    }
  }

  waitForIdle(): Promise<void> {
    return this.actor.waitForIdle();
  }

  close(): Promise<void> {
    return this.actor.close();
  }

  tryAcquireHold(kind: LoopHoldKind): LoopHold | undefined {
    if (!this.open() || this.quiescingForClose) return undefined;
    return this.actor.act(() => {
      if (!this.open() || this.quiescingForClose || this.activeHold !== undefined) return undefined;
      if (kind === 'quiescence' && !this.quiescent()) return undefined;
      const hold: LoopHold = {
        kind,
        dispose: () => this.releaseHold(hold),
      };
      this.activeHold = hold;
      this.scheduleQueueChanged();
      return hold;
    });
  }

  private quiescent(): boolean {
    const state = this.actor.state;
    if (state.status !== 'idle' || state.pendingContinue !== undefined) return false;
    if (this.durable.unfinished !== undefined || this.hasPendingCompletions || this.completionHandoff) return false;
    if (this.mailbox.hasNormal || (!this.held && this.mailbox.hasNotify)) return false;
    if (!this.held && this.mailbox.hasReminders) this.drainRemindersToHistory();
    return !this.canSchedule(state);
  }

  private releaseHold(hold: LoopHold): void {
    if (this.activeHold !== hold) return;
    if (this.actor.closed) {
      this.activeHold = undefined;
      return;
    }
    this.actor.act(() => {
      if (this.activeHold !== hold) return;
      this.activeHold = undefined;
      this.scheduleQueueChanged();
      this.scheduleStateChanged();
    });
  }

  acquireGate(): LoopGate | undefined {
    if (!this.open()) return undefined;
    return this.actor.act(() => {
      if (!this.open()) return undefined;
      const gate: LoopGate = {
        dispose: () => {
          if (!this.gates.delete(gate) || this.actor.closed) return;
          this.actor.act(() => {
            this.scheduleStateChanged();
          });
        },
      };
      this.gates.add(gate);
      this.scheduleStateChanged();
      return gate;
    });
  }

  quiesceAndClose(options: QuiesceAndCloseOptions = {}): Promise<void> {
    this.quiesceAndClosePromise ??= this.runQuiesceAndClose(options);
    return this.quiesceAndClosePromise;
  }

  private async runQuiesceAndClose(options: QuiesceAndCloseOptions): Promise<void> {
    if (!this.open()) {
      await this.close();
      return;
    }
    const reason = options.reason ?? CLOSED;
    this.actor.act(() => {
      if (!this.open()) return;
      this.quiescingForClose = true;
      const turn = this.turn;
      if (turn !== undefined) this.requestAbort(turn, reason, false);
      this.mailbox.cancelAll();
    });
    const timeoutMs = Math.max(0, options.timeoutMs ?? DEFAULT_QUIESCE_CLOSE_TIMEOUT_MS);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        this.actor.waitForIdle(),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, timeoutMs);
        }),
      ]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
    if (this.open()) {
      this.actor.act(() => {
        if (this.open()) this.mailbox.cancelAll();
      });
    }
    this.flushReminders();
    await this.close();
  }

  private isCurrent(turn: RunningTurn): boolean {
    return this.turn === turn && this.phase === 'running';
  }

  private announceTurn(turn: RunningTurn, promptIdsOverride?: readonly string[]): void {
    if (turn.announced) return;
    turn.announced = true;
    const state = turn.machine.state;
    const origin = turn.opening?.attributes?.origin ?? turn.openingOrigin;
    this.record({
      type: 'turn.started',
      turnId: state.id,
      trigger: state.trigger,
      ...(state.promptOnly ? { promptOnly: true as const } : {}),
      ...(turn.startBlocked ? { startBlocked: true as const } : {}),
      ...(origin === undefined ? {} : { origin }),
      promptIds: [...(promptIdsOverride ?? turn.ownedPromptIds)],
    });
  }

  private report(
    point: HookPoint,
    turn: RunningTurn,
    step: number,
    reports: readonly HookFailureReport[],
    notify: boolean,
  ): void {
    const messages: UserMessage[] = [];
    for (const { failure, message } of reports) {
      this.record(hookFailedEvent(point, turn.machine.id, step, failure));
      if (failure.blocking && isStepBoundaryPoint(point)) continue;
      this.record({ type: 'prompt.notified', message });
      messages.push(message);
      failure.suspend?.();
    }
    if (notify && messages.length > 0) {
      this.mailbox.queue(messages);
      this.held = false;
    }
  }

  private settleBlockedTurn(turn: RunningTurn): void {
    const pending = turn.pending;
    const restored = pending.filter((item) => item.kind !== 'normal');
    turn.pending = pending.filter((item) => item.kind === 'normal');
    this.releasePromptOwnership(turn, restored);
    this.mailbox.restore(restored);
    this.held = turn.pending.length === 0;
  }

  private requestAbort(turn: RunningTurn | undefined, reason: unknown, continueAfterAbort: boolean, withdrewTarget = false): void {
    if (turn === undefined) {
      if (this.phase === 'idle') {
        this.closeUnfinished(this.hasFollowUpTurn(this.held));
      }
      return;
    }
    if (!this.isCurrent(turn)) return;
    if (turn.machine.state.outcome?.type === 'aborted') {
      turn.machine.abort(reason, { force: true });
      return;
    }
    const wasHeld = this.held;
    const shouldWithdraw = !withdrewTarget && (this.quiescingForClose
      ? turn.starting
      : reason === undefined || isUserCancellation(reason));
    const withdrew = withdrewTarget || (shouldWithdraw && this.withdrawUncommittedInputs(turn, !this.quiescingForClose));
    turn.continueAfterAbort = continueAfterAbort || turn.continueAfterAbort === true || (withdrew && !wasHeld);
    this.held = true;
    turn.machine.abort(reason);
  }

  private async ownerStarting(
    state: TurnState,
    ctx: TurnHookContext,
  ): Promise<Extract<TurnOutcome, { type: 'done' | 'blocked' }> | void> {
    const turn = this.turn;
    if (turn === undefined || turn.machine.id !== state.id) throw new Error('turn is no longer active');
    if (state.kind === 'resume') {
      if (this.mailbox.hasNotify) return { type: 'done', cause: { by: 'loop', reason: 'notify' } };
      return;
    }
    const run = await (async (): Promise<TurnStartingRun> => {
      try {
        return await runTurnStarting(
          this.hook,
          { turnId: state.id, trigger: state.trigger, pending: turn.pending },
          ctx.signal,
        );
      } catch (error) {
        return { failures: [runtimeFailure(error)] };
      }
    })();
    if (this.turn !== turn || ctx.signal.aborted) return;
    this.transition(() => {
      turn.starting = false;
      turn.startBlocked = run.blocked !== undefined;
      const reports = hookFailureReports('turn.starting', run.failures);
      turn.pending.push(...reports.map(({ message }) => ({ kind: 'notify' as const, message })));
      if (run.blocked !== undefined) this.settleBlockedTurn(turn);
      this.announceTurn(turn);
      this.report('turn.starting', turn, state.step, reports, false);
    });
    if (run.blocked !== undefined) return { type: 'blocked', at: 'turn.starting', cause: run.blocked };
  }

  private async ownerRequesting(
    state: TurnState,
    ctx: TurnHookContext,
  ): Promise<Extract<TurnOutcome, { type: 'done' }> | void> {
    const turn = this.turn;
    if (turn === undefined || turn.machine.id !== state.id) return;
    await this.settleCompletions();
    if (this.turn !== turn || ctx.signal.aborted) return;
    if (this.completionHandoff) {
      this.completionHandoff = false;
      return { type: 'done', cause: { by: 'loop', reason: 'notify' } };
    }
    const reminders = this.mailbox.drainReminders().map((message) => ({ kind: 'remind' as const, message }));
    if (reminders.length === 0) return;
    ctx.append(...reminders);
  }

  private async ownerContinuing(
    state: TurnState,
    _ctx: TurnHookContext,
  ): Promise<Extract<TurnOutcome, { type: 'done' }> | void> {
    if (this.turn?.machine.id !== state.id) return;
    await this.settleCompletions();
    if (this.turn?.machine.id !== state.id) return;
    if (this.mailbox.hasNotify) return { type: 'done', cause: { by: 'loop', reason: 'notify' } };
  }

  private async settleCompletions(): Promise<void> {
    while (true) {
      this.drainDetachedCompletions();
      if (!this.hasPendingCompletions) return;
      await new Promise<void>((resolve) => {
        this.completionWaiters.add(resolve);
      });
    }
  }

  private async ownerEnding(event: TurnEnding, ctx: Pick<TurnHookContext, 'append'>): Promise<void> {
    const turn = this.turn;
    if (turn === undefined || turn.machine.id !== event.turn.id) return;
    if (turn.starting) return;
    if (event.turn.outcome.type !== 'aborted') return;
    for (const message of this.mailbox.drainReminders()) ctx.append({ kind: 'remind', message });
  }

  flushReminders(): void {
    if (!this.open()) return;
    this.actor.act(() => {
      if (!this.open()) return;
      this.drainRemindersToHistory();
    });
  }

  private drainRemindersToHistory(): void {
    if (this.turn !== undefined) return;
    const messages = this.mailbox.drainReminders();
    for (const message of messages) {
      const promptId = message.role === 'user' ? message.attributes?.promptId : undefined;
      this.record({
        type: 'message.appended',
        turnId: this.durable.nextTurnId,
        source: 'remind',
        ...(promptId === undefined ? {} : { promptId }),
        message,
      });
    }
  }

  private settleUnfinished(outcome: StepOutcome): void {
    const unfinished = this.durable.unfinished;
    if (unfinished === undefined) return;
    const { turnId, step } = unfinished;
    for (const toolCall of trailingCalls(this.durable.messages).unresolved) {
      const result = abortedToolOutcome(toolCall, CRASHED);
      this.record({ type: 'tool.ended', turnId, step, toolCallId: toolCall.id, outcome: rawToolOutcome(result), detached: false });
      this.record({ type: 'message.appended', turnId, step, source: 'tool', message: result.message });
    }
    if (unfinished.stepUnfinished) this.record({ type: 'step.ended', turnId, step, outcome });
  }

  private closeUnfinished(followedByWork: boolean): void {
    const unfinished = this.durable.unfinished;
    if (unfinished === undefined) return;
    const promptOnlyDone = unfinished.promptOnly === true && unfinished.appended;
    const outcome: TurnOutcome = promptOnlyDone
      ? { type: 'done', cause: { by: 'loop', reason: 'prompt_only' } }
      : { type: 'aborted', reason: CRASHED };
    this.settleUnfinished(outcome);
    const continuation: TurnContinuation = followedByWork || this.hasFollowUpTurn(this.held)
      ? 'turn'
      : this.hasActiveBackgroundTasks ? 'background' : 'none';
    this.record({
      type: 'turn.ended',
      turnId: unfinished.turnId,
      outcome,
      continuation,
      ...(promptOnlyDone ? { durationMs: 0 } : {}),
    });
  }

  private continueTurn(ctrl: LoopControl, force: boolean): void {
    if (ctrl.state.status !== 'idle') return;
    const unfinished = this.durable.unfinished;
    if (unfinished !== undefined && isResumable(this.durable)) {
      this.settleUnfinished({ type: 'continue', cause: CRASHED });
      this.activate(ctrl, {
        id: unfinished.turnId,
        kind: 'resume',
        trigger: unfinished.trigger,
        initialPending: [],
        promptOnly: false,
        bypassMaxSteps: false,
        step: unfinished.step,
      });
      return;
    }
    const continues = !this.mailbox.hasTrigger && (force || canContinue(this.durable.messages));
    this.closeUnfinished(this.mailbox.hasTrigger || continues);
    if (continues) {
      this.activate(ctrl, {
        id: this.durable.nextTurnId,
        kind: 'continue',
        trigger: 'continue',
        initialPending: [],
        promptOnly: false,
        bypassMaxSteps: false,
        step: 0,
      });
      return;
    }
    this.held = false;
  }

  private finishTurn(turn: RunningTurn, outcome: TurnOutcome): void {
    if (this.turn !== turn) return;
    this.actor.act((ctrl) => {
      if (this.turn !== turn) return;
      if (turn.pending.length > 0) {
        const pending = turn.pending;
        turn.pending = [];
        if (this.open()) {
          this.held = true;
          this.mailbox.restore(pending);
          this.scheduleQueueChanged();
        }
      }
      turn.abortListener?.[Symbol.dispose]();
      turn.abortListener = undefined;
      for (const [key, slot] of this.tools) {
        if (slot.turnId !== turn.machine.id || slot.detached) continue;
        slot.done = true;
        this.tools.delete(key);
        this.notifyTool(slot);
      }
      const batch = this.toolBatch;
      if (batch?.turnId === turn.machine.id) {
        this.toolBatch = undefined;
        batch.resolve({
          results: batch.calls.map((_, index) => batch.results[index] ?? { outcome: null, raw: null }),
          failure: batch.failure,
        });
      }
      if (this.completedToolBatch?.turnId === turn.machine.id) this.completedToolBatch = undefined;
      this.completionHandoff = false;
      if (outcome.type === 'aborted' && turn.continueAfterAbort === true && !this.actor.closing && !this.quiescingForClose) {
        this.held = false;
      }
      ctrl.setState({ status: 'idle' });
      this.scheduleStateChanged();
      ctrl.afterDeliver(() => {
        if (turn.completion === undefined) return;
        turn.completion.resolve(turn.machine.state.outcome ?? { type: 'aborted' });
      });
    });
  }

  private closeRuntime(ctrl: LoopControl): Promise<void> | void {
    this.mailbox.clearTriggers();
    this.closeDetached();
    const turn = turnOf(ctrl.state);
    if (turn !== undefined) this.closeTurn(turn);
    if (turn === undefined && !this.hasDetachedTools) return;
    return (async () => {
      await Promise.all([
        turn?.machine.done ?? Promise.resolve({ type: 'aborted' as const }),
        new Promise<void>((resolve) => {
          if (!this.hasDetachedTools) {
            resolve();
            return;
          }
          this.detachedCloseWaiters.add(resolve);
        }),
      ]);
      if (this.closeFailure !== undefined) throw this.closeFailure.error;
    })();
  }

  private closeTurn(turn: RunningTurn): void {
    const outcome = turn.machine.state.outcome;
    const reason = outcome?.type === 'aborted' ? outcome.reason : CLOSED;
    turn.machine.abort(reason, { force: true });
  }

  private executeToolBatch(batch: TurnToolBatch): TurnToolBatchResult | Promise<TurnToolBatchResult> {
    if (batch.blocked !== undefined) {
      const blocked = batch.blocked;
      return this.recordUnstartedToolBatch(batch, (toolCall) => blockedToolOutcome(toolCall, blocked.cause, blocked.result));
    }
    if (batch.aborted !== undefined) return this.abortedBatchResult(batch, batch.aborted.reason);
    const completion = deferred<TurnToolBatchResult>();
    const active: ActiveToolBatch = {
      ...batch,
      results: Array.from({ length: batch.calls.length }),
      resolve: (result) => {
        completion.resolve(result);
      },
    };
    this.toolBatch = active;
    const slots: LiveTool[] = [];
    for (const call of batch.calls) {
      const context = {
        origin: 'loop' as const,
        turnId: batch.turnId,
        step: batch.step,
        ...this.toolContext?.(batch.turnId),
      };
      const handler = this.executor.execute(call.toolCall, context);
      const slot: LiveTool = {
        key: call.key,
        toolCall: call.toolCall,
        turnId: batch.turnId,
        step: batch.step,
        handler,
        detached: false,
        announced: false,
        responded: false,
        done: false,
        waiters: new Set(),
      };
      this.tools.set(call.key, slot);
      slots.push(slot);
    }
    for (const slot of slots) this.executeTool(slot);
    this.checkToolBatch(active);
    return completion.promise;
  }

  private abortToolBatch(
    batch: TurnToolBatch,
    reason: unknown,
    options?: { readonly force?: boolean },
  ): TurnToolBatchResult | undefined {
    const active = this.toolBatch;
    if (active === undefined || active.turnId !== batch.turnId || active.step !== batch.step) {
      const completed = this.completedToolBatch;
      if (completed?.turnId === batch.turnId && completed.step === batch.step) return completed.result;
      return this.abortedBatchResult(batch, reason);
    }
    this.transition(() => {
      this.settleUnstartedBatchCalls(active, reason);
      for (const slot of this.tools.values()) {
        if (slot.turnId === batch.turnId && slot.step === batch.step && !slot.detached && !slot.done) {
          void slot.handler.stop(reason);
        }
      }
      if (options?.force === true) {
        for (const [index, call] of active.calls.entries()) {
          if (active.results[index] !== undefined) continue;
          const slot = this.tools.get(call.key);
          if (slot === undefined || slot.done) continue;
          this.announceTool(slot);
          slot.responded = true;
          slot.done = true;
          const outcome = abortedToolOutcome(call.toolCall, reason);
          const raw = rawToolOutcome(outcome, slot.handler.snapshot());
          this.record({
            type: 'tool.ended',
            taskId: slot.handler.taskId,
            turnId: slot.turnId,
            step: slot.step,
            toolCallId: call.toolCall.id,
            outcome: raw,
            detached: false,
          });
          this.tools.delete(slot.key);
          this.notifyTool(slot);
          active.results[index] = { outcome, raw };
        }
      }
      this.checkToolBatch(active);
    });
    if (options?.force !== true) return undefined;
    const completed = this.completedToolBatch;
    if (completed?.turnId === batch.turnId && completed.step === batch.step) return completed.result;
    return undefined;
  }

  private abortedBatchResult(batch: TurnToolBatch, reason: unknown): TurnToolBatchResult {
    return this.recordUnstartedToolBatch(batch, (toolCall) => abortedToolOutcome(toolCall, reason));
  }

  private recordUnstartedToolBatch(
    batch: TurnToolBatch,
    makeOutcome: (toolCall: ToolCall) => ToolCallOutcome,
  ): TurnToolBatchResult {
    return this.transition(() => {
      const results = batch.calls.map(({ toolCall }) => {
        const outcome = makeOutcome(toolCall);
        const raw = rawToolOutcome(outcome);
        this.record({ type: 'tool.started', turnId: batch.turnId, step: batch.step, toolCall, args: fallbackToolArgs(toolCall) });
        this.record({ type: 'tool.ended', turnId: batch.turnId, step: batch.step, toolCallId: toolCall.id, outcome: raw, detached: false });
        return { outcome, raw };
      });
      const result = { results };
      this.completedToolBatch = { turnId: batch.turnId, step: batch.step, result };
      return result;
    });
  }

  private settleUnstartedBatchCalls(batch: ActiveToolBatch, reason: unknown): void {
    for (const [index, call] of batch.calls.entries()) {
      if (batch.results[index] !== undefined || this.tools.has(call.key)) continue;
      this.record({ type: 'tool.started', turnId: batch.turnId, step: batch.step, toolCall: call.toolCall, args: fallbackToolArgs(call.toolCall) });
      const outcome = abortedToolOutcome(call.toolCall, reason);
      const raw = rawToolOutcome(outcome);
      this.record({ type: 'tool.ended', turnId: batch.turnId, step: batch.step, toolCallId: call.toolCall.id, outcome: raw, detached: false });
      batch.results[index] = { outcome, raw };
    }
  }

  private settleToolBatch(
    slot: LiveTool,
    outcome: ToolCallOutcome | null,
    raw: RawToolOutcome | null,
    failure?: unknown,
  ): void {
    const batch = this.toolBatch;
    if (batch === undefined || batch.turnId !== slot.turnId || batch.step !== slot.step) return;
    const index = batch.calls.findIndex((call) => call.key === slot.key);
    if (index < 0 || batch.results[index] !== undefined) return;
    batch.results[index] = { outcome, raw };
    if (failure !== undefined) batch.failure = failure;
    this.checkToolBatch(batch);
  }

  private checkToolBatch(batch: ActiveToolBatch): void {
    if (batch.results.some((entry) => entry === undefined)) return;
    if (this.toolBatch === batch) this.toolBatch = undefined;
    const result = {
      results: [...batch.results] as TurnToolCallResult[],
      failure: batch.failure,
    };
    this.completedToolBatch = { turnId: batch.turnId, step: batch.step, result };
    batch.resolve(result);
  }

  private executeTool(slot: LiveTool): void {
    const responded = this.actor.bind((_ctrl, response: ToolExecutionResponse) => this.respondToTool(slot, response));
    const failed = this.actor.bind((_ctrl, error: unknown) => this.failTool(slot, error));
    const completed = this.actor.bind((_ctrl, result: ToolResult) => this.completeTool(slot, result));
    const observed = this.actor.bind((_ctrl, event: ToolHandlerEvent<ToolResultFields>) => {
      if (event.type === 'output') {
        this.emitToolDelta(slot, { offset: event.offset, text: event.text });
        return;
      }
      if (toolReady(event.snapshot)) this.announceTool(slot);
      this.emitToolDelta(slot);
    });
    const unsubscribe = slot.handler.observe((event) => {
      observed(event);
    });
    void Promise.resolve(slot.handler).then((response) => {
      responded(response);
    }, (error: unknown) => {
      unsubscribe();
      failed(error);
    });
    void slot.handler.wait().then((result) => {
      unsubscribe();
      completed(result);
    }, () => undefined);
  }

  private emitToolDelta(slot: LiveTool, output?: { readonly offset: number; readonly text: string }): void {
    if (slot.done || this.actor.closed) return;
    const snapshot = slot.handler.snapshot();
    if (!slot.announced && !toolReady(snapshot)) return;
    this.announceTool(slot);
    this.record({
      type: 'tool.delta',
      taskId: slot.handler.taskId,
      turnId: slot.turnId,
      step: slot.step,
      toolCallId: slot.toolCall.id,
      status: snapshot.status,
      detached: slot.detached,
      fields: snapshot.fields,
      output,
    });
  }

  private announceTool(slot: LiveTool): void {
    if (slot.announced || slot.done) return;
    slot.announced = true;
    const snapshot = slot.handler.snapshot();
    const prepared = snapshot.prepared as ToolStartPrepared | undefined;
    this.record({
      type: 'tool.started',
      taskId: slot.handler.taskId,
      turnId: slot.turnId,
      step: slot.step,
      toolCall: slot.toolCall,
      args: snapshot.args ?? fallbackToolArgs(slot.toolCall),
      display: prepared?.display,
      description: prepared?.description,
    });
  }

  private failTool(slot: LiveTool, error: unknown): void {
    if (slot.done) return;
    slot.responded = true;
    slot.done = true;
    this.tools.delete(slot.key);
    this.notifyTool(slot);
    this.settleToolBatch(slot, null, null, error);
  }

  private respondToTool(slot: LiveTool, response: ToolExecutionResponse): void {
    if (slot.responded) return;
    slot.responded = true;
    if (isToolDetachAck(response)) {
      slot.detached = true;
    } else {
      slot.result = response;
    }
    const outcome = isToolDetachAck(response)
      ? { type: 'succeeded' as const, message: toolOutcomeMessage(slot.toolCall, response, { detached: true }) }
      : toolOutcomeOf(slot);
    const raw = rawToolOutcome(outcome, slot.handler.snapshot(), { detachAck: slot.detached });
    this.record({
      type: 'tool.ended',
      taskId: slot.handler.taskId,
      turnId: slot.turnId,
      step: slot.step,
      toolCallId: slot.toolCall.id,
      outcome: raw,
      detached: slot.detached,
    });
    if (!slot.detached) {
      this.tools.delete(slot.key);
      this.notifyTool(slot);
    }
    this.settleToolBatch(slot, outcome, raw);
  }

  private completeTool(slot: LiveTool, result: ToolResult): void {
    if (slot.done) return;
    slot.result = result;
    slot.done = true;
    if (slot.detached) {
      slot.completionPending = true;
      const outcome = asyncOutcomeOf(slot);
      const completion = slot.completion ?? this.completionFactory;
      const settled = this.actor.bind((_ctrl, settledOutcome: AsyncToolOutcome, message: UserMessage) => {
        this.completeDetached(slot, settledOutcome, message);
      });
      if (completion === undefined) {
        const message = completionMessage(slot.toolCall, outcome, result);
        slot.completionMessage = Promise.resolve(message);
        settled(outcome, message);
      } else {
        slot.completionMessage = resolveCompletionMessage({
          toolCall: slot.toolCall,
          outcome,
          result,
        }, completion);
        void slot.completionMessage.then((message) => {
          settled(outcome, message);
        }, (error: unknown) => {
          if (this.phase === 'closed') {
            this.closeDetached();
            return;
          }
          const failed: AsyncToolOutcome = { type: 'failed', error };
          const input = { toolCall: slot.toolCall, outcome: failed, result };
          const fallback = async (): Promise<UserMessage> => {
            try {
              if (completion.onRejected !== undefined) {
                return await completion.onRejected(error, input);
              }
            } catch {
            }
            return completionMessage(slot.toolCall, failed, result);
          };
          void fallback().then((message) => {
            if (this.phase === 'closed') return;
            settled(failed, message);
          });
        });
      }
      return;
    }
  }

  private completeDetached(slot: LiveTool, outcome: AsyncToolOutcome, message: UserMessage): void {
    if (this.tools.get(slot.key) !== slot) return;
    if (this.phase === 'closed') {
      this.completeDetachedClose([{ slot, outcome, message }]);
      return;
    }
    slot.completionOutcome = outcome;
    slot.completionMessageValue = message;
    this.drainDetachedCompletions();
  }

  private drainDetachedCompletions(): void {
    let drained = false;
    for (const slot of Array.from(this.tools.values())) {
      const message = slot.completionMessageValue;
      const outcome = slot.completionOutcome;
      if (message === undefined || outcome === undefined) continue;
      this.tools.delete(slot.key);
      slot.completionPending = false;
      this.notifyTool(slot);
      const shouldQueue = this.shouldQueueTaskNotification?.(slot.handler.taskId) ?? true;
      this.record({ type: 'tool.async_ended', taskId: slot.handler.taskId, turnId: slot.turnId, step: slot.step, toolCallId: slot.toolCall.id, outcome, message });
      if (shouldQueue) {
        this.record({ type: 'prompt.notified', message });
        if (this.turn !== undefined) this.completionHandoff = true;
        this.mailbox.queue([message]);
      }
      drained = true;
    }
    if (drained && !this.resetting && !this.quiescingForClose) this.held = false;
    this.notifyCompletionWaiters();
  }

  private notifyCompletionWaiters(): void {
    if (this.hasPendingCompletions || this.completionWaiters.size === 0) return;
    const waiters = Array.from(this.completionWaiters);
    this.completionWaiters.clear();
    for (const resolve of waiters) resolve();
  }

  private notifyDetachedCloseWaiters(): void {
    if ((this.hasDetachedTools && this.closeFailure === undefined) || this.detachedCloseWaiters.size === 0) return;
    const waiters = Array.from(this.detachedCloseWaiters);
    this.detachedCloseWaiters.clear();
    for (const resolve of waiters) resolve();
  }

  private notifyTool(slot: LiveTool): void {
    for (const notify of Array.from(slot.waiters)) notify();
  }

  private abortToolCall(toolCallId: string, reason: unknown): void {
    for (const slot of this.tools.values()) {
      if (slot.toolCall.id === toolCallId && !slot.detached && !slot.done) {
        void slot.handler.stop(reason);
      }
    }
  }

  private closeDetached(): void {
    const closing: { slot: LiveTool; outcome: AsyncToolOutcome; message: Promise<UserMessage> }[] = [];
    for (const slot of this.tools.values()) {
      if (!slot.detached) continue;
      void slot.handler.stop(CLOSED);
      if (!slot.done) continue;
      const outcome = asyncOutcomeOf(slot);
      slot.completionMessage ??= resolveCompletionMessage({
        toolCall: slot.toolCall,
        outcome,
        result: slot.result,
      }, slot.completion ?? this.completionFactory);
      closing.push({ slot, outcome, message: slot.completionMessage });
    }
    if (closing.length === 0) return;
    const completed = this.actor.bind((
      _ctrl,
      completions: readonly {
        readonly slot: LiveTool;
        readonly outcome: AsyncToolOutcome;
        readonly message: UserMessage;
        readonly failure?: { readonly error: unknown };
      }[],
    ) => {
      this.completeDetachedClose(completions);
      const failure = completions.find((item) => item.failure !== undefined)?.failure;
      if (failure !== undefined) this.failClose(failure.error);
    });
    const failed = this.actor.bind((_ctrl, error: unknown) => this.failClose(error));
    void Promise.all(closing.map(async ({ slot, outcome, message }) => {
      try {
        return { slot, outcome, message: await message, failure: undefined };
      } catch (error) {
        const failedOutcome: AsyncToolOutcome = { type: 'failed', error };
        const input = { toolCall: slot.toolCall, outcome: failedOutcome, result: slot.result };
        let terminalMessage: UserMessage;
        const completion = slot.completion ?? this.completionFactory;
        try {
          terminalMessage = completion?.onRejected === undefined
            ? completionMessage(slot.toolCall, failedOutcome, slot.result)
            : await completion.onRejected(error, input);
        } catch {
          terminalMessage = completionMessage(slot.toolCall, failedOutcome, slot.result);
        }
        return { slot, outcome: failedOutcome, message: terminalMessage, failure: { error } };
      }
    })).then(completed, failed);
  }

  private completeDetachedClose(
    completions: readonly { readonly slot: LiveTool; readonly outcome: AsyncToolOutcome; readonly message: UserMessage }[],
  ): void {
    for (const { slot, outcome, message } of completions) {
      if (this.tools.get(slot.key) !== slot) continue;
      this.tools.delete(slot.key);
      slot.completionPending = false;
      this.record({ type: 'tool.async_ended', taskId: slot.handler.taskId, turnId: slot.turnId, step: slot.step, toolCallId: slot.toolCall.id, outcome, message });
      this.notifyTool(slot);
    }
    this.notifyCompletionWaiters();
    this.notifyDetachedCloseWaiters();
  }

  private failClose(error: unknown): void {
    if (this.closeFailure === undefined) this.closeFailure = { error };
    this.notifyDetachedCloseWaiters();
  }
}

export function createActorLoop(options: CreateLoopOptions): Loop {
  return new LoopActor(options);
}

function anonymousMessageKey(message: Message): string {
  const { attributes: _, ...body } = message;
  return JSON.stringify(body);
}

function mergeResetEntries<T extends Message>(
  live: readonly T[],
  restored: readonly T[],
  liveToolCallIds: ReadonlySet<string>,
): T[] {
  const identities = new Set<Message>(live);
  const promptIds = new Set<string>();
  const toolCallIds = new Set<string>(liveToolCallIds);
  const anonymous = new Set<string>();
  for (const message of live) {
    const attributes = message.attributes as { promptId?: unknown; toolCallId?: unknown; source?: unknown } | undefined;
    if (typeof attributes?.promptId === 'string') promptIds.add(attributes.promptId);
    if (attributes?.source === 'async-tool' && typeof attributes.toolCallId === 'string') toolCallIds.add(attributes.toolCallId);
    if (attributes?.promptId === undefined && attributes?.toolCallId === undefined) anonymous.add(anonymousMessageKey(message));
  }
  const merged = [...live];
  for (const message of restored) {
    const attributes = message.attributes as { promptId?: unknown; toolCallId?: unknown; source?: unknown } | undefined;
    if (identities.has(message)) continue;
    if (typeof attributes?.promptId === 'string' && promptIds.has(attributes.promptId)) continue;
    if (attributes?.source === 'async-tool' && typeof attributes.toolCallId === 'string' && toolCallIds.has(attributes.toolCallId)) continue;
    if (attributes?.promptId === undefined && attributes?.toolCallId === undefined && anonymous.has(anonymousMessageKey(message))) continue;
    merged.push(message);
  }
  return merged;
}

function isUserMessage(value: unknown): value is UserMessage {
  return isMessage(value) && value.role === 'user';
}

function isRemindMessage(value: unknown): value is RemindMessage {
  return isMessage(value);
}

function arrayOf(value: unknown, guard: (item: unknown) => boolean): boolean {
  return Array.isArray(value) && value.every(guard);
}

function isCount(value: unknown): boolean {
  return Number.isInteger(value) && (value as number) >= 0;
}

function isUnfinishedTurn(value: unknown): value is UnfinishedTurn {
  if (!isObject(value)) return false;
  return (
    isCount(value['turnId']) &&
    (value['trigger'] === 'normal' || value['trigger'] === 'notify' || value['trigger'] === 'continue') &&
    isCount(value['step']) &&
    typeof value['stepUnfinished'] === 'boolean' &&
    typeof value['appended'] === 'boolean'
  );
}

function isToolDescription(value: unknown): value is ToolDescription {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as ToolDescription).name === 'string' &&
    typeof (value as ToolDescription).description === 'string' &&
    isObject((value as ToolDescription).parameters)
  );
}

const SYSTEM_PROMPT_ERROR = 'systemPrompt must be a string';
const TOOLS_ERROR = 'tools must be an array of tool descriptions';

function cloneProfile(profile: LoopProfile): LoopProfile {
  return {
    ...(profile.systemPrompt === undefined ? {} : { systemPrompt: profile.systemPrompt }),
    ...(profile.tools === undefined ? {} : { tools: [...profile.tools] }),
  };
}

function inputError(input: LoopInput): string | undefined {
  if (input.messages !== undefined && !arrayOf(input.messages, isMessage)) {
    return 'messages must be an array of messages';
  }
  const inbox = input.inbox ?? {};
  if (inbox.normal !== undefined && !arrayOf(inbox.normal, isUserMessage)) {
    return 'inbox.normal must be an array of user messages';
  }
  if (inbox.notify !== undefined && !arrayOf(inbox.notify, isUserMessage)) {
    return 'inbox.notify must be an array of user messages';
  }
  if (inbox.remind !== undefined && !arrayOf(inbox.remind, isRemindMessage)) {
    return 'inbox.remind must be an array of messages';
  }
  if (input.nextTurnId !== undefined && !isCount(input.nextTurnId)) {
    return 'nextTurnId must be a non-negative integer';
  }
  if (input.historyRevision !== undefined && !isCount(input.historyRevision)) {
    return 'historyRevision must be a non-negative integer';
  }
  if (input.unfinished !== undefined && !isUnfinishedTurn(input.unfinished)) {
    return 'unfinished must describe an unfinished turn';
  }
  const profile = input.profile ?? {};
  if (profile.systemPrompt !== undefined && typeof profile.systemPrompt !== 'string') return SYSTEM_PROMPT_ERROR;
  if (profile.tools !== undefined && !arrayOf(profile.tools, isToolDescription)) return TOOLS_ERROR;
  return undefined;
}

function commandError(command: LoopCommand): string | undefined {
  switch (command.type) {
    case 'input.run_turn':
    case 'input.submit':
    case 'input.notify':
      return isUserMessage(command.message) ? undefined : 'message must be a user message';
    case 'input.remind':
      return isRemindMessage(command.message) ? undefined : 'message must be a message';
    case 'input.steer':
      return arrayOf(command.promptIds, (id) => typeof id === 'string')
        ? undefined
        : 'promptIds must be an array of strings';
    case 'input.cancel':
      return typeof command.promptId === 'string' ? undefined : 'promptId must be a string';
    case 'input.move_queued':
      if (typeof command.promptId !== 'string') return 'promptId must be a string';
      return command.beforePromptId === undefined || typeof command.beforePromptId === 'string'
        ? undefined
        : 'beforePromptId must be a string';
    case 'input.abort_tool':
    case 'input.detach_tool':
      return typeof command.toolCallId === 'string' ? undefined : 'toolCallId must be a string';
    case 'input.set_context': {
      if (!arrayOf(command.messages, isMessage)) return 'messages must be an array of messages';
      const keepFrom = command.checkpoint?.keepFrom;
      if (keepFrom !== undefined && (!Number.isInteger(keepFrom) || keepFrom < 0)) {
        return 'checkpoint.keepFrom must be a non-negative integer';
      }
      const fields = command.checkpoint?.fields;
      if (fields !== undefined && !isObject(fields)) return 'checkpoint.fields must be an object';
      return undefined;
    }
    case 'input.set_system_prompt':
      return typeof command.systemPrompt === 'string' ? undefined : 'systemPrompt must be a string';
    case 'input.set_tools':
      return arrayOf(command.tools, isToolDescription) ? undefined : 'tools must be an array of tool descriptions';
    default:
      return undefined;
  }
}

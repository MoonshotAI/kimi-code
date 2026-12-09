import { v4 as randomUUID } from 'uuid';
import type { AssistantMessage, ContentPart, Message, ToolDescription, UserMessage } from '@moonshot-ai/core/llm/message';
import type { LlmOutcome } from '@moonshot-ai/core/llm/response';
import { createPolicyRegistry, type PolicyRegistry } from '@moonshot-ai/core/llm/policy/registry';
import { isToolDetachAck } from '#/tool/tool-executor';
import type { ToolExecutionResponse, ToolResult } from '#/tool/types';
import { createAbortScope, withAbort, type AbortScope } from '#/utils/abort';
import { log } from '#/utils/log';
import { waitEvent, type WaitOpts } from '#/utils/wait';
import type { CreateLoopOptions, Loop, LoopToolContext, LoopToolExecutor } from './create-loop';
import type { LoopCommand, LoopInput, UnfinishedTurn } from './contract/command';
import { llmMessageTiming, type LoopAck, type LoopEmitted, type TurnContinuation } from './contract/emitted';
import type { HookPoint, LoopHooks } from './contract/hook';
import type { Inbox, QueuedItem, RemindMessage } from './contract/inbox';
import { CLOSED, CRASHED, STEERED, type AsyncToolOutcome, type StepOutcome, type TurnOutcome } from './contract/outcome';
import type { LoopProfile } from './contract/profile';
import { isMessage, isObject } from './guards';
import {
  hookFailedEvent,
  hookFailureMessage,
  hookFailureReports,
  runtimeFailure,
  type HookFailureReport,
} from '#/hook/loop/failure';
import {
  runMessageAppending,
  runStepEnding as runStepEndingHooks,
  runStepStarting,
  runToolBatchStarting,
  runTurnStarting,
  type StepEndingInput,
  type StepEndingRun,
  type StepStartingRun,
  type ToolBatchStartingRun,
  type TurnStartingRun,
} from '#/hook/loop/run';
import {
  isFullLoopRequester,
  pairedRequestMessages,
  runLoopRequest,
  type FullLoopLlmRequester,
  type LoopLlmRequester,
  type LoopRequester,
  type LoopRequestProgress,
  type LoopRequestRuntime,
} from './request';
import { createLoopRequester } from './requester';
import { loopProjection, type LoopRecord, type LoopRecordState } from './record';
import {
  allSettled,
  canContinue,
  createTurn,
  draftOutcome,
  isResumable,
  normalizeUserMessage,
  settle,
  trailingCalls,
  type AppendedItem,
  type LiveTool,
  type LiveTurn,
  type LoopState,
  type StepState,
  type TurnCompletion,
} from './state';
import {
  abortedToolOutcome,
  blockedToolOutcome,
  completionMessage,
  resolveCompletionMessage,
  toolOutcomeMessage,
  type ToolCompletionFactory,
} from './tool/outcome';
import { createWaitForTasks, type WaitForTasks } from './tool/tasks';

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

function turnCompletion(): TurnCompletion {
  const completion = deferred<TurnOutcome>();
  return {
    promise: completion.promise,
    resolve: (outcome) => {
      completion.resolve(outcome);
    },
  };
}

function toolOutcomeOf(slot: LiveTool) {
  const result = slot.result!;
  const outcome = result.outcome;
  const message = toolOutcomeMessage(slot.toolCall, result);
  switch (outcome.type) {
    case 'success':
      return { type: 'succeeded' as const, message };
    case 'aborted':
      return { type: 'aborted' as const, message, reason: outcome.error.data ?? outcome.error.reason };
    default:
      return { type: 'failed' as const, message, error: outcome.error };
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

interface MailboxTurn {
  readonly kind: 'normal' | 'notify';
  readonly pending: QueuedItem[];
  readonly promptOnly: boolean;
}

class LoopMailbox {
  private normal: UserMessage[];
  private notifyEntries: UserMessage[];
  private reminders: RemindMessage[];
  private steeredEntries: UserMessage[] = [];

  constructor(input: LoopInput['inbox'], private readonly emit: (event: LoopEmitted) => void) {
    this.normal = [...(input?.normal ?? [])];
    this.notifyEntries = [...(input?.notify ?? [])];
    this.reminders = [...(input?.remind ?? [])];
  }

  get snapshot(): Inbox {
    return {
      normal: [...this.normal],
      notify: [...this.notifyEntries],
      remind: [...this.reminders],
    };
  }

  get hasTrigger(): boolean {
    return this.normal.length > 0 || this.notifyEntries.length > 0;
  }

  get hasNotify(): boolean {
    return this.notifyEntries.length > 0;
  }

  submit(message: UserMessage): LoopAck<'prompt.submitted'> {
    this.normal.push(message);
    const ack: LoopAck<'prompt.submitted'> = { type: 'prompt.submitted', message };
    this.emit(ack);
    return ack;
  }

  notify(message: UserMessage): LoopAck<'prompt.notified'> {
    this.notifyEntries.push(message);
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

  steer(promptIds: readonly string[], merged?: UserMessage): LoopAck<'prompt.steered'> {
    const messages = this.normal.filter(
      (message) => message.attributes?.promptId !== undefined && promptIds.includes(message.attributes.promptId),
    );
    const ids = messages.map((message) => message.attributes?.promptId as string);
    if (messages.length === 0) {
      const ack: LoopAck<'prompt.steered'> = { type: 'prompt.steered', promptIds: ids };
      this.emit(ack);
      return ack;
    }
    this.normal = this.normal.filter((item) => !messages.includes(item));
    this.steeredEntries = merged === undefined ? [...messages] : [merged];
    const ack: LoopAck<'prompt.steered'> = { type: 'prompt.steered', promptIds: ids, messages };
    this.emit(ack);
    return ack;
  }

  takeSteered(): UserMessage[] {
    const entries = this.steeredEntries;
    this.steeredEntries = [];
    return entries;
  }

  takeNotify(): UserMessage[] {
    const entries = this.notifyEntries;
    this.notifyEntries = [];
    return entries;
  }

  dropPendingNotify(): void {
    this.notifyEntries = [];
  }

  cancel(promptId: string, startingTurnId?: number): LoopAck<'prompt.canceled'> {
    const normal = this.normal.filter((message) => message.attributes?.promptId !== promptId);
    const notify = this.notifyEntries.filter((message) => message.attributes?.promptId !== promptId);
    const canceled = normal.length !== this.normal.length || notify.length !== this.notifyEntries.length;
    this.normal = normal;
    this.notifyEntries = notify;
    const ack: LoopAck<'prompt.canceled'> = {
      type: 'prompt.canceled',
      promptId,
      canceled,
      ...(startingTurnId === undefined ? {} : { startingTurnId }),
    };
    this.emit(ack);
    return ack;
  }

  queue(messages: readonly UserMessage[]): void {
    this.notifyEntries.push(...messages);
  }

  restore(pending: readonly QueuedItem[]): void {
    const restored: Inbox = { normal: [], notify: [], remind: [] };
    for (const item of pending) {
      if (item.kind === 'remind') restored.remind.push(item.message);
      else restored[item.kind].push(item.message);
    }
    this.normal = [...restored.normal, ...this.normal];
    this.notifyEntries = [...restored.notify, ...this.notifyEntries];
    this.reminders = [...restored.remind, ...this.reminders];
  }

  take(): MailboxTurn | undefined {
    const normalHead = this.normal[0];
    const head = normalHead ?? this.notifyEntries[0];
    if (head === undefined) return undefined;
    const kind = normalHead === undefined ? 'notify' as const : 'normal' as const;
    const remainingNotify = normalHead === undefined ? this.notifyEntries.slice(1) : this.notifyEntries;
    const promptOnly =
      head.attributes?.promptOnly === true ||
      remainingNotify.some((entry) => entry.attributes?.promptOnly !== true);
    this.normal = normalHead === undefined ? this.normal : this.normal.slice(1);
    this.notifyEntries = remainingNotify;
    const reminders = promptOnly ? [] : this.drainReminders();
    return {
      kind,
      pending: [
        { kind, message: head },
        ...reminders.map((message) => ({ kind: 'remind' as const, message })),
      ],
      promptOnly,
    };
  }

  drainReminders(): RemindMessage[] {
    const messages = this.reminders;
    this.reminders = [];
    return messages;
  }

  clearReminders(): void {
    this.reminders = [];
  }
}

type ActorMessage =
  | { readonly type: 'turn.start'; readonly turn: LiveTurn }
  | { readonly type: 'turn.started'; readonly turn: LiveTurn; readonly run: TurnStartingRun }
  | { readonly type: 'turn.append'; readonly turn: LiveTurn }
  | { readonly type: 'turn.appended'; readonly turn: LiveTurn; readonly appended: AppendedItem[] }
  | { readonly type: 'turn.finish'; readonly turn: LiveTurn }
  | { readonly type: 'turn.failed'; readonly turn: LiveTurn; readonly error: unknown }
  | { readonly type: 'step.start'; readonly turn: LiveTurn }
  | { readonly type: 'step.hooks'; readonly turn: LiveTurn; readonly step: StepState }
  | { readonly type: 'step.started'; readonly turn: LiveTurn; readonly step: StepState; readonly run: StepStartingRun }
  | { readonly type: 'step.after_starting'; readonly turn: LiveTurn; readonly step: StepState }
  | { readonly type: 'step.ending'; readonly turn: LiveTurn; readonly step: StepState }
  | { readonly type: 'step.ended'; readonly turn: LiveTurn; readonly step: StepState; readonly run: StepEndingRun }
  | { readonly type: 'step.finish'; readonly turn: LiveTurn; readonly step: StepState }
  | { readonly type: 'step.finished'; readonly turn: LiveTurn; readonly step: StepState }
  | { readonly type: 'request.start'; readonly turn: LiveTurn; readonly step: StepState }
  | { readonly type: 'llm.progress'; readonly turn: LiveTurn; readonly step: StepState; readonly event: LoopRequestProgress }
  | { readonly type: 'llm.completed'; readonly turn: LiveTurn; readonly step: StepState; readonly outcome: LlmOutcome }
  | { readonly type: 'batch.start'; readonly turn: LiveTurn; readonly step: StepState }
  | { readonly type: 'batch.started'; readonly turn: LiveTurn; readonly step: StepState; readonly run: ToolBatchStartingRun }
  | { readonly type: 'tools.start'; readonly turn: LiveTurn; readonly step: StepState }
  | { readonly type: 'tools.execute'; readonly turn: LiveTurn; readonly step: StepState; readonly slots: LiveTool[] }
  | { readonly type: 'tool.prepared'; readonly slot: LiveTool }
  | { readonly type: 'tool.responded'; readonly slot: LiveTool; readonly response: ToolExecutionResponse }
  | { readonly type: 'tool.failed'; readonly slot: LiveTool; readonly error: unknown }
  | { readonly type: 'tool.completed'; readonly slot: LiveTool; readonly result: ToolResult }
  | { readonly type: 'tool.detached_completed'; readonly slot: LiveTool; readonly outcome: AsyncToolOutcome; readonly completion: UserMessage }
  | { readonly type: 'tool.detached_rejected'; readonly slot: LiveTool; readonly outcome: AsyncToolOutcome; readonly completion: UserMessage }
  | { readonly type: 'tool.abort'; readonly toolCallId: string; readonly reason?: unknown }
  | { readonly type: 'acting.complete'; readonly turn: LiveTurn; readonly step: StepState }
  | { readonly type: 'abort.requested'; readonly turn?: LiveTurn; readonly reason?: unknown; readonly continueAfterAbort: boolean }
  | { readonly type: 'abort.expired'; readonly turn: LiveTurn }
  | { readonly type: 'continue'; readonly force: boolean }
  | { readonly type: 'close' }
  | { readonly type: 'close.expired'; readonly turn: LiveTurn }
  | {
    readonly type: 'close.detached';
    readonly completions: readonly { readonly slot: LiveTool; readonly outcome: AsyncToolOutcome; readonly message: UserMessage }[];
  }
  | { readonly type: 'close.failed'; readonly error: unknown };

class LoopActor implements Loop {
  readonly executor: LoopToolExecutor;
  readonly policy: PolicyRegistry;
  readonly waitForTasks: WaitForTasks;
  readonly requester: FullLoopLlmRequester;

  private readonly hook: Partial<LoopHooks>;
  private readonly root: AbortScope = createAbortScope();
  private readonly projection = loopProjection();
  private requestId: string | undefined;
  private mailbox: LoopMailbox;
  private readonly listeners = new Set<(event: LoopEmitted) => void>();
  private readonly idleWaiters = new Set<() => void>();
  private readonly messages: ActorMessage[] = [];
  private readonly events: LoopEmitted[] = [];
  private readonly completedTurns: LiveTurn[] = [];
  private readonly toolContext?: CreateLoopOptions['toolContext'];
  private readonly decorateTurnRequester?: CreateLoopOptions['decorateTurnRequester'];
  private readonly completionFactory?: CreateLoopOptions['completionMessage'];
  private readonly shouldQueueTaskNotification?: CreateLoopOptions['shouldQueueTaskNotification'];
  private readonly llmObserver?: CreateLoopOptions['llmObserver'];
  private readonly abortGraceMs: number;
  private readonly onListenerError?: CreateLoopOptions['onListenerError'];
  private phase: 'idle' | 'running' | 'closed' = 'idle';
  private held = true;
  private durable: LoopRecordState;
  private turn: LiveTurn | undefined;
  private step: StepState | undefined;
  private readonly tools = new Map<string, LiveTool>();
  private requesterTemplate: LoopRequester | undefined;
  private turnRequester: LoopRequester | undefined;
  private profile: LoopProfile | undefined;
  private requesterError: unknown;
  private toolsSettled = false;
  private revision = 0;
  private seq = 0;
  private kicking = false;
  private dispatching = false;
  private resetting = false;
  private closePending = false;
  private closeCompletion?: Deferred<void>;
  private completionContinuation?: () => void;
  private completionHandoff = false;

  constructor(options: CreateLoopOptions) {
    const input = options.input ?? {};
    const invalid = inputError(input);
    if (invalid !== undefined) throw new TypeError(invalid);
    this.revision = input.historyRevision ?? 0;
    const unfinished = input.unfinished;
    const profile = input.profile ?? {};
    this.durable = {
      ...this.projection.initial(),
      profile: {
        ...(profile.systemPrompt === undefined ? {} : { systemPrompt: profile.systemPrompt }),
        ...(profile.tools === undefined ? {} : { tools: [...profile.tools] }),
      },
      messages: [...(input.messages ?? [])],
      nextTurnId: Math.max(input.nextTurnId ?? 0, unfinished === undefined ? 0 : unfinished.turnId + 1),
      ...(unfinished === undefined ? {} : { unfinished: { ...unfinished } }),
    };
    this.mailbox = new LoopMailbox(input.inbox, (event) => {
      this.record(event);
    });
    this.requesterTemplate = options.requester;
    this.executor = options.executor;
    this.toolContext = options.toolContext;
    this.decorateTurnRequester = options.decorateTurnRequester;
    this.completionFactory = options.completionMessage;
    this.shouldQueueTaskNotification = options.shouldQueueTaskNotification;
    this.llmObserver = options.llmObserver;
    this.abortGraceMs = options.abortGraceMs ?? 2_500;
    this.onListenerError = options.onListenerError;
    this.hook = options.hook ?? {};
    this.policy = createPolicyRegistry();
    this.requester = createLoopRequester(
      () => {
        const base = this.requesterTemplate;
        if (!isFullLoopRequester(base)) throw new Error('loop has no full core requester');
        return base;
      },
      () => pairedRequestMessages(this.durable.messages),
      () => this.durable.profile,
      () => this.policy.asPolicy(),
    );
    this.waitForTasks = createWaitForTasks(() =>
      Array.from(this.tools.values()).filter((slot) => slot.detached && !slot.done),
    );
  }

  get state(): LoopState {
    const { profile, messages, nextTurnId, unfinished, danglingToolCallIds } = this.durable;
    const current = this.turn ?? (unfinished === undefined ? undefined : {
      id: unfinished.turnId,
      trigger: unfinished.trigger,
      step: unfinished.step,
      bypassMaxSteps: false,
    });
    return {
      status: this.phase === 'running' ? 'running' : unfinished !== undefined ? 'interrupted' : 'idle',
      held: this.held,
      resetting: this.resetting,
      inbox: this.mailbox.snapshot,
      profile,
      messages,
      nextTurnId,
      danglingToolCallIds,
      completionPending: this.hasPendingCompletions,
      ...(current === undefined ? {} : { turn: { id: current.id, trigger: current.trigger, step: current.step, bypassMaxSteps: current.bypassMaxSteps } }),
      calls: Array.from(this.tools.values(), (slot) => ({
        toolCall: slot.toolCall,
        turnId: slot.turnId,
        detached: slot.detached,
      })),
    };
  }

  get historyRevision(): number {
    return this.revision;
  }

  get baseRequester(): LoopRequester | undefined {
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
    this.durable = this.projection.reduce(this.durable, {
      seq: this.seq,
      time: 0,
      event: event as LoopRecord,
    });
    this.seq += 1;
    if (event.type === 'context.settled' && event.reason !== 'append') this.revision += 1;
    this.events.push(event);
    return event;
  }

  private post(message: ActorMessage): void {
    this.messages.push(message);
  }

  private complete<T>(
    turn: LiveTurn,
    promise: Promise<T>,
    done: (value: T) => ActorMessage,
    failed: (error: unknown) => ActorMessage = (error) => ({ type: 'turn.failed', turn, error }),
  ): void {
    void promise.then(
      (value) => {
        this.post(done(value));
        this.kickGuarded();
      },
      (error: unknown) => {
        this.post(failed(error));
        this.kickGuarded();
      },
    );
  }

  private reportError(error: unknown, event: LoopEmitted | undefined): void {
    if (this.onListenerError !== undefined) {
      try {
        this.onListenerError(error, event);
        return;
      } catch (handlerError) {
        log.warn({ err: error, handlerError, eventType: event?.type }, 'loop listener error handler failed');
        return;
      }
    }
    log.warn({ err: error, eventType: event?.type }, 'loop listener failed');
  }

  private kickGuarded(): void {
    try {
      this.kick();
    } catch (error) {
      this.reportError(error, undefined);
    }
  }

  private kick(): void {
    if (this.kicking || this.dispatching) return;
    this.kicking = true;
    try {
      while (true) {
        if (!this.resetting && !this.hasPendingCompletions && this.completionContinuation !== undefined) {
          const continuation = this.completionContinuation;
          this.completionContinuation = undefined;
          continuation();
          continue;
        }
        this.drainEvents();
        this.settleTurnCompletions();
        const message = this.messages.shift();
        if (message !== undefined) this.handle(message);
        else if (!this.schedule()) {
          this.drainEvents();
          this.settleTurnCompletions();
          break;
        }
      }
    } finally {
      this.kicking = false;
      this.settleIdle();
      this.settleClose();
    }
  }

  private drainEvents(): void {
    if (this.dispatching) return;
    this.dispatching = true;
    try {
      for (let event = this.events.shift(); event !== undefined; event = this.events.shift()) {
        for (const listener of Array.from(this.listeners)) {
          try {
            listener(event);
          } catch (error) {
            this.reportError(error, event);
          }
        }
      }
    } finally {
      this.dispatching = false;
    }
  }

  private settleTurnCompletions(): void {
    if (this.completedTurns.length === 0) return;
    const turns = this.completedTurns.splice(0);
    for (const turn of turns) {
      if (turn.completion === undefined) continue;
      if (turn.signal !== undefined && turn.onAbort !== undefined) {
        turn.signal.removeEventListener('abort', turn.onAbort);
      }
      turn.completion.resolve(turn.outcome ?? { type: 'aborted' });
    }
  }

  private settleIdle(): void {
    if (this.resetting || this.phase === 'running' || this.messages.length > 0 || this.events.length > 0 || this.hasPendingCompletions || this.canSchedule()) return;
    const waiters = Array.from(this.idleWaiters);
    this.idleWaiters.clear();
    for (const resolve of waiters) resolve();
  }

  private settleClose(): void {
    if (
      this.phase !== 'closed' ||
      this.turn !== undefined ||
      this.closePending ||
      this.messages.length > 0 ||
      this.events.length > 0
    ) return;
    this.closeCompletion?.resolve();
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

  private resolveContinuation(held: boolean): TurnContinuation | undefined {
    if (!this.open()) return undefined;
    if (this.hasFollowUpTurn(held)) return 'turn';
    return this.hasActiveBackgroundTasks ? 'background' : 'none';
  }

  private hasFollowUpTurn(held: boolean): boolean {
    if (!held && this.mailbox.hasTrigger) return true;
    for (const slot of this.tools.values()) {
      if (
        slot.completionPending === true &&
        (this.shouldQueueTaskNotification?.(slot.handler.taskId) ?? true)
      ) {
        return true;
      }
    }
    return false;
  }

  private canSchedule(): boolean {
    return !this.resetting && this.phase === 'idle' && !this.held && !this.hasPendingCompletions && this.mailbox.hasTrigger;
  }

  private schedule(): boolean {
    if (!this.canSchedule()) return false;
    this.closeUnfinished(this.mailbox.hasTrigger);
    const next = this.mailbox.take();
    if (next === undefined) return false;
    const bypass = next.pending.some((item) => item.kind !== 'remind' && item.message.attributes?.bypassMaxSteps === true);
    const turn = createTurn(this.root, {
      id: this.durable.nextTurnId,
      trigger: next.kind,
      step: 0,
      pending: next.pending,
      bypassMaxSteps: bypass,
      promptOnly: next.promptOnly ? true : undefined,
    });
    if (bypass) turn.bypassStep = turn.step + 2;
    this.activate(turn);
    return true;
  }

  private activate(turn: LiveTurn): void {
    this.requestId = undefined;
    this.phase = 'running';
    this.held = false;
    this.turn = turn;
    this.step = undefined;
    this.post({ type: 'turn.start', turn });
  }

  private releaseIntake(): void {
    if (!this.resetting) this.held = false;
    if (!this.kicking && !this.dispatching) this.schedule();
  }

  private abortRequest(): void {
    const turn = this.turn;
    const step = this.step;
    if (turn === undefined || step === undefined || turn.outcome?.type === 'aborted') return;
    if ((turn.phase !== 'stepStarting' && turn.phase !== 'requesting') || step.toolCallStreaming) return;
    step.steerRequested = true;
    step.scope.abort(STEERED);
    if (turn.phase === 'stepStarting') this.finishSteeredStep(turn, step);
  }

  private handle(message: ActorMessage): void {
    switch (message.type) {
      case 'turn.start':
        this.startTurn(message.turn);
        return;
      case 'turn.started':
        this.completeTurnStarting(message.turn, message.run);
        return;
      case 'turn.append':
        this.appendPending(message.turn);
        return;
      case 'turn.appended':
        this.completeAppending(message.turn, message.appended);
        return;
      case 'turn.finish':
        this.finishTurn(message.turn);
        return;
      case 'turn.failed':
        this.fail(message.turn, message.error);
        return;
      case 'step.start':
        this.startStep(message.turn);
        return;
      case 'step.hooks':
        this.startStepStarting(message.turn, message.step);
        return;
      case 'step.started':
        this.completeStepStarting(message.turn, message.step, message.run);
        return;
      case 'step.after_starting':
        this.afterStepStarting(message.turn, message.step);
        return;
      case 'step.ending':
        this.startStepEnding(message.turn, message.step);
        return;
      case 'step.ended':
        this.completeStepEnding(message.turn, message.step, message.run);
        return;
      case 'step.finish':
        this.finishStep(message.turn, message.step);
        return;
      case 'step.finished':
        this.afterStepFinished(message.turn, message.step);
        return;
      case 'request.start':
        this.startRequest(message.turn, message.step);
        return;
      case 'llm.progress':
        this.requestProgress(message.turn, message.step, message.event);
        return;
      case 'llm.completed':
        this.completeRequest(message.turn, message.step, message.outcome);
        return;
      case 'batch.start':
        this.startBatch(message.turn, message.step);
        return;
      case 'batch.started':
        this.completeBatchStarting(message.turn, message.step, message.run);
        return;
      case 'tools.start':
        this.startActing(message.turn, message.step);
        return;
      case 'tools.execute':
        this.executeTools(message.turn, message.step, message.slots);
        return;
      case 'tool.prepared':
        this.announceTool(message.slot);
        return;
      case 'tool.responded':
        this.respondToTool(message.slot, message.response);
        return;
      case 'tool.failed':
        this.failTool(message.slot, message.error);
        return;
      case 'tool.completed':
        this.completeTool(message.slot, message.result);
        return;
      case 'tool.detached_completed':
        this.completeDetached(message.slot, message.outcome, message.completion);
        return;
      case 'tool.detached_rejected':
        if (this.phase !== 'closed') this.completeDetached(message.slot, message.outcome, message.completion);
        return;
      case 'tool.abort':
        this.abortToolCall(message.toolCallId, message.reason);
        return;
      case 'acting.complete':
        this.completeActing(message.turn, message.step);
        return;
      case 'abort.requested':
        this.requestAbort(message.turn ?? this.turn, message.reason, message.continueAfterAbort);
        return;
      case 'abort.expired':
        this.expireAbort(message.turn);
        return;
      case 'continue':
        this.continueTurn(message.force);
        return;
      case 'close':
        this.closeRuntime();
        return;
      case 'close.expired':
        this.expireClose(message.turn);
        return;
      case 'close.detached':
        this.completeDetachedClose(message.completions);
        return;
      case 'close.failed':
        this.failClose(message.error);
    }
  }

  submit(message: UserMessage): LoopAck<'prompt.submitted'> | undefined {
    const normalized = normalizeUserMessage(message);
    this.check({ type: 'input.submit', message: normalized });
    if (!this.open()) return undefined;
    const ack = this.mailbox.submit(normalized);
    this.releaseIntake();
    this.kick();
    return ack;
  }

  notify(message: UserMessage): LoopAck<'prompt.notified'> | undefined {
    const normalized = normalizeUserMessage(message);
    this.check({ type: 'input.notify', message: normalized });
    if (!this.open()) return undefined;
    const ack = this.mailbox.notify(normalized);
    this.releaseIntake();
    this.kick();
    return ack;
  }

  notifyScoped(message: UserMessage): LoopAck<'prompt.notified'> | undefined {
    const normalized = normalizeUserMessage(message);
    this.check({ type: 'input.notify', message: normalized });
    if (!this.open()) return undefined;
    const ack = this.mailbox.notify(normalized);
    const turn = this.turn;
    if (turn !== undefined && turn.outcome === undefined && turn.phase === 'ending') {
      this.adoptNotify();
    } else {
      this.releaseIntake();
    }
    this.kick();
    return ack;
  }

  recordNotification(message: UserMessage): LoopAck<'prompt.notified'> | undefined {
    const normalized = normalizeUserMessage({
      ...message,
      attributes: { ...message.attributes, promptOnly: true },
    });
    this.check({ type: 'input.notify', message: normalized });
    if (!this.open()) return undefined;
    return this.mailbox.notify(normalized);
  }

  remind(...messages: readonly RemindMessage[]): LoopAck<'prompt.reminded'> | undefined {
    for (const message of messages) this.check({ type: 'input.remind', message });
    if (!this.open() || messages.length === 0) return undefined;
    const ack = this.mailbox.remind(messages);
    this.kick();
    return ack;
  }

  steer(promptIds: readonly string[], merged?: UserMessage): LoopAck<'prompt.steered'> | undefined {
    this.check({ type: 'input.steer', promptIds });
    if (!this.open()) return undefined;
    const ack = this.mailbox.steer(promptIds, merged);
    if ((ack.messages?.length ?? 0) > 0) {
      const steerable = this.canSteerInTurn();
      if (steerable) this.adoptSteered();
      else this.mailbox.queue(this.mailbox.takeSteered());
      this.releaseIntake();
      if (steerable) this.abortRequest();
    }
    this.kick();
    return ack;
  }

  sendNow(message: UserMessage): LoopAck<'prompt.notified'> | undefined;
  sendNow(promptIds: readonly string[]): void;
  sendNow(input: UserMessage | readonly string[]): LoopAck<'prompt.notified'> | undefined | void {
    const message = Array.isArray(input) ? undefined : input as UserMessage;
    if (message !== undefined) {
      const normalized = normalizeUserMessage(message);
      this.check({ type: 'input.notify', message: normalized });
      if (!this.open()) return undefined;
      const ack = this.mailbox.notify(normalized);
      const steerable = this.canSteerInTurn();
      if (steerable) this.adoptNotify();
      this.releaseIntake();
      if (steerable) this.abortRequest();
      this.kick();
      return ack;
    }
    this.sendNowQueued(input as readonly string[]);
  }

  sendNowQueued(promptIds: readonly string[]): void {
    this.check({ type: 'input.steer', promptIds });
    if (!this.open()) return;
    const ids = new Set(promptIds);
    if (ids.size !== promptIds.length) return;
    const inbox = this.mailbox.snapshot;
    const normal = new Set(inbox.normal.map((item) => item.attributes?.promptId));
    const notify = new Set(inbox.notify.map((item) => item.attributes?.promptId));
    if (![...ids].every((id) => normal.has(id) || notify.has(id))) return;
    const pending = promptIds.filter((id) => normal.has(id));
    if (pending.length > 0) this.mailbox.steer(pending);
    const steerable = this.canSteerInTurn();
    if (steerable) this.adoptSteered();
    else this.mailbox.queue(this.mailbox.takeSteered());
    this.releaseIntake();
    if (steerable) this.abortRequest();
    this.kick();
  }

  private canSteerInTurn(): boolean {
    const turn = this.turn;
    return turn !== undefined && turn.outcome === undefined;
  }

  private adoptSteered(): void {
    const steered = this.mailbox.takeSteered();
    if (steered.length === 0) return;
    if (this.turn === undefined) {
      this.mailbox.queue(steered);
      return;
    }
    this.turn.pending.push(...steered.map((message) => ({ kind: 'notify' as const, message })));
  }

  private adoptNotify(): void {
    if (this.turn === undefined) return;
    const pending = this.mailbox.takeNotify();
    if (pending.length === 0) return;
    this.turn.pending.push(...pending.map((message) => ({ kind: 'notify' as const, message })));
  }

  cancel(
    promptId: string,
    options?: Parameters<Loop['cancel']>[1],
  ): LoopAck<'prompt.canceled'> | undefined {
    this.check({ type: 'input.cancel', promptId });
    if (!this.open()) return undefined;
    const turn = options?.includeStarting === true ? this.turn : undefined;
    if (
      turn?.pending.some(
        (item) => item.kind !== 'remind' && item.message.attributes?.promptId === promptId,
      )
    ) {
      const startingTurnId = turn.announced ? undefined : turn.id;
      if (startingTurnId !== undefined) turn.cancelledBeforeStart = true;
      this.requestAbort(turn, undefined, !this.held);
      return this.mailbox.cancel(promptId, startingTurnId);
    }
    const ack = this.mailbox.cancel(promptId);
    this.kick();
    return ack;
  }

  start(): void {
    if (!this.open()) return;
    this.held = false;
    this.schedule();
    this.kick();
  }

  resume(): void {
    if (this.durable.unfinished === undefined || !isResumable(this.durable)) return;
    this.continue();
  }

  continue(options?: { readonly force?: boolean }): void {
    if (!this.open()) return;
    this.post({ type: 'continue', force: options?.force === true });
    this.kick();
  }

  abort(reason?: unknown, options?: { readonly continue?: boolean }): void {
    if (!this.open()) return;
    this.post({ type: 'abort.requested', reason, continueAfterAbort: options?.continue === true });
    this.kick();
  }

  abortTool(toolCallId: string, reason?: unknown): void {
    this.check({ type: 'input.abort_tool', toolCallId });
    if (!this.open()) return;
    this.post({ type: 'tool.abort', toolCallId, reason });
    this.kick();
  }

  detachTool(toolCallId: string, text?: string, completion?: ToolCompletionFactory): void {
    this.check({ type: 'input.detach_tool', toolCallId });
    if (!this.open()) return;
    for (const slot of Array.from(this.tools.values())) {
      if (slot.toolCall.id === toolCallId && !slot.detached) {
        slot.completion = completion;
        const acknowledgement = text ?? `moved to background by the user: ${slot.toolCall.name} (tool_call_id=${toolCallId})`;
        const response = slot.handler.detach(acknowledgement, {
          content: [{ type: 'text', text: acknowledgement }],
        });
        if (response !== undefined) this.post({ type: 'tool.responded', slot, response });
      }
    }
    this.kick();
  }

  async reset(prepare: () => Promise<LoopInput>): Promise<void> {
    if (!this.open() || this.resetting || this.phase !== 'idle') {
      throw new Error('Loop reset requires an idle open loop');
    }
    const held = this.held;
    const liveToolCallIds = new Set(
      Array.from(this.tools.values()).filter((slot) => slot.detached).map((slot) => slot.toolCall.id),
    );
    this.resetting = true;
    this.held = true;
    try {
      this.kick();
      if (!this.open()) return;
      const input = await prepare();
      if (!this.open()) return;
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
        profile: {
          ...(profile.systemPrompt === undefined ? {} : { systemPrompt: profile.systemPrompt }),
          ...(profile.tools === undefined ? {} : { tools: [...profile.tools] }),
        },
        messages: [...(input.messages ?? [])],
        nextTurnId,
        ...(unfinished === undefined ? {} : { unfinished: { ...unfinished } }),
      };
      this.revision = revision;
      this.mailbox = new LoopMailbox({ normal, notify, remind }, (event) => {
        this.record(event);
      });
      this.turn = undefined;
      this.step = undefined;
      this.turnRequester = undefined;
      this.profile = undefined;
      this.requesterError = undefined;
      this.toolsSettled = false;
      this.completionHandoff = false;
      this.completionContinuation = undefined;
      this.held = true;
    } catch (error) {
      this.held = held;
      throw error;
    } finally {
      this.resetting = false;
      this.kick();
    }
  }

  setRequester(requester: LoopRequester | undefined): void {
    if (!this.open()) return;
    this.requesterTemplate = requester;
  }

  setContext(messages: Message[], reason?: string): LoopAck<'context.settled' | 'context.rejected'> | undefined {
    this.check({ type: 'input.set_context', messages });
    if (!this.open()) return undefined;
    if (!this.editable() && reason !== 'compaction' && reason !== 'clear' && reason !== 'context.clear') {
      const ack = this.record({ type: 'context.rejected', messages, reason });
      this.kick();
      return ack;
    }
    if (reason === 'compaction') this.mailbox.clearReminders();
    const ack = this.record({ type: 'context.settled', messages, reason });
    this.kick();
    return ack;
  }

  private editable(): boolean {
    if (this.phase === 'running') return this.turn?.phase === 'ending' || this.turn?.phase === 'stepStarting';
    return this.phase === 'idle' && this.durable.unfinished === undefined;
  }

  setSystemPrompt(systemPrompt: string): LoopAck<'system_prompt.settled'> | undefined {
    this.check({ type: 'input.set_system_prompt', systemPrompt });
    if (!this.open()) return undefined;
    const ack = this.record({ type: 'system_prompt.settled', systemPrompt });
    this.kick();
    return ack;
  }

  subscribe(listener: (event: LoopEmitted) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  wait<T extends LoopEmitted['type']>(type: T, opts?: WaitOpts<LoopAck<T>>): Promise<LoopAck<T>> {
    return waitEvent<LoopAck<T>>(
      (handler) =>
        this.subscribe((event) => {
          if (event.type === type) handler(event as LoopAck<T>);
        }),
      opts,
    );
  }

  runTurn(message: UserMessage, opts?: { readonly signal?: AbortSignal }): Promise<TurnOutcome> {
    const signal = opts?.signal;
    if (signal?.aborted) return Promise.resolve({ type: 'aborted', reason: signal.reason });
    try {
      this.check({ type: 'input.run_turn', message });
      if (!this.open() || this.phase !== 'idle') {
        return Promise.reject(new Error('runTurn is only accepted while idle'));
      }
      const completion = turnCompletion();
      this.closeUnfinished(true);
      const turn = createTurn(this.root, {
        id: this.durable.nextTurnId,
        trigger: 'normal',
        step: 0,
        pending: [
          { kind: 'normal', message },
          ...this.mailbox.drainReminders().map((reminder) => ({ kind: 'remind' as const, message: reminder })),
        ],
        bypassMaxSteps: message.attributes?.bypassMaxSteps === true,
        completion,
        ...(signal === undefined ? {} : { signal }),
      });
      if (signal !== undefined) {
        turn.onAbort = () => {
          if (this.turn !== turn || !this.open()) return;
          this.post({ type: 'abort.requested', turn, reason: signal.reason, continueAfterAbort: false });
          this.kickGuarded();
        };
        signal.addEventListener('abort', turn.onAbort, { once: true });
      }
      this.record({ type: 'prompt.submitted', message });
      this.activate(turn);
      this.kick();
      return completion.promise;
    } catch (error) {
      return Promise.reject(error);
    }
  }

  waitForIdle(): Promise<void> {
    if (
      !this.resetting &&
      this.phase !== 'running' &&
      !this.kicking &&
      !this.dispatching &&
      this.messages.length === 0 &&
      this.events.length === 0 &&
      !this.hasPendingCompletions &&
      !this.canSchedule()
    ) return Promise.resolve();
    return new Promise((resolve) => {
      this.idleWaiters.add(resolve);
    });
  }

  close(): Promise<void> {
    if (this.closeCompletion !== undefined) return this.closeCompletion.promise;
    const completion = deferred<void>();
    this.closeCompletion = completion;
    try {
      this.post({ type: 'close' });
      this.kick();
    } catch (error) {
      completion.reject(error);
    }
    return completion.promise;
  }

  private isCurrent(turn: LiveTurn): boolean {
    return this.turn === turn && this.phase === 'running';
  }

  private isCurrentStep(turn: LiveTurn, step: StepState, phase?: LiveTurn['phase']): boolean {
    return this.isCurrent(turn) && this.step === step && (phase === undefined || turn.phase === phase);
  }

  private announceTurn(turn: LiveTurn): void {
    if (turn.announced || turn.cancelledBeforeStart === true) return;
    turn.announced = true;
    if (turn.resumed === true) this.record({ type: 'turn.resumed', turnId: turn.id, step: turn.step });
    else this.record({
      type: 'turn.started',
      turnId: turn.id,
      trigger: turn.trigger,
      promptOnly: turn.promptOnly,
      message: turn.pending.find((item): item is Extract<QueuedItem, { kind: 'normal' | 'notify' }> => item.kind !== 'remind')?.message,
    });
  }

  private report(
    point: HookPoint,
    turn: LiveTurn,
    reports: readonly HookFailureReport[],
    notify: boolean,
  ): void {
    const messages: UserMessage[] = [];
    for (const { failure, message } of reports) {
      this.record(hookFailedEvent(point, turn.id, turn.step, failure));
      this.record({ type: 'prompt.notified', message });
      messages.push(message);
      failure.suspend?.();
    }
    if (notify) {
      this.mailbox.queue(messages);
      this.held = false;
      this.schedule();
    }
  }

  private releaseTurn(turn: LiveTurn, outcome: TurnOutcome): void {
    const pending = turn.pending;
    turn.pending = [];
    turn.outcome = outcome;
    this.mailbox.restore(pending);
    this.held = true;
  }

  private settleBlockedTurn(
    turn: LiveTurn,
    outcome: Extract<TurnOutcome, { type: 'blocked' }>,
  ): void {
    const pending = turn.pending;
    turn.pending = [];
    turn.outcome = outcome;
    this.mailbox.restore(pending.filter((item) => item.kind === 'notify'));
    const reminders = [
      ...pending.flatMap((item) => item.kind === 'remind' ? [item.message] : []),
      ...this.mailbox.drainReminders(),
    ];
    this.held = true;
    this.announceTurn(turn);
    for (const item of pending) {
      if (item.kind === 'normal') {
        this.record({ type: 'message.appended', turnId: turn.id, step: 0, source: 'normal', message: item.message });
      }
    }
    for (const message of reminders) {
      this.record({ type: 'message.appended', turnId: turn.id, step: 0, source: 'remind', message });
    }
  }

  private requestAbort(turn: LiveTurn | undefined, reason: unknown, continueAfterAbort: boolean): void {
    if (turn === undefined) {
      if (this.phase === 'idle') this.closeUnfinished(this.hasFollowUpTurn(this.held));
      return;
    }
    if (!this.isCurrent(turn)) return;
    if (turn.outcome?.type === 'aborted') {
      if (turn.abortGrace !== undefined) return;
      this.post({ type: 'abort.expired', turn });
      return;
    }
    turn.continueAfterAbort = continueAfterAbort || turn.continueAfterAbort === true;
    this.releaseTurn(turn, { type: 'aborted', reason });
    if (this.step !== undefined) this.step.outcome = { type: 'aborted', reason };
    turn.scope.abort(reason);
    for (const slot of this.tools.values()) {
      if (slot.turnId === turn.id && slot.step === turn.step && !slot.detached && !slot.done) {
        void slot.handler.stop(reason);
      }
    }
    if (turn.phase === 'requesting') {
      this.armAbortGrace(turn);
      return;
    }
    if (turn.phase === 'acting') {
      this.armAbortGrace(turn);
      if (this.step !== undefined) {
        this.settleUnstartedTools(turn, this.step, reason);
        if (allSettled(this.step)) this.post({ type: 'acting.complete', turn, step: this.step });
      }
      return;
    }
    if (turn.phase === 'batching') {
      this.armAbortGrace(turn);
      return;
    }
    this.post({ type: 'abort.expired', turn });
  }

  private armAbortGrace(turn: LiveTurn): void {
    if (turn.abortGrace !== undefined) return;
    turn.abortGrace = setTimeout(() => {
      this.post({ type: 'abort.expired', turn });
      this.kickGuarded();
    }, this.abortGraceMs);
  }

  private expireAbort(turn: LiveTurn): void {
    if (!this.isCurrent(turn) || turn.outcome?.type !== 'aborted') return;
    const step = this.step;
    if (turn.phase === 'requesting' && step !== undefined) {
      this.completeRequest(turn, step, { type: 'aborted', message: null, usage: undefined, reason: undefined });
      return;
    }
    if (turn.phase === 'acting' || turn.phase === 'batching') {
      this.settleToolsAndFinish(turn, true);
      return;
    }
    this.post({ type: 'turn.finish', turn });
  }

  private fail(turn: LiveTurn, error: unknown): void {
    if (this.turn !== turn) return;
    turn.outcome = { type: 'failed', error };
    if (this.step !== undefined) this.step.outcome = { type: 'failed', error };
    this.finishTurn(turn);
  }

  private startTurn(turn: LiveTurn): void {
    if (!this.isCurrent(turn)) return;
    if (turn.outcome?.type === 'aborted') {
      this.post({ type: 'turn.finish', turn });
      return;
    }
    const profile = this.durable.profile;
    this.profile = {
      ...profile,
      tools: profile.tools === undefined ? undefined : [...profile.tools],
    };
    this.toolsSettled = false;
    try {
      const template = this.requesterTemplate;
      const requester = (template as LoopLlmRequester | undefined)?.snapshot?.() ?? template;
      this.turnRequester = isFullLoopRequester(requester)
        ? (this.decorateTurnRequester?.(requester) ?? requester)
        : requester;
      this.requesterError = undefined;
    } catch (error) {
      this.turnRequester = undefined;
      this.requesterError = error;
    }
    if (turn.resumed === true) {
      this.announceTurn(turn);
      if (this.mailbox.hasNotify) turn.outcome = { type: 'done', cause: { by: 'loop', reason: 'notify' } };
      this.post({ type: turn.outcome?.type === 'done' ? 'turn.finish' : 'step.start', turn });
      return;
    }
    this.complete(turn, this.turnStarting(turn), (run) => ({ type: 'turn.started', turn, run }));
  }

  private async turnStarting(turn: LiveTurn): Promise<TurnStartingRun> {
    try {
      return await runTurnStarting(
        this.hook,
        { turnId: turn.id, trigger: turn.trigger, pending: turn.pending },
        turn.scope.signal,
      );
    } catch (error) {
      return { failures: [runtimeFailure(error)] };
    }
  }

  private completeTurnStarting(turn: LiveTurn, run: TurnStartingRun): void {
    if (!this.isCurrent(turn)) return;
    const blocked = run.blocked;
    const reports = hookFailureReports('turn.starting', run.failures);
    turn.pending.push(...reports.map(({ message }) => ({ kind: 'notify' as const, message })));
    this.report('turn.starting', turn, reports, false);
    if (blocked !== undefined) {
      this.settleBlockedTurn(turn, { type: 'blocked', at: 'turn.starting', cause: blocked });
      this.post({ type: 'turn.finish', turn });
    } else {
      this.announceTurn(turn);
      this.post({ type: 'turn.append', turn });
    }
  }

  private appendPending(turn: LiveTurn): void {
    if (!this.isCurrent(turn)) return;
    turn.phase = 'appending';
    this.complete(turn, this.appendPendingItems(turn), (appended) => ({ type: 'turn.appended', turn, appended }));
  }

  private async appendPendingItems(turn: LiveTurn): Promise<AppendedItem[]> {
    const items = turn.pending;
    const appended: AppendedItem[] = [];
    try {
      for (const item of items) {
        const run = await runMessageAppending(
          this.hook,
          { turnId: turn.id, step: turn.step, item },
          turn.scope.signal,
        );
        appended.push({ source: item.kind, message: run.message, ...(run.blocked === undefined ? {} : { blocked: run.blocked }) });
        for (const failure of run.failures) {
          appended.push({ source: 'notify', message: hookFailureMessage('message.appending', failure.error), failure });
        }
      }
    } catch (error) {
      appended.length = 0;
      appended.push(...items.map((item) => ({ source: item.kind, message: item.message })));
      appended.push({
        source: 'notify',
        message: hookFailureMessage('message.appending', error),
        failure: runtimeFailure(error),
      });
    }
    return appended;
  }

  private completeAppending(turn: LiveTurn, appended: AppendedItem[]): void {
    if (!this.isCurrent(turn)) return;
    turn.pending = [];
    for (const item of appended) {
      if ('failure' in item) this.report('message.appending', turn, [{ failure: item.failure, message: item.message }], false);
      this.record({
        type: 'message.appended',
        turnId: turn.id,
        step: turn.step,
        source: item.source,
        message: item.message,
        ...('blocked' in item && item.blocked !== undefined ? { blocked: item.blocked } : {}),
      });
    }
    this.post({ type: 'step.start', turn });
  }

  private startStep(turn: LiveTurn): void {
    if (!this.isCurrent(turn)) return;
    if (turn.outcome?.type === 'aborted') {
      this.post({ type: 'turn.finish', turn });
      return;
    }
    const step: StepState = {
      id: randomUUID(),
      scope: withAbort(turn.scope.signal),
      steerRequested: false,
      toolCallStreaming: false,
      calls: [],
      settled: {},
    };
    turn.step += 1;
    turn.phase = 'stepStarting';
    this.step = step;
    if (turn.promptOnly === true) {
      step.outcome = { type: 'done', cause: { by: 'loop', reason: 'prompt_only' } };
      turn.outcome = step.outcome;
      this.post({ type: 'step.finish', turn, step });
      return;
    }
    this.record({ type: 'step.started', turnId: turn.id, step: turn.step, stepId: step.id });
    this.post({ type: 'step.hooks', turn, step });
  }

  private startStepStarting(turn: LiveTurn, step: StepState): void {
    if (!this.isCurrentStep(turn, step, 'stepStarting')) return;
    if (this.finishSteeredStep(turn, step)) return;
    this.complete(turn, this.stepStarting(turn, step), (run) => ({ type: 'step.started', turn, step, run }));
  }

  private async stepStarting(turn: LiveTurn, step: StepState): Promise<StepStartingRun> {
    try {
      return await runStepStarting(
        this.hook,
        {
          turnId: turn.id,
          step: turn.step,
          messages: this.durable.messages,
          profile: this.durable.profile,
        },
        step.scope.signal,
      );
    } catch (error) {
      return { messages: this.durable.messages, failures: [runtimeFailure(error)] };
    }
  }

  private finishSteeredStep(turn: LiveTurn, step: StepState): boolean {
    if (!step.steerRequested || turn.outcome?.type === 'aborted') return false;
    step.outcome = { type: 'continue', cause: STEERED };
    turn.phase = 'ending';
    this.post({ type: 'step.finish', turn, step });
    return true;
  }

  private completeStepStarting(turn: LiveTurn, step: StepState, run: StepStartingRun): void {
    if (!this.isCurrentStep(turn, step, 'stepStarting')) return;
    if (this.finishSteeredStep(turn, step)) return;
    const reports = hookFailureReports('step.starting', run.failures);
    if (run.rewrittenBy !== undefined) {
      this.record({ type: 'context.settled', messages: [...run.messages], reason: run.rewrittenBy });
    }
    this.report('step.starting', turn, reports, true);
    if (run.blocked !== undefined) {
      step.outcome = { type: 'blocked', at: 'step.starting', cause: run.blocked };
      turn.outcome = step.outcome;
    } else if (turn.promptOnly === true) {
      step.outcome = { type: 'done', cause: { by: 'loop', reason: 'prompt_only' } };
      turn.outcome = step.outcome;
    } else {
      turn.phase = 'requesting';
    }
    this.post({ type: 'step.after_starting', turn, step });
  }

  private afterStepStarting(turn: LiveTurn, step: StepState): void {
    if (!this.isCurrentStep(turn, step)) return;
    if (step.outcome?.type === 'blocked' || turn.promptOnly === true) {
      this.post({ type: 'step.finish', turn, step });
      return;
    }
    if (this.finishSteeredStep(turn, step)) return;
    if (this.deferForRequest(turn, step, () => this.afterStepStarting(turn, step))) return;
    this.appendReminders(turn, step);
    if (this.turnRequester === undefined || this.profile === undefined) {
      this.fail(turn, this.requesterError ?? new Error('loop has no requester'));
      return;
    }
    if (!this.toolsSettled) {
      this.toolsSettled = true;
      if (this.profile.tools !== undefined) this.record({ type: 'tools.settled', tools: [...this.profile.tools] });
    }
    this.post({ type: 'request.start', turn, step });
  }

  flushReminders(): void {
    if (!this.open()) return;
    const messages = this.mailbox.drainReminders();
    for (const message of messages) {
      this.record({
        type: 'message.appended',
        turnId: this.turn?.id ?? this.durable.nextTurnId,
        step: this.turn?.step ?? 0,
        source: 'remind',
        message,
      });
    }
    this.kick();
  }

  private appendReminders(turn: LiveTurn, step: StepState): void {
    if (!this.isCurrentStep(turn, step, 'requesting')) return;
    const messages = this.mailbox.drainReminders();
    for (const message of messages) {
      this.record({ type: 'message.appended', turnId: turn.id, step: turn.step, source: 'remind', message });
    }
  }

  private startRequest(turn: LiveTurn, step: StepState): void {
    if (!this.isCurrentStep(turn, step, 'requesting')) return;
    if (this.finishSteeredStep(turn, step)) return;
    if (this.deferForRequest(turn, step, () => this.startRequest(turn, step))) return;
    const requester = this.turnRequester;
    const profile = this.profile;
    if (requester === undefined || profile === undefined) {
      this.fail(turn, this.requesterError ?? new Error('loop has no requester'));
      return;
    }
    const outcome = runLoopRequest(
      requester,
      {
        turnId: turn.id,
        step: turn.step,
        messages: this.durable.messages,
        profile,
        policy: this.policy.asPolicy(),
        signal: step.scope.signal,
        ...(this.llmObserver === undefined ? {} : { observer: this.llmObserver }),
      },
      (event) => {
        this.post({ type: 'llm.progress', turn, step, event });
        this.kickGuarded();
      },
    );
    this.complete(turn, outcome, (result) => ({ type: 'llm.completed', turn, step, outcome: result }));
  }

  private requestProgress(turn: LiveTurn, step: StepState, event: LoopRequestProgress): void {
    if (!this.isCurrentStep(turn, step, 'requesting')) return;
    if (event.type === 'llm.delta.request_id') this.requestId = event.requestId;
    if (event.type === 'llm.delta.part') {
      if (event.part.type === 'function' || event.part.type === 'tool_call_part') {
        step.toolCallStreaming = true;
      } else {
        const part = event.part as ContentPart;
        if (step.partialMessage === undefined || step.partialMessage === null) {
          const content = [part];
          step.partialContent = content;
          step.partialMessage = { role: 'assistant', content, toolCalls: [], attributes: { partial: true } };
        } else if (step.partialContent !== undefined) {
          step.partialContent.push(part);
        } else {
          const content = [...step.partialMessage.content, part];
          step.partialContent = content;
          step.partialMessage = { ...step.partialMessage, content };
        }
      }
    }
    if (turn.outcome?.type === 'aborted') {
      if (event.type === 'llm.delta.part') this.record({ ...event, turnId: turn.id, step: turn.step });
      return;
    }
    if (event.type === 'llm.retry') {
      const message = event.message;
      if (message !== undefined && message !== null) {
        this.record({ type: 'message.appended', turnId: turn.id, step: turn.step, source: 'partial', message });
        step.partialMessage = message;
        step.partialContent = undefined;
      }
    }
    this.record({ ...event, turnId: turn.id, step: turn.step });
  }

  private completeRequest(turn: LiveTurn, step: StepState, outcome: LlmOutcome): void {
    if (!this.isCurrentStep(turn, step, 'requesting')) return;
    step.llm = outcome;
    if (typeof outcome.requestId === 'string') this.requestId = outcome.requestId;
    const toolCalls = outcome.type === 'done' ? outcome.message.toolCalls : [];
    step.calls.push(
      ...toolCalls.map((toolCall, index) => ({ key: `${turn.id}:${turn.step}:${index}`, toolCall })),
    );
    this.record({ type: 'llm.ended', turnId: turn.id, step: turn.step, outcome });
    const message = outcome.message;
    if (outcome.type === 'aborted') {
      const preserved = step.partialMessage ?? message;
      if (preserved !== undefined && preserved !== null) {
        const content = preserved.content.filter(meaningfulPart);
        if (content.length > 0) {
          this.record({
            type: 'message.appended',
            turnId: turn.id,
            step: turn.step,
            source: 'partial',
            message: { ...preserved, content },
          });
        }
      }
    } else if (message !== undefined && message !== null && step.partialMessage !== message) {
      this.record({
        type: 'message.appended',
        turnId: turn.id,
        step: turn.step,
        source: outcome.type === 'failed' ? 'partial' : 'llm',
        message,
      });
    }
    step.partialMessage = undefined;
    step.partialContent = undefined;
    if (this.finishSteeredStep(turn, step)) return;
    if (toolCalls.length > 0) {
      turn.phase = 'batching';
      this.post({ type: 'batch.start', turn, step });
    } else {
      if (turn.outcome?.type !== 'aborted') turn.phase = 'ending';
      this.post({ type: turn.outcome?.type === 'aborted' ? 'step.finish' : 'step.ending', turn, step });
    }
  }

  private startBatch(turn: LiveTurn, step: StepState): void {
    if (!this.isCurrentStep(turn, step, 'batching')) return;
    if (turn.outcome?.type === 'aborted') {
      this.post({ type: 'tools.start', turn, step });
      return;
    }
    this.complete(turn, this.batchStarting(turn, step), (run) => ({ type: 'batch.started', turn, step, run }));
  }

  private async batchStarting(turn: LiveTurn, step: StepState): Promise<ToolBatchStartingRun> {
    try {
      return await runToolBatchStarting(
        this.hook,
        {
          turnId: turn.id,
          step: turn.step,
          toolCalls: step.calls.map((call) => call.toolCall),
        },
        turn.scope.signal,
      );
    } catch (error) {
      return { failures: [runtimeFailure(error)] };
    }
  }

  private completeBatchStarting(turn: LiveTurn, step: StepState, run: ToolBatchStartingRun): void {
    if (!this.isCurrentStep(turn, step, 'batching')) return;
    const reports = hookFailureReports('tool.batch-starting', run.failures);
    if (run.blocked !== undefined) {
      const blocked = run.blocked;
      for (const { key, toolCall } of step.calls) {
        const outcome = blockedToolOutcome(toolCall, blocked.cause, blocked.result);
        this.record({ type: 'tool.started', turnId: turn.id, step: turn.step, toolCall });
        this.record({ type: 'tool.ended', turnId: turn.id, step: turn.step, toolCallId: toolCall.id, outcome, detached: false });
        step.settled[key] = outcome.message;
      }
    }
    this.report('tool.batch-starting', turn, reports, true);
    turn.phase = 'acting';
    this.post({ type: 'tools.start', turn, step });
  }

  private startActing(turn: LiveTurn, step: StepState): void {
    if (!this.isCurrentStep(turn, step, 'acting')) return;
    const slots: LiveTool[] = [];
    step.nextCallIndex = 0;
    step.stopTurn = false;
    if (turn.outcome?.type === 'aborted') {
      this.settleUnstartedTools(turn, step, turn.outcome.reason);
    } else {
      const first = this.nextToolCall(step);
      if (first !== undefined) slots.push(this.startToolCall(turn, step, first));
    }
    this.post({ type: 'tools.execute', turn, step, slots });
  }

  private nextToolCall(step: StepState): StepState['calls'][number] | undefined {
    let index = step.nextCallIndex ?? 0;
    while (index < step.calls.length) {
      const call = step.calls[index++]!;
      step.nextCallIndex = index;
      if (step.settled[call.key] === undefined) return call;
    }
    step.nextCallIndex = index;
    return undefined;
  }

  private startToolCall(turn: LiveTurn, step: StepState, call: StepState['calls'][number]): LiveTool {
    const context: LoopToolContext = {
      origin: 'loop',
      turnId: turn.id,
      step: turn.step,
      ...this.toolContext?.(turn.id),
    };
    const handler = this.executor.execute(call.toolCall, context);
    const slot: LiveTool = {
      key: call.key,
      toolCall: call.toolCall,
      turnId: turn.id,
      step: turn.step,
      handler,
      detached: false,
      announced: false,
      responded: false,
      done: false,
      waiters: new Set(),
    };
    this.tools.set(call.key, slot);
    return slot;
  }

  private executeTools(turn: LiveTurn, step: StepState, slots: LiveTool[]): void {
    if (!this.isCurrentStep(turn, step, 'acting')) return;
    for (const slot of slots) this.executeTool(slot);
    if (slots.length === 0) this.advanceTools(turn, step);
  }

  private advanceTools(turn: LiveTurn, step: StepState): void {
    if (this.turn !== turn || this.step !== step || turn.phase !== 'acting') return;
    if (step.stopTurn === true || step.skipBatch === true) {
      this.skipPendingTools(turn, step);
    } else {
      const next = this.nextToolCall(step);
      if (next !== undefined) {
        this.executeTool(this.startToolCall(turn, step, next));
        return;
      }
    }
    if (allSettled(step)) this.post({ type: 'acting.complete', turn, step });
  }

  private skipPendingTools(turn: LiveTurn, step: StepState): void {
    let call = this.nextToolCall(step);
    while (call !== undefined) {
      this.record({ type: 'tool.started', turnId: turn.id, step: turn.step, toolCall: call.toolCall });
      const error = {
        outcome: 'failed' as const,
        type: 'rejected' as const,
        phase: 'starting' as const,
        reason: 'Skipped after a tool result asked to stop the turn.',
      };
      const result: ToolResult = {
        toolCallId: call.toolCall.id,
        content: [{ type: 'text', text: 'Tool skipped because a previous tool call stopped the turn.' }],
        outcome: { type: 'failed', error },
      };
      const outcome = { type: 'failed' as const, message: toolOutcomeMessage(call.toolCall, result), error };
      this.record({ type: 'tool.ended', turnId: turn.id, step: turn.step, toolCallId: call.toolCall.id, outcome, detached: false });
      settle(step, call.key, outcome);
      call = this.nextToolCall(step);
    }
  }

  private executeTool(slot: LiveTool): void {
    const prepared = (): void => {
      this.post({ type: 'tool.prepared', slot });
      this.kickGuarded();
    };
    const unsubscribe = slot.handler.observe((event) => {
      if (event.type !== 'change') return;
      const snapshot = event.snapshot;
      if (
        snapshot.phase === 'execute' ||
        snapshot.status === 'success' ||
        snapshot.status === 'failed' ||
        snapshot.status === 'aborted'
      ) prepared();
    });
    void Promise.resolve(slot.handler).then((response) => {
      this.post({ type: 'tool.responded', slot, response });
      this.kickGuarded();
    }, (error: unknown) => {
      unsubscribe();
      this.post({ type: 'tool.failed', slot, error });
      this.kickGuarded();
    });
    void slot.handler.wait().then((result) => {
      unsubscribe();
      this.post({ type: 'tool.completed', slot, result });
      this.kickGuarded();
    }, (error: unknown) => {
      unsubscribe();
      this.post({ type: 'tool.failed', slot, error });
      this.kickGuarded();
    });
  }

  private announceTool(slot: LiveTool): void {
    if (slot.announced || slot.done) return;
    slot.announced = true;
    const prepared = slot.handler.snapshot().prepared as { display?: { kind: string } } | undefined;
    this.record({
      type: 'tool.started',
      taskId: slot.handler.taskId,
      turnId: slot.turnId,
      step: slot.step,
      toolCall: slot.toolCall,
      args: slot.handler.snapshot().args,
      display: prepared?.display,
    });
  }

  private failTool(slot: LiveTool, error: unknown): void {
    if (slot.done) return;
    slot.responded = true;
    slot.done = true;
    this.tools.delete(slot.key);
    this.notifyTool(slot);
    const turn = this.turn;
    const step = this.step;
    if (turn?.id !== slot.turnId || turn.step !== slot.step || step === undefined) return;
    step.outcome = { type: 'failed', error };
    step.settled[slot.key] = null;
    this.advanceTools(turn, step);
  }

  private respondToTool(slot: LiveTool, response: ToolExecutionResponse): void {
    if (slot.responded) return;
    slot.responded = true;
    if (isToolDetachAck(response)) {
      slot.detached = true;
      const outcome = {
        type: 'succeeded' as const,
        message: toolOutcomeMessage(slot.toolCall, response, true),
      };
      this.record({
        type: 'tool.ended',
        taskId: slot.handler.taskId,
        turnId: slot.turnId,
        step: slot.step,
        toolCallId: slot.toolCall.id,
        outcome,
        detached: true,
      });
    } else {
      slot.result = response;
      const outcome = toolOutcomeOf(slot);
      this.record({
        type: 'tool.ended',
        taskId: slot.handler.taskId,
        turnId: slot.turnId,
        step: slot.step,
        toolCallId: slot.toolCall.id,
        outcome,
        detached: false,
        result: {
          output: response.content.every((part) => part.type === 'text')
            ? response.content.map((part) => (part.type === 'text' ? part.text : '')).join('')
            : response.content,
          isError: response.outcome.type === 'success' ? undefined : true,
          stopTurn: response.stopTurn === true ? true : undefined,
          stopTurnReason: response.stopTurnReason,
        },
      });
    }
    const turn = this.turn;
    const step = this.step;
    if (turn?.id !== slot.turnId || turn.step !== slot.step || step === undefined) return;
    if (!isToolDetachAck(response) && response.stopTurn === true) step.stopTurn = true;
    const outcome = isToolDetachAck(response)
      ? { type: 'succeeded' as const, message: toolOutcomeMessage(slot.toolCall, response, true) }
      : toolOutcomeOf(slot);
    settle(step, slot.key, outcome);
    this.advanceTools(turn, step);
  }

  private completeTool(slot: LiveTool, result: ToolResult): void {
    if (slot.done) return;
    slot.result = result;
    slot.done = true;
    if (slot.detached) {
      slot.completionPending = true;
      const outcome = asyncOutcomeOf(slot);
      const completion = slot.completion ?? this.completionFactory;
      if (completion === undefined) {
        const message = completionMessage(slot.toolCall, outcome, result);
        slot.completionMessage = Promise.resolve(message);
        this.post({ type: 'tool.detached_completed', slot, outcome, completion: message });
      } else {
        slot.completionMessage = resolveCompletionMessage({
          toolCall: slot.toolCall,
          outcome,
          result,
        }, completion);
        void slot.completionMessage.then((message) => {
          this.post({ type: 'tool.detached_completed', slot, outcome, completion: message });
          this.kickGuarded();
        }, (error: unknown) => {
          if (this.phase === 'closed') {
            this.closeDetached();
            this.kickGuarded();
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
            this.post({ type: 'tool.detached_rejected', slot, outcome: failed, completion: message });
            this.kickGuarded();
          });
        });
      }
      this.kick();
      return;
    }
    this.tools.delete(slot.key);
    this.notifyTool(slot);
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
    if (!drained) return;
    if (!this.resetting) this.held = false;
    this.schedule();
  }

  private deferForCompletion(continuation: () => void): boolean {
    this.drainDetachedCompletions();
    if (!this.hasPendingCompletions) return false;
    this.completionContinuation = continuation;
    return true;
  }

  private deferForRequest(turn: LiveTurn, step: StepState, continuation: () => void): boolean {
    if (this.deferForCompletion(continuation)) return true;
    if (!this.completionHandoff) return false;
    this.completionHandoff = false;
    step.outcome = { type: 'done', cause: { by: 'loop', reason: 'notify' } };
    this.finalizeStep(turn, step);
    this.post({ type: 'turn.finish', turn });
    return true;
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

  private settleUnstartedTools(turn: LiveTurn, step: StepState, reason: unknown): void {
    for (const call of step.calls) {
      if (step.settled[call.key] !== undefined || this.tools.has(call.key)) continue;
      this.record({ type: 'tool.started', turnId: turn.id, step: turn.step, toolCall: call.toolCall });
      const outcome = abortedToolOutcome(call.toolCall, reason);
      this.record({ type: 'tool.ended', turnId: turn.id, step: turn.step, toolCallId: call.toolCall.id, outcome, detached: false });
      settle(step, call.key, outcome);
    }
  }

  private appendToolEntries(turn: LiveTurn, step: StepState): void {
    const messages = step.calls.flatMap((call) => step.settled[call.key] ?? []);
    for (const message of messages) {
      this.record({ type: 'message.appended', turnId: turn.id, step: turn.step, source: 'tool', message });
    }
  }

  private forceSettleTools(turn: LiveTurn, step: StepState, reason: unknown): void {
    for (const call of step.calls) {
      if (step.settled[call.key] !== undefined) continue;
      const slot = this.tools.get(call.key);
      if (slot !== undefined) {
        slot.done = true;
        this.tools.delete(call.key);
        this.notifyTool(slot);
      }
      const outcome = abortedToolOutcome(call.toolCall, reason);
      this.record({ type: 'tool.ended', turnId: turn.id, step: turn.step, toolCallId: call.toolCall.id, outcome, detached: false });
      settle(step, call.key, outcome);
    }
  }

  private settleToolsAndFinish(turn: LiveTurn, force = false): void {
    if (this.turn !== turn) return;
    const step = this.step;
    if (step === undefined) {
      this.post({ type: 'turn.finish', turn });
      return;
    }
    const reason = turn.outcome?.type === 'aborted' ? turn.outcome.reason : undefined;
    this.settleUnstartedTools(turn, step, reason);
    if (!allSettled(step)) {
      if (!force) return;
      this.forceSettleTools(turn, step, reason);
    }
    this.appendToolEntries(turn, step);
    this.finalizeStep(turn, step);
    this.post({ type: 'turn.finish', turn });
  }

  private completeActing(turn: LiveTurn, step: StepState): void {
    if (this.turn !== turn || this.step !== step || turn.phase !== 'acting' || !allSettled(step)) return;
    this.appendToolEntries(turn, step);
    if (turn.outcome?.type === 'aborted') {
      this.finalizeStep(turn, step);
      this.post({ type: 'turn.finish', turn });
    } else {
      turn.phase = 'ending';
      this.post({ type: 'step.ending', turn, step });
    }
  }

  private startStepEnding(turn: LiveTurn, step: StepState): void {
    if (!this.isCurrentStep(turn, step, 'ending')) return;
    this.complete(turn, Promise.resolve(this.stepEnding(turn, step)), (run) => ({ type: 'step.ended', turn, step, run }));
  }

  private stepEnding(turn: LiveTurn, step: StepState): StepEndingRun | Promise<StepEndingRun> {
    const draft = draftOutcome(step);
    try {
      const input: StepEndingInput = {
        turnId: turn.id,
        step: turn.step,
        draft,
        messages: this.durable.messages,
      };
      return runStepEndingHooks(this.hook, input, turn.scope.signal);
    } catch (error) {
      return {
        outcome: draft,
        failures: [{ point: draft.type === 'continue' ? 'step.continuing' : 'step.stopping', failure: runtimeFailure(error) }],
      };
    }
  }

  private completeStepEnding(turn: LiveTurn, step: StepState, run: StepEndingRun): void {
    if (!this.isCurrentStep(turn, step, 'ending')) return;
    step.outcome = run.outcome;
    if (run.outcome.type !== 'continue') turn.outcome = run.outcome;
    for (const { point, failure } of run.failures) {
      this.report(point, turn, hookFailureReports(point, [failure]), true);
    }
    this.post({ type: 'step.finish', turn, step });
  }

  private finishStep(turn: LiveTurn, step: StepState): void {
    if (!this.isCurrentStep(turn, step)) return;
    if (step.outcome?.type === 'continue' && this.deferForCompletion(() => this.finishStep(turn, step))) return;
    this.finalizeStep(turn, step);
    this.post({ type: 'step.finished', turn, step });
  }

  private afterStepFinished(turn: LiveTurn, _step: StepState): void {
    if (this.turn !== turn || this.step !== undefined) return;
    if (turn.outcome?.type === 'aborted' || turn.phase === 'finished') this.post({ type: 'turn.finish', turn });
    else if (turn.pending.length > 0) this.post({ type: 'turn.append', turn });
    else this.post({ type: 'step.start', turn });
  }

  private endedStep(turnId: number, step: number, outcome: StepOutcome, llm?: LlmOutcome) {
    return {
      type: 'step.ended' as const,
      turnId,
      step,
      outcome,
      timing: llm?.timing,
      llmTiming: llmMessageTiming(llm?.timing),
    };
  }

  private finalizeStep(turn: LiveTurn, step: StepState): void {
    const draft = step.outcome ?? { type: 'aborted' as const };
    let outcome: StepOutcome = draft.type === 'continue' && this.mailbox.hasNotify && turn.pending.length === 0
      ? { type: 'done' as const, cause: { by: 'loop', reason: 'notify' } }
      : draft;
    const stopsTurn = draft.type === 'done' && draft.cause?.reason === 'stop_turn';
    if (stopsTurn) {
      for (const message of this.mailbox.takeNotify()) {
        if (message.attributes?.bypassMaxSteps === true) {
          turn.pending.push({ kind: 'notify', message });
        }
      }
      turn.pending = turn.pending.filter(
        (item) => item.kind !== 'notify' || item.message.attributes?.bypassMaxSteps === true,
      );
    }
    const continuation =
      turn.pending.some(
        (item) => item.kind !== 'remind' && item.message.attributes?.bypassMaxSteps === true,
      ) ||
      (!stopsTurn &&
        turn.pending.some(
          (item) => item.kind === 'notify' && item.message.content.length === 0,
        ));
    if (continuation) {
      turn.bypassMaxSteps = true;
      turn.bypassStep = turn.step + 1;
    }
    if (outcome.type === 'done' && continuation) {
      turn.outcome = undefined;
      outcome = { type: 'continue', cause: { by: 'loop', reason: 'handoff' } };
    }
    step.outcome = outcome;
    if (turn.promptOnly !== true) this.record(this.endedStep(turn.id, turn.step, outcome, step.llm));
    this.step = undefined;
    if (outcome.type === 'continue') return;
    turn.outcome = outcome;
    turn.phase = 'finished';
  }

  private finishTurn(turn: LiveTurn): void {
    if (this.turn !== turn) return;
    if (turn.abortGrace !== undefined) clearTimeout(turn.abortGrace);
    this.announceTurn(turn);
    if (this.step !== undefined) this.finalizeStep(turn, this.step);
    for (const [key, slot] of this.tools) {
      if (slot.turnId !== turn.id || slot.detached) continue;
      slot.done = true;
      this.tools.delete(key);
      this.notifyTool(slot);
    }
    const outcome = turn.outcome ?? { type: 'aborted' as const };
    turn.outcome = outcome;
    turn.phase = 'finished';
    if (outcome.type === 'aborted') this.appendPendingReminders(turn);
    const continuation = this.resolveContinuation(this.held);
    this.record(
      continuation === undefined
        ? { type: 'turn.ended', turnId: turn.id, outcome, requestId: this.requestId }
        : { type: 'turn.ended', turnId: turn.id, outcome, requestId: this.requestId, continuation },
    );
    this.completionHandoff = false;
    this.completionContinuation = undefined;
    this.turn = undefined;
    this.phase = this.phase === 'closed' ? 'closed' : 'idle';
    this.turnRequester = undefined;
    this.profile = undefined;
    this.requesterError = undefined;
    this.toolsSettled = false;
    this.completedTurns.push(turn);
    if (outcome.type === 'aborted' && turn.continueAfterAbort === true) this.held = false;
    this.schedule();
  }

  private appendPendingReminders(turn: LiveTurn): void {
    for (const message of this.mailbox.drainReminders()) {
      this.record({
        type: 'message.appended',
        turnId: turn.id,
        step: turn.step,
        source: 'remind',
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
      this.record({ type: 'tool.ended', turnId, step, toolCallId: toolCall.id, outcome: result, detached: false });
      this.record({ type: 'message.appended', turnId, step, source: 'tool', message: result.message });
    }
    if (unfinished.stepUnfinished) this.record({ type: 'step.ended', turnId, step, outcome });
  }

  private closeUnfinished(followedByWork: boolean): void {
    const unfinished = this.durable.unfinished;
    if (unfinished === undefined) return;
    const outcome = { type: 'aborted' as const, reason: CRASHED };
    this.settleUnfinished(outcome);
    const continuation: TurnContinuation | undefined = followedByWork
      ? undefined
      : this.hasActiveBackgroundTasks
        ? 'background'
        : 'none';
    this.record({
      type: 'turn.ended',
      turnId: unfinished.turnId,
      outcome,
      ...(continuation === undefined ? {} : { continuation }),
    });
  }

  private continueTurn(force: boolean): void {
    if (this.resetting || this.phase !== 'idle') return;
    if (this.deferForCompletion(() => this.continueTurn(force))) return;
    const unfinished = this.durable.unfinished;
    if (unfinished !== undefined && isResumable(this.durable)) {
      this.settleUnfinished({ type: 'continue', cause: CRASHED });
      this.activate(createTurn(this.root, {
        id: unfinished.turnId,
        trigger: unfinished.trigger,
        step: unfinished.step,
        pending: [],
        resumed: true,
      }));
      return;
    }
    const continues = force || canContinue(this.durable.messages);
    this.closeUnfinished(this.mailbox.hasTrigger || continues);
    if (!this.mailbox.hasTrigger && continues) {
      this.activate(createTurn(this.root, {
        id: this.durable.nextTurnId,
        trigger: 'continue',
        step: 0,
        pending: [],
      }));
      return;
    }
    this.held = false;
    this.schedule();
  }

  private closeRuntime(): void {
    if (this.phase !== 'closed') {
      this.closeDetached();
      this.phase = 'closed';
      const turn = this.turn;
      if (turn !== undefined) this.closeTurn(turn);
      this.root.abort();
    }
  }

  private closeTurn(turn: LiveTurn): void {
    const reason = turn.outcome?.type === 'aborted' ? turn.outcome.reason : CLOSED;
    if (turn.outcome?.type !== 'aborted') this.releaseTurn(turn, { type: 'aborted', reason: CLOSED });
    const step = this.step;
    if (step !== undefined && step.outcome?.type !== 'aborted') step.outcome = { type: 'aborted', reason };
    turn.scope.abort(reason);
    for (const slot of this.tools.values()) {
      if (slot.turnId === turn.id && slot.step === turn.step && !slot.detached && !slot.done) {
        void slot.handler.stop(reason);
      }
    }
    if (turn.phase === 'requesting' && step !== undefined) {
      const outcome: LlmOutcome = { type: 'aborted', message: null, usage: undefined, reason: undefined };
      step.llm = outcome;
      this.record({ type: 'llm.ended', turnId: turn.id, step: turn.step, outcome });
      const message = outcome.message;
      if (message !== undefined && message !== null) {
        this.record({ type: 'message.appended', turnId: turn.id, step: turn.step, source: 'llm', message });
      }
      this.finalizeStep(turn, step);
      this.finishTurn(turn);
      return;
    }
    if ((turn.phase === 'batching' || turn.phase === 'acting') && step !== undefined) {
      this.settleUnstartedTools(turn, step, reason);
      if (!allSettled(step)) {
        turn.phase = 'acting';
        this.armCloseGrace(turn);
        return;
      }
      this.appendToolEntries(turn, step);
      this.finalizeStep(turn, step);
      this.finishTurn(turn);
      return;
    }
    if (step !== undefined) this.finalizeStep(turn, step);
    this.finishTurn(turn);
  }

  private armCloseGrace(turn: LiveTurn): void {
    if (turn.abortGrace !== undefined) return;
    turn.abortGrace = setTimeout(() => {
      this.post({ type: 'close.expired', turn });
      this.kickGuarded();
    }, this.abortGraceMs);
  }

  private expireClose(turn: LiveTurn): void {
    if (this.turn !== turn) return;
    this.settleToolsAndFinish(turn, true);
  }

  private closeDetached(): void {
    const closing: { slot: LiveTool; outcome: AsyncToolOutcome; message: Promise<UserMessage> }[] = [];
    let pending = false;
    for (const slot of this.tools.values()) {
      if (!slot.detached) continue;
      pending = true;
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
    this.closePending = pending;
    if (closing.length === 0) return;
    void Promise.all(closing.map(async ({ slot, outcome, message }) => {
      try {
        return { slot, outcome, message: await message, failure: undefined };
      } catch (error) {
        const failed: AsyncToolOutcome = { type: 'failed', error };
        const input = { toolCall: slot.toolCall, outcome: failed, result: slot.result };
        let terminalMessage: UserMessage;
        const completion = slot.completion ?? this.completionFactory;
        try {
          terminalMessage = completion?.onRejected === undefined
            ? completionMessage(slot.toolCall, failed, slot.result)
            : await completion.onRejected(error, input);
        } catch {
          terminalMessage = completionMessage(slot.toolCall, failed, slot.result);
        }
        return { slot, outcome: failed, message: terminalMessage, failure: { error } };
      }
    })).then(
      (completions) => {
        this.post({ type: 'close.detached', completions });
        const failure = completions.find((item) => item.failure !== undefined)?.failure;
        if (failure !== undefined) this.post({ type: 'close.failed', error: failure.error });
        this.kickGuarded();
      },
      (error: unknown) => {
        this.post({ type: 'close.failed', error });
        this.kickGuarded();
      },
    );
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
    this.closePending = Array.from(this.tools.values()).some((slot) => slot.detached);
  }

  private failClose(error: unknown): void {
    this.closePending = false;
    this.closeCompletion?.reject(error);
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
    isObject(value) &&
    typeof value['name'] === 'string' &&
    typeof value['description'] === 'string' &&
    isObject(value['parameters'])
  );
}

const SYSTEM_PROMPT_ERROR = 'systemPrompt must be a string';
const TOOLS_ERROR = 'tools must be an array of tool descriptions';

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
    case 'input.abort_tool':
    case 'input.detach_tool':
      return typeof command.toolCallId === 'string' ? undefined : 'toolCallId must be a string';
    case 'input.set_context':
      return arrayOf(command.messages, isMessage) ? undefined : 'messages must be an array of messages';
    case 'input.set_system_prompt':
      return typeof command.systemPrompt === 'string' ? undefined : SYSTEM_PROMPT_ERROR;
    default:
      return undefined;
  }
}

function meaningfulPart(part: ContentPart): boolean {
  if (part.type === 'text') return part.text.trim() !== '';
  if (part.type === 'think') return part.encrypted !== undefined && part.encrypted !== '';
  return true;
}

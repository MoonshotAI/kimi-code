import { fromCallback, setup } from 'xstate';

import { createDecorator, IInstantiationService } from '#/_base/di/instantiation';
import { toDisposable } from '#/_base/di/lifecycle';
import { ILogService } from '#/_base/log/log';
import {
  AgentActorService,
  type AgentActorContext,
  type AgentActorRestoreEvent,
} from '#/agent/actorService/agentActorService';
import { isCompactionSummaryMessage } from '#/agent/contextMemory/compactionHandoff';
import { ContextSpliced } from '#/agent/contextMemory/contextEvents';
import type { ContextMessage, PromptOrigin } from '#/agent/contextMemory/types';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IEventBus } from '#/app/event/eventBus';
import { createSystemMessage, createUserMessage, type Message } from '@moonshot-ai/core/llm/message';
import { IEventDispatcher } from '#/state/eventDispatcher';

import { wrapSystemReminder } from './systemReminder';
import type {
  ContextInjectionContent,
  ContextInjectionContext,
  ContextInjectionMessage,
  ContextInjectionProvider,
  ContextInjectionResult,
  ReminderFold,
  ReminderNotification,
  ReminderRegistration,
  StateReminderCompute,
} from './types';

interface ReminderEntry {
  readonly provider: ContextInjectionProvider;
  readonly variant: string;
}

interface StateReminderEntry {
  readonly variant: string;
  readonly fold: ReminderFold<unknown>;
  readonly compute: StateReminderCompute<unknown>;
  state: unknown;
}

interface ReminderCandidate {
  readonly variant: string;
  readonly group: number;
  readonly message: Message;
}

interface ReminderBatch {
  readonly mailbox: readonly Message[];
  readonly stepAppend: readonly Message[];
}

const REMINDER_VARIANT_PRIORITY = new Map<string, number>([
  ['date_change', -2],
  ['workdir_moved', -1],
]);

interface ReminderActorContext {
  readonly entries: Set<ReminderEntry>;
  readonly stateEntries: Map<string, StateReminderEntry>;
  readonly runtime: AgentActorContext<null>;
  foldReady: boolean;
}

interface ReminderRegisterEvent {
  readonly type: 'reminder.register';
  readonly entry: ReminderEntry;
}

interface ReminderUnregisterEvent {
  readonly type: 'reminder.unregister';
  readonly entry: ReminderEntry;
}

interface ReminderRegisterStateEvent {
  readonly type: 'reminder.registerState';
  readonly entry: StateReminderEntry;
}

interface ReminderUnregisterStateEvent {
  readonly type: 'reminder.unregisterState';
  readonly entry: StateReminderEntry;
}

type ReminderActorEvent =
  | AgentActorRestoreEvent
  | ReminderRegisterEvent
  | ReminderUnregisterEvent
  | ReminderRegisterStateEvent
  | ReminderUnregisterStateEvent;

function actorContext(runtime: AgentActorContext<null>): ReminderActorContext {
  return runtime.getLogicState<ReminderActorContext>();
}

function appendContext(runtime: AgentActorContext<null>, message: Message): void {
  runtime.get(IAgentLoopService).remind(message);
}

function appendReminder(
  runtime: AgentActorContext<null>,
  content: string,
  notification: ReminderNotification,
): void {
  appendContext(runtime, createUserMessage(wrapSystemReminder(content), {
    origin: {
      kind: 'injection',
      variant: notification.variant,
      disclosure: notification.disclosure,
      ownerPromptId: notification.ownerPromptId,
    } as PromptOrigin,
  }));
}

function providerContext(
  runtime: AgentActorContext<null>,
  entry: ReminderEntry,
  isNewTurn: boolean,
  signal?: AbortSignal,
): ContextInjectionContext {
  const history = runtime.get(IAgentLoopService).history();
  const injectedPositions = findInjections(history, entry.variant);
  const lastInjectedAt = injectedPositions.at(-1) ?? null;
  const lastInjection = lastInjectedAt === null ? undefined : history[lastInjectedAt];
  const lastDisclosure =
    lastInjection?.origin?.kind === 'injection'
      ? lastInjection.origin.disclosure
      : undefined;
  return {
    injectedPositions,
    lastInjectedAt,
    lastInjection,
    lastDisclosure,
    isNewTurn,
    signal,
  };
}

function toCandidateMessage(
  result: ContextInjectionResult,
  variant: string,
  sinkKind: 'mailbox' | 'stepAppend',
): Message | undefined {
  const origin = {
    kind: 'injection' as const,
    variant,
    disclosure: result.disclosure,
    ...(sinkKind === 'mailbox' ? { ownerPromptId: result.ownerPromptId } : {}),
  };
  const resolved = result.content;
  if (typeof resolved === 'string') {
    if (resolved.trim().length === 0) return;
    return createUserMessage(wrapSystemReminder(resolved), { origin });
  }
  if (isRawInjectionMessage(resolved)) {
    const message = resolved.message;
    if (message.content.length === 0 && (message.tools === undefined || message.tools.length === 0)) {
      return;
    }
    if (message.role === 'system') {
      return createSystemMessage(
        [...message.content],
        { origin },
        message.tools === undefined ? undefined : [...message.tools],
      );
    }
    return createUserMessage([...message.content], { origin });
  }
  if (resolved.length === 0) return;
  return createUserMessage([...resolved], { origin });
}

function comparePriority(left: { variant: string }, right: { variant: string }): number {
  return (REMINDER_VARIANT_PRIORITY.get(left.variant) ?? 0) -
    (REMINDER_VARIANT_PRIORITY.get(right.variant) ?? 0);
}

function foldHistory<S>(fold: ReminderFold<S>, messages: readonly Message[]): S {
  let state = fold.initial();
  for (const message of messages) state = fold.reduce(state, message);
  return state;
}

function refoldAllStateEntries(context: ReminderActorContext): void {
  const loop = context.runtime.get(IAgentLoopService);
  for (const entry of context.stateEntries.values()) {
    entry.state = foldHistory(entry.fold, loop.history());
  }
}

async function collectReminders(
  runtime: AgentActorContext<null>,
  isNewTurn: boolean,
  signal: AbortSignal,
  afterCompaction = false,
): Promise<readonly ReminderCandidate[]> {
  const context = actorContext(runtime);
  const candidates: ReminderCandidate[] = [];
  const add = (variant: string, group: number, result: ContextInjectionResult): void => {
    const message = toCandidateMessage(result, variant, group === 2 ? 'stepAppend' : 'mailbox');
    if (message !== undefined) candidates.push({ variant, group, message });
  };

  const history = afterCompaction ? runtime.get(IAgentLoopService).history() : [];
  for (const entry of [...context.entries].toSorted(comparePriority)) {
    const rearm = isNewTurn && !(afterCompaction && survivedLatestCompaction(history, entry.variant));
    let content: Awaited<ReturnType<ContextInjectionProvider>>;
    try {
      content = await entry.provider(providerContext(runtime, entry, rearm, signal));
    } catch (error) {
      signal?.throwIfAborted();
      runtime.get(ILogService).error('context provider failed; skipping it', {
        name: entry.variant,
        error,
      });
      continue;
    }
    if (!context.entries.has(entry) || content === undefined) continue;
    add(entry.variant, 0, isInjectionResult(content) ? content : { content });
  }

  for (const entry of [...context.stateEntries.values()].toSorted(comparePriority)) {
    let result: ContextInjectionResult | undefined;
    try {
      result = await entry.compute(entry.state, { signal });
    } catch (error) {
      signal?.throwIfAborted();
      runtime.get(ILogService).error('state reminder compute failed; skipping it', {
        variant: entry.variant,
        error,
      });
      continue;
    }
    if (context.stateEntries.get(entry.variant) !== entry || result === undefined) continue;
    add(entry.variant, typeof result.content === 'string' ? 2 : 1, result);
  }
  return candidates;
}

function sortBatch(candidates: readonly ReminderCandidate[]): ReminderBatch {
  const mailbox: Message[] = [];
  const stepAppend: Message[] = [];
  for (const { group, message } of candidates.toSorted((left, right) => left.group - right.group)) {
    (group === 2 ? stepAppend : mailbox).push(message);
  }
  return { mailbox, stepAppend };
}

const reminderEffects = fromCallback(({ input }: { input: { readonly runtime: AgentActorContext<null> } }) => {
  let compactionRearmPending = false;
  const loop = input.runtime.get(IAgentLoopService);
  const eventBus = input.runtime.get(IEventBus);
  const context = actorContext(input.runtime);

  context.foldReady = true;
  refoldAllStateEntries(context);

  const unsubscribeLoop = loop.loop.subscribe((event) => {
    if (event.type === 'message.appended') {
      if (event.blocked !== undefined) return;
      for (const entry of context.stateEntries.values()) {
        entry.state = entry.fold.reduce(entry.state, event.message);
      }
    } else if (event.type === 'context.settled') {
      for (const entry of context.stateEntries.values()) {
        entry.state = foldHistory(entry.fold, event.messages);
      }
    }
  });
  const undoSub = eventBus.subscribe('context.undone', () => {
    refoldAllStateEntries(context);
  });

  const takeCompactionRearm = (): boolean => {
    const pending = compactionRearmPending;
    compactionRearmPending = false;
    return pending;
  };
  const hook = loop.addLoopHook({
    id: 'context-injector',
    point: 'step.starting',
    onFailure: 'block',
    order: 0,
    hook: async (event, signal) => {
      const rearmed = takeCompactionRearm();
      const batch = sortBatch(await collectReminders(
        input.runtime,
        event.step === 1 || rearmed,
        signal,
        rearmed && event.step !== 1,
      ));
      if (batch.mailbox.length > 0) loop.remind(...batch.mailbox);
      for (const message of batch.stepAppend) event.append(message);
    },
  });
  const splice = eventBus.subscribe(ContextSpliced, (event) => {
    if (isCompactionSplice(event)) compactionRearmPending = true;
  });
  return () => {
    unsubscribeLoop();
    undoSub.dispose();
    splice.dispose();
    hook.dispose();
    context.foldReady = false;
    context.entries.clear();
    context.stateEntries.clear();
  };
});

const reminderActorLogic = setup({
  types: {} as {
    context: ReminderActorContext;
    input: AgentActorContext<null>;
    events: ReminderActorEvent;
  },
  actors: { reminderEffects },
}).createMachine({
  context: ({ input }) => ({
    entries: new Set(),
    stateEntries: new Map(),
    runtime: input,
    foldReady: false,
  }),
  initial: 'beforeRestore',
  states: {
    beforeRestore: {
      on: { 'runtime.restore': 'active' },
    },
    active: {
      invoke: {
        src: 'reminderEffects',
        input: ({ context }) => ({ runtime: context.runtime }),
      },
    },
  },
  on: {
    'reminder.register': {
      actions: ({ context, event }) => { context.entries.add(event.entry); },
    },
    'reminder.unregister': {
      actions: ({ context, event }) => { context.entries.delete(event.entry); },
    },
    'reminder.registerState': {
      actions: ({ context, event }) => { context.stateEntries.set(event.entry.variant, event.entry); },
    },
    'reminder.unregisterState': {
      actions: ({ context, event }) => {
        if (context.stateEntries.get(event.entry.variant) === event.entry) {
          context.stateEntries.delete(event.entry.variant);
        }
      },
    },
      },
});

export interface IAgentReminderService {
  readonly _serviceBrand: undefined;
  register<D = unknown>(variant: string, provider: ContextInjectionProvider<D>): ReminderRegistration;
  registerState<S = unknown>(
    variant: string,
    fold: ReminderFold<S>,
    compute: StateReminderCompute<S>,
  ): ReminderRegistration;
  notify(content: string, notification: ReminderNotification): void;
}

export const IAgentReminderService = createDecorator<IAgentReminderService>('agentReminderService');

export class AgentReminderService extends AgentActorService<null> implements IAgentReminderService {
  declare readonly _serviceBrand: undefined;

  private readonly actor: AgentActorContext<null>;
  private disposed = false;

  constructor(
    @IEventDispatcher dispatcher: IEventDispatcher,
    @IAgentScopeContext scopeContext: IAgentScopeContext,
    @IInstantiationService instantiation: IInstantiationService,
  ) {
    super(dispatcher, scopeContext, instantiation);
    this.actor = this.attachActor(reminderActorLogic, { id: 'reminder' });
    this._register(toDisposable(() => { this.disposed = true; }));
  }

  register<D = unknown>(variant: string, provider: ContextInjectionProvider<D>): ReminderRegistration {
    const entry: ReminderEntry = {
      provider: provider as ContextInjectionProvider,
      variant,
    };
    this.actor.send({ type: 'reminder.register', entry });
    return toDisposable(() => {
      if (this.disposed) return;
      try {
        this.actor.send({ type: 'reminder.unregister', entry });
      } catch {}
    });
  }

  registerState<S = unknown>(
    variant: string,
    fold: ReminderFold<S>,
    compute: StateReminderCompute<S>,
  ): ReminderRegistration {
    const entry: StateReminderEntry = {
      variant,
      fold: fold as ReminderFold<unknown>,
      compute: compute as StateReminderCompute<unknown>,
      state: fold.initial(),
    };
    this.actor.send({ type: 'reminder.registerState', entry });
    if (this.actor.getLogicState<ReminderActorContext>().foldReady) {
      entry.state = foldHistory(entry.fold, this.actor.get(IAgentLoopService).history());
    }
    return toDisposable(() => {
      if (this.disposed) return;
      try {
        this.actor.send({ type: 'reminder.unregisterState', entry });
      } catch {}
    });
  }

  notify(content: string, notification: ReminderNotification): void {
    appendReminder(this.actor, content, notification);
  }
}

function isCompactionSplice(splice: {
  readonly deleteCount: number;
  readonly messages: readonly ContextMessage[];
}): boolean {
  return splice.deleteCount > 0 && splice.messages.some(isCompactionSummaryMessage);
}

function isRawInjectionMessage(
  content: Exclude<ContextInjectionContent, string>,
): content is { readonly message: ContextInjectionMessage } {
  return !Array.isArray(content);
}

function isInjectionResult(
  content: ContextInjectionContent | ContextInjectionResult,
): content is ContextInjectionResult {
  return typeof content === 'object' && content !== null && !Array.isArray(content) && 'content' in content;
}

function findInjections(history: readonly ContextMessage[], variant: string): number[] {
  const positions: number[] = [];
  history.forEach((message, index) => {
    if (message.origin?.kind === 'injection' && message.origin.variant === variant) positions.push(index);
  });
  return positions;
}

function survivedLatestCompaction(history: readonly ContextMessage[], variant: string): boolean {
  const summaryIndex = history.findLastIndex(isCompactionSummaryMessage);
  if (summaryIndex < 0) return false;
  return findInjections(history, variant).some((index) => index > summaryIndex);
}

import { fromCallback, setup } from 'xstate';

import { createDecorator, IInstantiationService } from '#/_base/di/instantiation';
import { toDisposable } from '#/_base/di/lifecycle';
import { ILogService } from '#/_base/log/log';
import {
  AgentActorService,
  type AgentActorContext,
  type AgentActorRestoreEvent,
} from '#/agent/actorService/agentActorService';
import { historyEntryFromContext } from '#/agent/loop/history';
import { isCompactionSummaryMessage } from '#/agent/contextMemory/compactionHandoff';
import { ContextSpliced } from '#/agent/contextMemory/contextEvents';
import type { ContextMessage } from '#/agent/contextMemory/types';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IEventBus } from '#/app/event/eventBus';
import type { Message } from '@moonshot-ai/core/llm/message';
import { MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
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

type ReminderPlacement = 'prepend' | 'mailbox' | 'stepAppend';

interface ReminderBatchItem {
  readonly variant: string;
  readonly placement: ReminderPlacement;
  readonly message: Message;
}

const REMINDER_VARIANT_PRIORITY = new Map<string, number>([
  ['date_change', -2],
  ['workdir_moved', -1],
]);
const STEP_EMIT_ORDER = ['mailbox', 'stepAppend'] as const;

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

function sortReminders(items: readonly ReminderBatchItem[]): readonly Message[] {
  return items
    .map(({ variant, message }, seq) => ({ message, seq, priority: REMINDER_VARIANT_PRIORITY.get(variant) ?? 0 }))
    .toSorted((left, right) => left.priority - right.priority || left.seq - right.seq)
    .map(({ message }) => message);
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

async function injectEntry(
  runtime: AgentActorContext<null>,
  entry: ReminderEntry,
  isNewTurn: boolean,
  signal: AbortSignal,
): Promise<ContextInjectionResult | undefined> {
  let content: Awaited<ReturnType<ContextInjectionProvider>>;
  try {
    content = await entry.provider(providerContext(runtime, entry, isNewTurn, signal));
  } catch (error) {
    signal?.throwIfAborted();
    runtime.get(ILogService).error('context provider failed; skipping it', {
      name: entry.variant,
      error,
    });
    return;
  }
  if (!actorContext(runtime).entries.has(entry) || content === undefined) return;
  return isInjectionResult(content) ? content : { content };
}

function toBatchMessage(
  result: ContextInjectionResult,
  variant: string,
  placement: ReminderPlacement,
  fallbackOwnerPromptId?: string,
): Message | undefined {
  const resolved = result.content;
  if (placement === 'stepAppend' && typeof resolved !== 'string') return;
  const injection = { kind: 'injection' as const, variant, disclosure: result.disclosure };
  const origin = placement === 'stepAppend' ? injection : {
    ...injection,
    ownerPromptId: placement === 'prepend' ? result.ownerPromptId ?? fallbackOwnerPromptId : result.ownerPromptId,
  };
  if (typeof resolved === 'string') {
    if (resolved.trim().length === 0) return;
    return historyEntryFromContext({
      role: 'user',
      content: [{ type: 'text', text: wrapSystemReminder(resolved) }],
      origin,
    });
  }
  if (isRawInjectionMessage(resolved)) {
    const message = resolved.message;
    if (message.content.length === 0 && !message.tools?.length) return;
    if (message.role === 'system') {
      return historyEntryFromContext({
        role: 'system',
        content: [...message.content],
        tools: message.tools === undefined ? undefined : [...message.tools],
        origin,
      });
    }
    return historyEntryFromContext({ role: 'user', content: [...message.content], origin });
  }
  if (resolved.length === 0) return;
  return historyEntryFromContext({ role: 'user', content: [...resolved], origin });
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
  afterCompaction: boolean,
  target: 'prepend' | 'step',
  fallbackOwnerPromptId?: string,
): Promise<readonly ReminderBatchItem[]> {
  const context = actorContext(runtime);
  const history = afterCompaction ? runtime.get(IAgentLoopService).history() : [];
  const items: ReminderBatchItem[] = [];
  const add = (variant: string, result: ContextInjectionResult, stepPlacement: 'mailbox' | 'stepAppend') => {
    const placement = target === 'prepend' ? 'prepend' : stepPlacement;
    const message = toBatchMessage(result, variant, placement, fallbackOwnerPromptId);
    if (message !== undefined) items.push({ variant, placement, message });
  };
  const byPriority = (left: { variant: string }, right: { variant: string }): number =>
    (REMINDER_VARIANT_PRIORITY.get(left.variant) ?? 0) - (REMINDER_VARIANT_PRIORITY.get(right.variant) ?? 0);
  for (const entry of [...context.entries].toSorted(byPriority)) {
    const rearm = isNewTurn && !(afterCompaction && survivedLatestCompaction(history, entry.variant));
    const result = await injectEntry(runtime, entry, rearm, signal);
    if (result !== undefined) add(entry.variant, result, 'mailbox');
  }
  for (const entry of [...context.stateEntries.values()].toSorted(byPriority)) {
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
    add(entry.variant, result, typeof result.content === 'string' ? 'stepAppend' : 'mailbox');
  }
  return items;
}

const reminderEffects = fromCallback(({ input }: { input: { readonly runtime: AgentActorContext<null> } }) => {
  let compactionRearmPending = false;
  let earlyInjectedTurnId: number | undefined;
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
  const earlyHook = loop.addLoopHook({
    id: 'context-injector-early',
    point: 'turn.starting',
    onFailure: 'block',
    order: 10,
    hook: async (event, signal) => {
      earlyInjectedTurnId = undefined;
      if (event.turnId !== 0 || event.prepend === undefined || input.runtime.agent.agentId === MAIN_AGENT_ID) return;
      const prompt = event.pending.find(({ kind, message }) => {
        if (kind !== 'normal') return false;
        const origin = message.attributes?.origin;
        return origin?.kind === 'system_trigger' && 'name' in origin && origin.name === 'subagent';
      })?.message;
      if (prompt?.role !== 'user') return;
      const items = await collectReminders(input.runtime, true, signal, false, 'prepend', prompt.attributes?.promptId);
      const messages = sortReminders(items);
      if (messages.length === 0 || signal.aborted) return;
      for (const message of messages) event.prepend(message);
      earlyInjectedTurnId = event.turnId;
    },
  });
  const hook = loop.addLoopHook({
    id: 'context-injector',
    point: 'step.starting',
    onFailure: 'block',
    order: 0,
    hook: async (event, signal) => {
      const rearmed = takeCompactionRearm();
      if (event.step === 1 && event.turnId === earlyInjectedTurnId && !rearmed) return;
      const items = await collectReminders(
        input.runtime,
        event.step === 1 || rearmed,
        signal,
        rearmed && event.step !== 1,
        'step',
      );
      for (const placement of STEP_EMIT_ORDER) {
        const messages = items.filter((item) => item.placement === placement).map((item) => item.message);
        if (placement === 'mailbox') {
          if (messages.length > 0) loop.remind(...messages);
        } else {
          for (const message of messages) event.append(message);
        }
      }
    },
  });
  const splice = eventBus.subscribe(ContextSpliced, (event) => {
    if (isCompactionSplice(event)) compactionRearmPending = true;
  });
  return () => {
    unsubscribeLoop();
    undoSub.dispose();
    splice.dispose();
    earlyHook.dispose();
    hook.dispose();
    earlyInjectedTurnId = undefined;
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
    this.actor.get(IAgentLoopService).remind(historyEntryFromContext({
      role: 'user',
      content: [{ type: 'text', text: wrapSystemReminder(content) }],
      origin: {
        kind: 'injection',
        variant: notification.variant,
        disclosure: notification.disclosure,
        ownerPromptId: notification.ownerPromptId,
      },
    }));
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

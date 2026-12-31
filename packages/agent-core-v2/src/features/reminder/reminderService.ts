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
import type { PromptOrigin } from '#/agent/contextMemory/types';
import { CompactionCompleted } from '#/features/compaction/compactionOps';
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
  readonly seq: number;
}

interface StateReminderEntry {
  readonly variant: string;
  readonly fold: ReminderFold<unknown>;
  readonly compute: StateReminderCompute<unknown>;
  readonly seq: number;
  state: unknown;
}

const REMINDER_VARIANT_ORDER: readonly string[] = [
  'plugin_instructions',
  'plugin_session_start',
  'session_start_hook',
  'subagent_models',
  'agents_md_context',
  'skills_catalog',
  'subagent_roles',
  'subagent_background_task',

  // Runtime facts that vary by directory or day come after more reusable project context.
  'environment_snapshot',
  'workspace_dirs',
  'date_change',

  // Active behavioral modes and goals follow environment facts.
  'plan_mode',
  'permission_mode',
  'tower_mode',
  'plugin_dev_mode',
  'goal',

  // Tool disclosures, corrections, and usage nudges stay closest to the next model request.
  'loadable-tools',
  'todo_list_reminder',
  'workdir_moved',
  'notify_user_nudge',
  'background_tasks_after_compaction',
];

function variantOrder(variant: string): number {
  const index = REMINDER_VARIANT_ORDER.indexOf(variant);
  return index === -1 ? REMINDER_VARIANT_ORDER.length : index;
}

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
  const history = runtime.get(IAgentLoopService).messages();
  const injectedPositions = findInjections(history, entry.variant);
  const lastInjectedAt = injectedPositions.at(-1) ?? null;
  const lastInjection = lastInjectedAt === null ? undefined : history[lastInjectedAt];
  const lastOrigin = lastInjection?.attributes?.origin as PromptOrigin | undefined;
  const lastDisclosure =
    lastOrigin?.kind === 'injection'
      ? lastOrigin.disclosure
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

async function evaluateEntry(
  runtime: AgentActorContext<null>,
  entry: ReminderEntry,
  isNewTurn: boolean,
  signal?: AbortSignal,
): Promise<Message | undefined> {
  signal?.throwIfAborted();
  let content: Awaited<ReturnType<ContextInjectionProvider>>;
  try {
    content = await entry.provider(providerContext(runtime, entry, isNewTurn, signal));
  } catch (error) {
    signal?.throwIfAborted();
    runtime.get(ILogService).error('context provider failed; skipping it', {
      name: entry.variant,
      error,
    });
    return undefined;
  }
  if (!actorContext(runtime).entries.has(entry)) return undefined;
  return toInjectionMessage(entry.variant, content);
}

function toInjectionMessage(
  variant: string,
  content: ContextInjectionContent | ContextInjectionResult | undefined,
): Message | undefined {
  if (content === undefined) return undefined;
  const result: ContextInjectionResult = isInjectionResult(content)
    ? content
    : { content };
  const origin = {
    kind: 'injection' as const,
    variant,
    ...(result.disclosure === undefined ? {} : { disclosure: result.disclosure }),
    ...(result.ownerPromptId === undefined ? {} : { ownerPromptId: result.ownerPromptId }),
  };
  const resolved = result.content;
  if (typeof resolved === 'string') {
    if (resolved.trim().length === 0) return undefined;
    return createUserMessage(wrapSystemReminder(resolved), { origin });
  }
  if (isRawInjectionMessage(resolved)) {
    const message = resolved.message;
    if (message.content.length === 0 && (message.tools === undefined || message.tools.length === 0)) {
      return undefined;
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
  if (resolved.length === 0) return undefined;
  return createUserMessage([...resolved], { origin });
}

function foldHistory<S>(fold: ReminderFold<S>, messages: readonly Message[]): S {
  let state = fold.initial();
  for (const message of messages) state = fold.reduce(state, message);
  return state;
}

function refoldAllStateEntries(context: ReminderActorContext): void {
  const loop = context.runtime.get(IAgentLoopService);
  for (const entry of context.stateEntries.values()) {
    entry.state = foldHistory(entry.fold, loop.messages());
  }
}

async function evaluateStateEntry(
  runtime: AgentActorContext<null>,
  entry: StateReminderEntry,
  signal: AbortSignal,
): Promise<Message | undefined> {
  signal.throwIfAborted();
  const context = actorContext(runtime);
  let result: ContextInjectionResult | undefined;
  try {
    result = await entry.compute(entry.state, { signal });
  } catch (error) {
    signal.throwIfAborted();
    runtime.get(ILogService).error('state reminder compute failed; skipping it', {
      variant: entry.variant,
      error,
    });
    return undefined;
  }
  if (context.stateEntries.get(entry.variant) !== entry) return undefined;
  return toInjectionMessage(entry.variant, result);
}

async function collectReminders(
  runtime: AgentActorContext<null>,
  isNewTurn: boolean,
  signal: AbortSignal,
  afterCompaction = false,
): Promise<Message[]> {
  const context = actorContext(runtime);
  const history = afterCompaction ? runtime.get(IAgentLoopService).messages() : [];
  const legacyCandidates = [...context.entries].map(async (entry) => {
    const rearm = isNewTurn && !(afterCompaction && survivedLatestCompaction(history, entry.variant));
    const message = await evaluateEntry(runtime, entry, rearm, signal);
    return message === undefined ? undefined : { seq: entry.seq, order: variantOrder(entry.variant), message };
  });
  const stateCandidates = [...context.stateEntries.values()].map(async (entry) => {
    const message = await evaluateStateEntry(runtime, entry, signal);
    return message === undefined ? undefined : { seq: entry.seq, order: variantOrder(entry.variant), message };
  });

  const pending = (await Promise.all([...legacyCandidates, ...stateCandidates])).flatMap((item) =>
    item === undefined ? [] : [item],
  );
  pending.sort((left, right) => (left.order - right.order) || (left.seq - right.seq));
  return pending.map((item) => item.message);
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
      const messages = await collectReminders(
        input.runtime,
        event.step === 1 || rearmed,
        signal,
        rearmed && event.step !== 1,
      );
      for (const message of messages) {
        event.append(message);
      }
    },
  });
  const splice = eventBus.subscribe(CompactionCompleted, () => {
    compactionRearmPending = true;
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
  private nextSeq = 0;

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
      seq: this.nextSeq++,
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
      seq: this.nextSeq++,
      state: fold.initial(),
    };
    this.actor.send({ type: 'reminder.registerState', entry });
    if (this.actor.getLogicState<ReminderActorContext>().foldReady) {
      entry.state = foldHistory(entry.fold, this.actor.get(IAgentLoopService).messages());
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

function findInjections(history: readonly Message[], variant: string): number[] {
  const positions: number[] = [];
  history.forEach((message, index) => {
    const origin = message.attributes?.origin as PromptOrigin | undefined;
    if (origin?.kind === 'injection' && origin.variant === variant) positions.push(index);
  });
  return positions;
}

function survivedLatestCompaction(history: readonly Message[], variant: string): boolean {
  const summaryIndex = history.findLastIndex(isCompactionSummaryMessage);
  if (summaryIndex < 0) return false;
  return findInjections(history, variant).some((index) => index > summaryIndex);
}

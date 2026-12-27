import { createDecorator, IInstantiationService, type ServiceIdentifier } from '#/_base/di/instantiation';
import { Service } from '#/_base/di/service';

import type { IDisposable } from '#/_base/di/lifecycle';
import { isUserPromptSubmitHookPart } from '#/agent/contextMemory/hookParts';
import { USER_PROMPT_ORIGIN, type PromptOrigin } from '#/agent/contextMemory/types';
import { newMessageId } from '#/agent/contextMemory/messageId';
import { AgentLoopEvent } from '#/agent/loop/agentLoopEvent';
import { turnPromptText } from '#/agent/loop/turnEvents';
import type { IEventBus } from '#/app/event/eventBus';
import type { FinishReason } from '@moonshot-ai/core/llm/response';
import type { Message, UserMessage } from '@moonshot-ai/core/llm/message';
import { stripBundledSkillBlocks } from '@moonshot-ai/core/llm/origin';
import type { LoopEmitted, TurnStartingEvent, TurnTrigger } from '@moonshot-ai/core/loop/index';
import { abortError } from '#/_base/utils/abort';
import {
  PromptAborted,
  PromptCompleted,
  PromptQueued,
  PromptStarted,
  PromptSteered,
  PromptSubmitted,
} from '#/agent/prompt/promptEvents';
import {
  IAgentLoopService,
  type PromptCompletion,
  type PromptSnapshot,
  type PromptState,
  type TerminalPromptState,
  type TurnResult,
} from '#/agent/loop/loop';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { CoreErrors } from '#/_base/errors/codes';
import { Error2, isError2 } from '#/_base/errors/errors';
import { fromErrorPayload, isCodedError, toKimiErrorPayload } from '#/_base/errors/serialize';
import { PromptErrors } from '#/agent/prompt/errors';
import { IEventDispatcher } from '#/state/eventDispatcher';
import { stepStopReason } from '#/wire/turnOutcome';

export interface TurnGateView {
  readonly turnId: number;
  readonly trigger: TurnTrigger;
  readonly promptIds: readonly string[];
  readonly promptId?: string;
  readonly origin?: PromptOrigin;
  readonly message?: UserMessage;
  readonly promptOnly: boolean;
  readonly resumed: boolean;
  readonly gatePassed: boolean;
  readonly startBlocked: boolean;
  readonly ended: boolean;
  readonly steeredPromptIds: ReadonlySet<string>;
}

interface MutableTurnGateView {
  readonly turnId: number;
  readonly trigger: TurnTrigger;
  readonly promptIds: string[];
  promptId?: string;
  origin?: PromptOrigin;
  message?: UserMessage;
  readonly promptOnly: boolean;
  readonly resumed: boolean;
  gatePassed: boolean;
  startBlocked: boolean;
  ended: boolean;
  readonly steeredPromptIds: Set<string>;
  steps: number;
  providerFinishReason?: FinishReason;
  lastStopReason?: FinishReason;
  stopReason?: string;
}

export interface PromptProjection {
  readonly origin: PromptOrigin;
  readonly message: UserMessage;
  readonly userMessageId: string;
  readonly createdAt: string;
}

export interface ActivePrompt extends PromptProjection {
  readonly id: string;
  readonly promptId?: string;
}

export interface PromptRecord {
  readonly id: string;
  submitted?: boolean;
  entry?: UserMessage;
  failedEntry?: UserMessage;
  launchedTurnId?: number;
  started?: boolean;
  appended?: boolean;
}

interface PromptTerminal {
  readonly state: TerminalPromptState;
  readonly result?: TurnResult;
}

interface ActivePromptState {
  readonly turnId: number;
  readonly prompt?: ActivePrompt;
  readonly steeredPromptIds: Set<string>;
}

export interface PromptInboxSeed {
  readonly normal?: readonly UserMessage[];
  readonly notify?: readonly UserMessage[];
}

export interface IAgentPromptService {
  readonly _serviceBrand: undefined;

  turnView(turnId: number): TurnGateView | undefined;
  activePrompt(): ActivePrompt | undefined;
  isActive(id: string): boolean;
  isAnnounced(turnId: number): boolean;
  isAnnouncedPrompt(turnId: number, promptId: string): boolean;
  snapshot(id: string): PromptSnapshot | undefined;
  completion(id: string): PromptCompletion | undefined;
  pendingEntries(): readonly UserMessage[];

  admit(input: UserMessage, queued: boolean): { readonly id: string; readonly entry: UserMessage };
  prepareTurn(event: TurnStartingEvent): void;
  observe(event: LoopEmitted): void;
  settleEndedTurn(turnId: number): void;
  projectSteered(event: { readonly messages?: readonly UserMessage[]; readonly message?: UserMessage }): boolean;
  reset(inbox: PromptInboxSeed | undefined): void;
  close(): void;
}

export const IAgentPromptService: ServiceIdentifier<IAgentPromptService> =
  createDecorator<IAgentPromptService>('agentPromptService');

const EMPTY_SNAPSHOT_MESSAGE: UserMessage = { role: 'user', content: [] };

export class PromptService extends Service implements IAgentPromptService {
  declare readonly _serviceBrand: undefined;

  private readonly agentId: string;
  private readonly records = new Map<string, PromptRecord>();
  private readonly steered = new Map<string, PromptProjection>();
  private readonly terminalStates = new Map<string, PromptTerminal>();
  private readonly pendingTurns = new Map<number, UserMessage>();
  private readonly endedTurns = new Map<number, Extract<LoopEmitted, { type: 'turn.ended' }>>();
  private readonly turns = new Map<number, MutableTurnGateView>();
  private active: ActivePromptState | undefined;
  private closed = false;

  constructor(
    @IEventDispatcher private readonly dispatcher: IEventDispatcher,
    @IAgentScopeContext scopeContext: IAgentScopeContext,
    @IInstantiationService private readonly instantiation: IInstantiationService,
  ) {
    super();
    this.agentId = scopeContext.agentId;
  }

  private queueLength(includeCurrent: boolean): number {
    return this.instantiation.invokeFunction(
      (accessor) => accessor.get(IAgentLoopService).snapshot().queue.length + (includeCurrent ? 1 : 0),
    );
  }

  admit(input: UserMessage, queued: boolean): { readonly id: string; readonly entry: UserMessage } {
    const attributes = input.attributes;
    const id = attributes?.promptId ?? newMessageId();
    const origin = (attributes?.origin as PromptOrigin | undefined) ?? { kind: 'user' };
    const entry: UserMessage = {
      role: 'user',
      content: [...input.content],
      attributes: {
        ...attributes,
        promptId: id,
        origin,
        createdAt: attributes?.createdAt ?? new Date().toISOString(),
        userMessageId: attributes?.userMessageId ?? id,
      },
    };
    const record: PromptRecord = { id, entry, submitted: true };
    this.records.set(id, record);
    this.terminalStates.delete(id);
    this.steered.delete(id);
    const projection = projectionFromEntry(entry);
    this.publishSubmitted(projection, queued ? 'queued' : 'running');
    if (queued) this.publishQueued(projection, true);
    return { id, entry };
  }

  private ensure(entry: UserMessage, queued: boolean): PromptRecord {
    const id = entry.attributes?.promptId ?? newMessageId();
    const normalized: UserMessage = {
      ...entry,
      attributes: {
        ...entry.attributes,
        promptId: id,
        createdAt: entry.attributes?.createdAt ?? new Date().toISOString(),
        userMessageId: entry.attributes?.userMessageId ?? id,
      },
    };
    const existing = this.records.get(id);
    const record: PromptRecord = existing ?? { id };
    if (existing === undefined) this.records.set(id, record);
    record.entry = normalized;
    if (record.submitted !== true) {
      const projection = projectionFromEntry(normalized);
      this.publishSubmitted(projection, queued ? 'queued' : 'running');
      if (queued) this.publishQueued(projection, false);
      record.submitted = true;
    }
    return record;
  }

  turnView(turnId: number): TurnGateView | undefined {
    return this.turns.get(turnId);
  }

  snapshot(id: string): PromptSnapshot | undefined {
    const record = this.records.get(id);
    if (record === undefined) return undefined;
    const projection = this.projectionOf(id);
    const turnId = record.launchedTurnId;
    const result = this.terminalStates.get(id)?.result;
    const parent = projection === undefined ? undefined : this.parentPromptIdOf(id);
    return {
      id,
      userMessageId: projection?.userMessageId ?? '',
      createdAt: projection?.createdAt ?? '',
      state: this.stateOf(id),
      message: projection?.message ?? EMPTY_SNAPSHOT_MESSAGE,
      ...(turnId === undefined ? {} : { turnId }),
      ...(parent === undefined ? {} : { parentPromptId: parent }),
      ...(result === undefined ? {} : { result }),
    };
  }

  completion(id: string): PromptCompletion | undefined {
    const terminal = this.terminalStates.get(id);
    if (terminal === undefined) return undefined;
    return { promptId: id, state: terminal.state, result: terminal.result };
  }

  private stateOf(id: string): PromptState {
    if (this.isActive(id)) return 'running';
    if (this.steered.has(id)) return 'steered';
    return this.terminalStates.get(id)?.state ?? 'pending';
  }

  isActive(id: string): boolean {
    return this.active?.prompt?.id === id || this.active?.steeredPromptIds.has(id) === true;
  }

  activePrompt(): ActivePrompt | undefined {
    return this.active?.prompt;
  }

  pendingEntries(): readonly UserMessage[] {
    return [...this.pendingTurns.values()];
  }

  prepareTurn(event: TurnStartingEvent): void {
    const normal = event.pending.find((item) => item.kind === 'normal');
    if (normal === undefined) return;
    const record = this.ensure(normal.message as UserMessage, false);
    this.pendingTurns.set(event.turnId, record.entry ?? (normal.message as UserMessage));
  }

  isAnnounced(turnId: number): boolean {
    const view = this.turns.get(turnId);
    return view !== undefined && !view.ended;
  }

  isAnnouncedPrompt(turnId: number, promptId: string): boolean {
    const view = this.turns.get(turnId);
    return view !== undefined && !view.ended && view.promptIds.includes(promptId);
  }

  observe(event: LoopEmitted): void {
    switch (event.type) {
      case 'prompt.submitted':
        this.ensure(event.message, false);
        return;
      case 'prompt.notified':
        this.ensure(event.message, this.active !== undefined);
        return;
      case 'turn.started': {
        this.pendingTurns.delete(event.turnId);
        const promptIds = [...event.promptIds];
        const firstEntry = this.entryForPromptIds(promptIds, event.turnId);
        const firstProjection = firstEntry === undefined ? undefined : projectionFromEntry(firstEntry);
        const steeredPromptIds = new Set<string>();
        const view: MutableTurnGateView = {
          turnId: event.turnId,
          trigger: event.trigger,
          promptIds,
          ...(promptIds[0] === undefined ? {} : { promptId: promptIds[0] }),
          ...(event.trigger === 'continue' || firstProjection === undefined ? {} : { origin: firstProjection.origin }),
          ...(event.trigger === 'continue' || firstEntry === undefined ? {} : { message: firstEntry }),
          promptOnly: event.promptOnly === true,
          resumed: false,
          gatePassed: event.promptOnly === true && event.startBlocked !== true,
          startBlocked: false,
          ended: false,
          steeredPromptIds,
          steps: 0,
          stopReason: event.promptOnly === true ? 'prompt_only' : undefined,
        };
        this.turns.set(event.turnId, view);
        for (const id of promptIds) {
          const record = this.records.get(id);
          if (record === undefined || this.terminalStates.has(id)) continue;
          if (record.launchedTurnId === undefined) record.launchedTurnId = event.turnId;
        }
        this.active = { turnId: event.turnId, ...(firstProjection === undefined ? {} : { prompt: firstProjection }), steeredPromptIds };
        return;
      }
      case 'turn.resumed': {
        this.pendingTurns.delete(event.turnId);
        const promptIds = [...event.promptIds];
        const known = promptIds[0] === undefined ? undefined : this.records.get(promptIds[0]);
        const lastUser = known?.entry === undefined
          ? this.instantiation.invokeFunction((accessor) =>
              accessor.get(IAgentLoopService).messages().findLast((item): item is UserMessage => item.role === 'user'))
          : undefined;
        const message = known?.entry ?? lastUser;
        const promptId = message?.attributes?.promptId;
        const origin = message?.attributes?.origin as PromptOrigin | undefined;
        const view: MutableTurnGateView = {
          turnId: event.turnId,
          trigger: event.trigger,
          promptIds: promptId === undefined ? promptIds : promptIds.includes(promptId) ? promptIds : [promptId, ...promptIds],
          ...(promptId === undefined ? {} : { promptId }),
          ...(origin === undefined ? {} : { origin }),
          ...(message === undefined ? {} : { message }),
          promptOnly: false,
          resumed: true,
          gatePassed: true,
          startBlocked: false,
          ended: false,
          steeredPromptIds: new Set(),
          steps: 0,
          stopReason: undefined,
        };
        this.turns.set(event.turnId, view);
        this.active = { turnId: event.turnId, steeredPromptIds: view.steeredPromptIds };
        return;
      }
      case 'llm.delta.finish': {
        const view = this.turns.get(event.turnId);
        if (view !== undefined && !view.ended) view.providerFinishReason = event.finish.finishReason ?? undefined;
        return;
      }
      case 'message.appended': {
        const view = this.turns.get(event.turnId);
        if (event.source === 'normal' || event.source === 'notify') {
          const entry = event.message as UserMessage | undefined;
          if (entry === undefined) return;
          const record = this.ensure(entry, false);
          record.appended = true;
          if (view !== undefined && !view.ended) {
            view.gatePassed = true;
            const projection = projectionFromEntry(record.entry!);
            if (view.promptId === record.id || (view.promptId === undefined && !view.resumed && view.trigger !== 'continue')) {
              view.promptId = record.id;
              view.message = record.entry!;
              view.origin = projection.origin;
              if (this.active?.turnId === event.turnId) {
                this.active = { ...this.active, prompt: projection };
              }
            }
            if (event.source === 'notify' && this.active?.turnId === event.turnId) {
              view.steeredPromptIds.add(record.id);
              if (record.launchedTurnId === undefined) record.launchedTurnId = event.turnId;
            }
            if (!view.promptIds.includes(record.id)) view.promptIds.push(record.id);
            this.launchGatePassed(view);
          }
          return;
        }
        if (event.source === 'llm' && view !== undefined && !view.ended) {
          const assistant = event.message;
          if (assistant !== undefined && assistant.role === 'assistant' && assistant.toolCalls.length === 0) {
            view.lastStopReason = view.providerFinishReason ?? 'completed';
          }
        }
        return;
      }
      case 'step.started': {
        const view = this.turns.get(event.turnId);
        if (view === undefined || view.ended) return;
        view.steps = Math.max(view.steps, event.step);
        if (!view.gatePassed) {
          view.gatePassed = true;
          this.launchGatePassed(view);
        }
        return;
      }
      case 'tool.ended': {
        const view = this.turns.get(event.turnId);
        if (view !== undefined && !view.ended) view.lastStopReason = 'tool_calls';
        return;
      }
      case 'step.ended': {
        const view = this.turns.get(event.turnId);
        if (view === undefined || view.ended) return;
        const stopReason = stepStopReason(event.outcome);
        if (stopReason !== undefined) view.stopReason = stopReason;
        return;
      }
      case 'prompt.canceled':
        if (event.canceled) this.cancel(event.promptId);
        return;
      case 'turn.ended':
        this.onTurnEnded(event);
        return;
      case 'context.rejected':
      case 'context.settled':
      case 'hook.failed':
      case 'llm.delta.message_id':
      case 'llm.delta.part':
      case 'llm.delta.request_id':
      case 'llm.delta.response_header':
      case 'llm.delta.timing':
      case 'llm.delta.tool_call_end':
      case 'llm.delta.usage':
      case 'llm.ended':
      case 'llm.notice':
      case 'llm.requested':
      case 'llm.retry':
      case 'llm.started':
      case 'prompt.reminded':
      case 'prompt.steered':
      case 'system_prompt.settled':
      case 'tool.async_ended':
      case 'tool.delta':
      case 'tool.started':
      case 'tools.settled':
        return;
    }
  }

  projectSteered(event: { readonly messages?: readonly UserMessage[]; readonly message?: UserMessage }): boolean {
    const active = this.active;
    if (active === undefined) return false;
    let accepted = false;
    for (const entry of event.messages ?? (event.message === undefined ? [] : [event.message])) {
      const id = entry.attributes?.promptId;
      if (id === undefined) continue;
      this.ensure(entry, true);
      const projection = projectionFromEntry(entry);
      this.steered.set(id, projection);
      accepted = true;
      void this.dispatcher.dispatch(new PromptSteered({
        agentId: this.agentId,
        ...(active.prompt === undefined ? {} : { activePromptId: active.prompt.id }),
        promptIds: [id],
        messageId: id,
        content: stripBundledSkillBlocks({ content: projection.message.content, origin: projection.origin }),
        steeredAt: new Date().toISOString(),
      }));
    }
    return accepted;
  }

  cancel(id: string): boolean {
    for (const [turnId, entry] of this.pendingTurns) {
      if (entry.attributes?.promptId === id) this.pendingTurns.delete(turnId);
    }
    const record = this.records.get(id);
    if (record !== undefined && record.launchedTurnId !== undefined && record.appended !== true) {
      const view = this.turns.get(record.launchedTurnId);
      if (view !== undefined && !view.ended) {
        const index = view.promptIds.indexOf(id);
        if (index !== -1) view.promptIds.splice(index, 1);
        if (view.promptId === id) {
          const nextEntry = this.entryForPromptIds(view.promptIds, view.turnId);
          const nextProjection = nextEntry === undefined ? undefined : projectionFromEntry(nextEntry);
          view.promptId = view.promptIds[0];
          view.origin = view.trigger === 'continue' || nextProjection === undefined ? undefined : nextProjection.origin;
          view.message = view.trigger === 'continue' ? undefined : nextEntry;
          if (this.active?.turnId === view.turnId) {
            this.active = { ...this.active, prompt: nextProjection };
          }
        }
      }
      record.launchedTurnId = undefined;
    }
    if (record === undefined) return false;
    return this.settleTerminal(id, { state: 'cancelled' });
  }

  reset(inbox: PromptInboxSeed | undefined): void {
    this.closed = false;
    this.records.clear();
    this.steered.clear();
    this.terminalStates.clear();
    this.pendingTurns.clear();
    this.endedTurns.clear();
    this.turns.clear();
    this.active = undefined;
    if (inbox === undefined) return;
    for (const entry of inbox.normal ?? []) this.ensure(entry, false);
    for (const entry of inbox.notify ?? []) this.ensure(entry, false);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const record of this.records.values()) {
      if (this.terminalStates.has(record.id)) continue;
      this.terminalStates.set(record.id, { state: 'cancelled' });
      this.steered.delete(record.id);
    }
    this.pendingTurns.clear();
    this.endedTurns.clear();
    this.turns.clear();
    this.steered.clear();
    this.active = undefined;
  }

  override dispose(): void {
    this.close();
    super.dispose();
  }

  private entryForPromptIds(promptIds: readonly string[], turnId: number): UserMessage | undefined {
    for (const id of promptIds) {
      const record = this.records.get(id);
      if (record !== undefined && (record.launchedTurnId === undefined || record.launchedTurnId === turnId)) {
        if (record.entry !== undefined) return record.entry;
      }
    }
    return undefined;
  }

  private launchGatePassed(view: MutableTurnGateView): void {
    for (const id of view.promptIds) {
      const record = this.records.get(id);
      if (record === undefined || record.started === true || this.terminalStates.has(id)) continue;
      record.launchedTurnId ??= view.turnId;
      record.started = true;
      this.publishStarted(id);
    }
  }

  private onTurnEnded(event: Extract<LoopEmitted, { type: 'turn.ended' }>): void {
    this.pendingTurns.delete(event.turnId);
    const view = this.turns.get(event.turnId);
    const startBlocked = event.outcome.type === 'blocked' && event.outcome.at === 'turn.starting';
    if (view !== undefined) {
      view.ended = true;
      view.startBlocked = startBlocked;
      if (startBlocked) view.gatePassed = false;
    }
    if (this.active?.turnId === event.turnId) this.active = undefined;
    this.endedTurns.set(event.turnId, event);
  }

  settleEndedTurn(turnId: number): void {
    const event = this.endedTurns.get(turnId);
    if (event === undefined) return;
    this.endedTurns.delete(turnId);
    const view = this.turns.get(turnId);
    const startBlocked = view?.startBlocked ?? (event.outcome.type === 'blocked' && event.outcome.at === 'turn.starting');
    const result = turnResultOf(event, view?.steps ?? 0, view?.lastStopReason, view?.stopReason);
    const ids = new Set<string>(view?.promptIds ?? []);
    for (const record of this.records.values()) {
      if (record.launchedTurnId === turnId) ids.add(record.id);
    }
    const requeueNotify = startBlocked && view?.trigger === 'notify';
    for (const id of ids) {
      const record = this.records.get(id);
      if (record === undefined || this.terminalStates.has(id)) continue;
      if (requeueNotify) {
        record.launchedTurnId = undefined;
        record.started = undefined;
        continue;
      }
      if (startBlocked && result.type === 'failed' && record.failedEntry === undefined) {
        record.failedEntry = record.entry;
      }
      this.settleCompletion(record, result);
    }
  }

  private settleCompletion(record: PromptRecord, result: TurnResult): void {
    const state = result.type === 'cancelled'
      ? 'cancelled'
      : result.type === 'failed' || result.type === 'blocked' ? result.type : 'completed';
    this.settleTerminal(record.id, { state, result });
  }

  private settleTerminal(id: string, terminal: PromptTerminal): boolean {
    if (this.terminalStates.has(id)) return false;
    this.terminalStates.set(id, terminal);
    this.steered.delete(id);
    if (terminal.state === 'cancelled') this.publishAborted(id);
    else this.publishCompleted(id, terminal.state);
    return true;
  }

  private parentPromptIdOf(id: string): string | undefined {
    for (const view of this.turns.values()) {
      if (view.steeredPromptIds.has(id) && view.promptId !== undefined) return view.promptId;
    }
    return undefined;
  }

  private projectionOf(id: string): PromptProjection | undefined {
    const failedEntry = this.records.get(id)?.failedEntry;
    if (failedEntry !== undefined) return projectionFromEntry(failedEntry);
    if (this.active?.prompt?.id === id) return this.active.prompt;
    if (this.active?.steeredPromptIds.has(id) === true) {
      const steered = this.steered.get(id);
      if (steered !== undefined) return steered;
    }
    const steered = this.steered.get(id);
    if (steered !== undefined) return steered;
    const entry = this.records.get(id)?.entry;
    if (entry !== undefined) return projectionFromEntry(entry);
    return undefined;
  }

  private publishSubmitted(projection: PromptProjection & { readonly id?: string }, status: 'running' | 'queued'): void {
    const promptId = projection.id ?? projection.message.attributes?.promptId;
    if (promptId === undefined) return;
    void this.dispatcher.dispatch(new PromptSubmitted({
      agentId: this.agentId,
      promptId,
      userMessageId: projection.userMessageId,
      status,
      content: stripBundledSkillBlocks({ content: projection.message.content, origin: projection.origin }),
      origin: projection.origin,
      clientMetadata: projection.origin.kind === 'user' ? projection.origin.clientMetadata : undefined,
      createdAt: projection.createdAt,
    }));
  }

  private publishQueued(projection: PromptProjection & { readonly id?: string }, includeCurrent: boolean): void {
    const promptId = projection.id ?? projection.message.attributes?.promptId;
    if (promptId === undefined) return;
    void this.dispatcher.dispatch(new PromptQueued({
      agentId: this.agentId,
      promptId,
      content: stripBundledSkillBlocks({ content: projection.message.content, origin: projection.origin }),
      clientMetadata: projection.origin.kind === 'user' ? projection.origin.clientMetadata : undefined,
      queueLength: this.queueLength(includeCurrent),
    }));
  }

  private publishStarted(promptId: string): void {
    void this.dispatcher.dispatch(new PromptStarted({ agentId: this.agentId, promptId }));
  }

  private publishCompleted(promptId: string, reason: 'completed' | 'failed' | 'blocked'): void {
    void this.dispatcher.dispatch(new PromptCompleted({
      agentId: this.agentId,
      promptId,
      finishedAt: new Date().toISOString(),
      reason,
    }));
  }

  private publishAborted(promptId: string): void {
    void this.dispatcher.dispatch(new PromptAborted({
      agentId: this.agentId,
      promptId,
      abortedAt: new Date().toISOString(),
    }));
  }
}

function projectionFromEntry(entry: UserMessage): ActivePrompt {
  const id = entry.attributes?.promptId ?? newMessageId();
  const origin = (entry.attributes?.origin as PromptOrigin | undefined) ?? { kind: 'user' };
  return {
    id,
    promptId: id,
    origin,
    message: entry,
    userMessageId: entry.attributes?.userMessageId ?? id,
    createdAt: entry.attributes?.createdAt ?? new Date().toISOString(),
  };
}

function turnResultOf(
  event: Extract<LoopEmitted, { type: 'turn.ended' }>,
  steps: number,
  lastStopReason: FinishReason | undefined,
  stopReason: string | undefined,
): TurnResult {
  const outcome = event.outcome;
  if (outcome.type === 'aborted') {
    return { type: 'cancelled', steps, reason: outcome.reason ?? abortError('Turn aborted') };
  }
  if (outcome.type === 'failed') {
    const failure = outcome.error;
    const error = (isError2(failure) ? failure : undefined)
      ?? (isCodedError(failure) ? fromErrorPayload(toKimiErrorPayload(failure)) : undefined)
      ?? failure
      ?? new Error('Turn failed');
    return { type: 'failed', steps, error };
  }
  if (outcome.type === 'blocked') {
    const cause = outcome.cause;
    if (outcome.at === 'turn.starting') {
      const blocked = cause.reason === 'blocked';
      const message = cause.message ?? cause.reason;
      const error = new Error2(blocked ? PromptErrors.codes.PROMPT_BLOCKED : CoreErrors.codes.INTERNAL, message);
      return blocked ? { type: 'blocked', steps: 0, error } : { type: 'failed', steps: 0, error };
    }
    const error = new Error2(CoreErrors.codes.INTERNAL, cause.message ?? cause.reason);
    return { type: 'failed', steps, error };
  }
  return {
    type: 'completed',
    steps,
    truncated: lastStopReason === 'truncated',
    stopReason,
  };
}

export function promptHistoryEntry(event: { readonly message: Message }): UserMessage | undefined {
  return event.message.role === 'user' ? event.message : undefined;
}

export interface TurnStart {
  readonly turnId: number;
  readonly promptId?: string;
  readonly origin: PromptOrigin;
  readonly prompt?: string;
}

export function turnStartFromView(view: TurnGateView): TurnStart {
  const origin = view.origin ?? USER_PROMPT_ORIGIN;
  const promptId = view.promptId;
  const base = promptId === undefined ? { turnId: view.turnId, origin } : { turnId: view.turnId, promptId, origin };
  if (view.message === undefined) return base;
  const prompt = turnPromptText(
    view.message.content.filter((part) => !isUserPromptSubmitHookPart(part)),
    origin,
  );
  return prompt === undefined ? base : { ...base, prompt };
}

export function onTurnStarted(
  bus: IEventBus,
  prompts: IAgentPromptService,
  handler: (view: TurnGateView, envelope: AgentLoopEvent) => void,
): IDisposable {
  let lastStartedTurnId: number | undefined;
  const fire = (turnId: number, envelope: AgentLoopEvent): void => {
    if (lastStartedTurnId === turnId) return;
    const view = prompts.turnView(turnId);
    if (view === undefined || view.ended || view.startBlocked || !view.gatePassed) return;
    lastStartedTurnId = turnId;
    handler(view, envelope);
  };
  return bus.subscribe(AgentLoopEvent, (envelope) => {
    const { event } = envelope;
    if (event.type === 'turn.started' || event.type === 'turn.resumed') {
      lastStartedTurnId = undefined;
      fire(event.turnId, envelope);
      return;
    }
    if (event.type === 'message.appended') {
      if (event.source !== 'normal' && event.source !== 'notify') return;
      fire(event.turnId, envelope);
      return;
    }
    if (event.type === 'step.started') {
      fire(event.turnId, envelope);
    }
  });
}

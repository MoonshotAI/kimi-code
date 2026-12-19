import type { IEventDispatcher } from '#/state/eventDispatcher';
import type { ContextMessage, PromptOrigin } from '#/agent/contextMemory/types';
import { stripBundledSkillBlocks } from '@moonshot-ai/core/llm/origin';
import type { Message, UserMessage } from '@moonshot-ai/core/llm/message';
import { newMessageId } from '#/agent/contextMemory/messageId';
import {
  PromptAborted,
  PromptCompleted,
  PromptQueued,
  PromptStarted,
  PromptSteered,
  PromptSubmitted,
} from '#/agent/prompt/promptEvents';
import type { LoopEmitted, TurnStartingEvent, TurnTrigger } from '@moonshot-ai/core/loop/index';
import type {
  PromptCompletion,
  PromptSnapshot,
  PromptState,
  TerminalPromptState,
  Turn,
  TurnResult,
} from './loop';

export interface PromptProjection {
  readonly origin: PromptOrigin;
  readonly message: ContextMessage;
  readonly userMessageId: string;
  readonly createdAt: string;
}

export interface ActivePrompt extends PromptProjection {
  readonly id: string;
  readonly promptId?: string;
}

export interface PendingTurn {
  readonly entry: UserMessage;
  readonly prompt?: PromptRecord;
  readonly trigger: TurnTrigger;
  message: UserMessage;
}

export interface PromptRecord {
  readonly id: string;
  submitted?: boolean;
  admittedAsTurn?: boolean;
  entry?: UserMessage;
  failedEntry?: UserMessage;
  launchedTurn?: Turn;
}

interface PromptTerminal {
  readonly state: TerminalPromptState;
  readonly result?: TurnResult;
}

interface ActivePromptState extends ActivePrompt {
  readonly steeredPromptIds: Set<string>;
}

const EMPTY_SNAPSHOT_MESSAGE: ContextMessage = { role: 'user', content: [] };

export class AgentPromptProjection {
  private readonly records = new Map<string, PromptRecord>();
  private readonly steered = new Map<string, PromptProjection>();
  private readonly terminalStates = new Map<string, PromptTerminal>();
  private readonly pendingTurns = new Map<number, PendingTurn>();
  private readonly entriesByTurn = new Map<number, UserMessage>();
  private readonly materializedTurnIds = new Map<string, number>();
  private active: ActivePromptState | undefined;

  constructor(
    private readonly dispatcher: IEventDispatcher,
    private readonly agentId: string,
    private readonly queueLength: (includeCurrent: boolean) => number,
  ) {}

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
    const record: PromptRecord = { id, entry, submitted: true, admittedAsTurn: !queued };
    this.records.set(id, record);
    this.terminalStates.delete(id);
    this.steered.delete(id);
    const projection = projectionFromEntry(entry);
    this.publishSubmitted(projection, queued ? 'queued' : 'running');
    if (queued) this.publishQueued(projection, true);
    return { id, entry };
  }

  ensure(entry: UserMessage, queued: boolean): PromptRecord {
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

  snapshot(id: string): PromptSnapshot | undefined {
    const record = this.records.get(id);
    if (record === undefined) return undefined;
    const projection = this.projectionOf(id);
    const turnId = record.launchedTurn?.id;
    const result = this.terminalStates.get(id)?.result;
    return {
      id,
      userMessageId: projection?.userMessageId ?? '',
      createdAt: projection?.createdAt ?? '',
      state: this.stateOf(id),
      message: projection?.message ?? EMPTY_SNAPSHOT_MESSAGE,
      ...(turnId === undefined ? {} : { turnId }),
      ...(result === undefined ? {} : { result }),
    };
  }

  admittedAsTurn(id: string): boolean {
    return this.records.get(id)?.admittedAsTurn === true;
  }

  launchedTurn(id: string): Turn | undefined {
    return this.records.get(id)?.launchedTurn;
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
    return this.active?.id === id || this.active?.steeredPromptIds.has(id) === true;
  }

  activePrompt(): ActivePrompt | undefined {
    return this.active;
  }

  hasPendingTurns(): boolean {
    return this.pendingTurns.size > 0;
  }

  pendingEntries(): readonly UserMessage[] {
    return [...this.pendingTurns.values()].map((pending) => pending.entry);
  }

  pending(turnId: number): PendingTurn | undefined {
    return this.pendingTurns.get(turnId);
  }

  prepareTurn(event: TurnStartingEvent): PendingTurn | undefined {
    const normal = event.pending.find((item) => item.kind === 'normal');
    if (normal === undefined) return undefined;
    const entry = normal.message;
    const prompt = this.ensure(entry, false);
    const pending: PendingTurn = { entry, prompt, trigger: event.trigger, message: entry };
    this.pendingTurns.set(event.turnId, pending);
    return pending;
  }

  activatePending(turnId: number): PendingTurn | undefined {
    const pending = this.pendingTurns.get(turnId);
    this.pendingTurns.delete(turnId);
    return pending;
  }

  activatePromptOnly(event: Extract<LoopEmitted, { type: 'turn.started' }>): PendingTurn | undefined {
    const entry = event.message;
    if (entry === undefined) return undefined;
    const prompt = this.ensure(entry, false);
    const pending: PendingTurn = { entry, prompt, trigger: event.trigger, message: entry };
    this.pendingTurns.set(event.turnId, pending);
    return this.activatePending(event.turnId);
  }

  begin(record: PromptRecord, entry: UserMessage): ActivePrompt {
    record.entry = entry;
    const projection = projectionFromEntry(entry);
    const prompt: ActivePromptState = {
      id: record.id,
      promptId: record.id,
      origin: projection.origin,
      message: projection.message,
      userMessageId: projection.userMessageId,
      createdAt: projection.createdAt,
      steeredPromptIds: new Set(),
    };
    this.active = prompt;
    if (record.submitted !== true) {
      this.publishSubmitted(prompt, 'running');
      record.submitted = true;
    }
    return prompt;
  }

  launched(record: PromptRecord, turn: Turn): void {
    if (record.launchedTurn !== undefined || this.terminalStates.has(record.id)) return;
    record.launchedTurn = turn;
    this.publishStarted(record.id);
  }

  complete(turnId: number, result: TurnResult): void {
    for (const record of this.records.values()) {
      if (record.launchedTurn?.id === turnId) this.settleCompletion(record, result);
    }
  }

  materialized(turn: Turn): void {
    const active = this.active;
    if (active === undefined) return;
    for (const [id, turnId] of this.materializedTurnIds) {
      if (turnId !== turn.id) continue;
      active.steeredPromptIds.add(id);
      const record = this.records.get(id);
      if (record !== undefined) this.launched(record, turn);
      this.materializedTurnIds.delete(id);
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
        activePromptId: active.id,
        promptIds: [id],
        messageId: id,
        content: stripBundledSkillBlocks(projection.message),
        steeredAt: new Date().toISOString(),
      }));
    }
    return accepted;
  }

  appended(event: Extract<LoopEmitted, { type: 'message.appended' }>): void {
    if (event.source !== 'normal' && event.source !== 'notify') return;
    const entry = event.message as UserMessage;
    this.entriesByTurn.set(event.turnId, entry);
    this.ensure(entry, false);
    const id = entry.attributes?.promptId;
    if (event.source === 'notify' && id !== undefined) this.materializedTurnIds.set(id, event.turnId);
  }

  entryForTurn(turnId: number): UserMessage | undefined {
    return this.entriesByTurn.get(turnId);
  }

  gateRejected(turnId: number, state: 'blocked' | 'failed'): void {
    const pending = this.pendingTurns.get(turnId);
    this.pendingTurns.delete(turnId);
    const record = pending?.prompt;
    if (record === undefined || this.terminalStates.has(record.id)) return;
    if (state === 'failed') record.failedEntry = pending?.entry;
    this.settleTerminal(record.id, { state });
  }

  project(event: LoopEmitted): void {
    if (event.type !== 'prompt.canceled' || !event.canceled) return;
    this.cancel(event.promptId);
  }

  cancel(id: string): boolean {
    const record = this.records.get(id);
    for (const [turnId, pending] of this.pendingTurns) {
      if (pending.entry.attributes?.promptId === id || (record !== undefined && pending.prompt === record)) {
        this.pendingTurns.delete(turnId);
      }
    }
    for (const [turnId, entry] of this.entriesByTurn) {
      if (entry.attributes?.promptId === id) this.entriesByTurn.delete(turnId);
    }
    this.materializedTurnIds.delete(id);
    if (record === undefined) return false;
    return this.settleTerminal(id, { state: 'cancelled' });
  }

  endActive(prompt: ActivePrompt): void {
    if (this.active === prompt) this.active = undefined;
  }

  close(): void {
    for (const record of this.records.values()) {
      if (this.terminalStates.has(record.id)) continue;
      this.terminalStates.set(record.id, { state: 'cancelled' });
      this.steered.delete(record.id);
    }
    this.pendingTurns.clear();
    this.entriesByTurn.clear();
    this.materializedTurnIds.clear();
    this.steered.clear();
    this.active = undefined;
  }

  private settleCompletion(record: PromptRecord, result: TurnResult): void {
    const state = result.type === 'cancelled' ? 'cancelled' : result.type === 'failed' ? 'failed' : 'completed';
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

  private projectionOf(id: string): PromptProjection | undefined {
    const failedEntry = this.records.get(id)?.failedEntry;
    if (failedEntry !== undefined) return projectionFromEntry(failedEntry);
    if (this.active?.id === id || this.active?.steeredPromptIds.has(id) === true) {
      const active = this.active.id === id ? this.active : this.steered.get(id);
      if (active !== undefined) return active;
    }
    const steered = this.steered.get(id);
    if (steered !== undefined) return steered;
    const entry = this.records.get(id)?.entry;
    if (entry !== undefined) return projectionFromEntry(entry);
    return undefined;
  }

  private publishSubmitted(projection: PromptProjection & { readonly id?: string }, status: 'running' | 'queued'): void {
    const promptId = projection.id ?? projection.message.id;
    if (promptId === undefined) return;
    void this.dispatcher.dispatch(new PromptSubmitted({
      agentId: this.agentId,
      promptId,
      userMessageId: projection.userMessageId,
      status,
      content: stripBundledSkillBlocks(projection.message),
      origin: projection.origin,
      clientMetadata: projection.origin.kind === 'user' ? projection.origin.clientMetadata : undefined,
      createdAt: projection.createdAt,
    }));
  }

  private publishQueued(projection: PromptProjection & { readonly id?: string }, includeCurrent: boolean): void {
    const promptId = projection.id ?? projection.message.id;
    if (promptId === undefined) return;
    void this.dispatcher.dispatch(new PromptQueued({
      agentId: this.agentId,
      promptId,
      content: stripBundledSkillBlocks(projection.message),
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
  const origin = (entry.attributes?.origin as PromptOrigin | undefined) ?? { kind: 'user' };
  return {
    id: entry.attributes?.promptId ?? newMessageId(),
    promptId: entry.attributes?.promptId,
    origin,
    message: {
      role: 'user',
      content: [...entry.content],
      id: entry.attributes?.promptId,
      origin: entry.attributes?.origin as PromptOrigin | undefined,
    },
    userMessageId: entry.attributes?.userMessageId ?? entry.attributes?.promptId ?? '',
    createdAt: entry.attributes?.createdAt ?? new Date().toISOString(),
  };
}

export function promptHistoryEntry(event: { readonly message: Message }): UserMessage | undefined {
  return event.message.role === 'user' ? event.message : undefined;
}

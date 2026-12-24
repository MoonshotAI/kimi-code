import { createHash, randomUUID } from 'node:crypto';
import { freeze } from 'immer';

import type { IDisposable } from '#/_base/di/lifecycle';
import type { KimiErrorPayload } from '#/_base/errors/serialize';
import { toKimiErrorPayload } from '#/errors';
import type { ToolInputDisplay } from '#/tool/toolInputDisplay';
import type { IWireService } from '#/wire/wire';
import type { WireLine } from '#/wire/tree/tree';
import { normalizeLegacyTurnSteerRecords } from '#/wire/human';
import { WireTurnClock } from '#/wire/turnClock';
import { isVisibleWireTurnAppend, isWireTurnClockOnly, matchWireTurnInputRecords } from '#/wire/turnInput';
import type { WireRecord } from '#/wire/record';
import { dehydrateLoopJournalRecord } from '#/wire/dehydrate';
import type { IEventDispatcher } from '#/state/eventDispatcher';
import type { IEventBus } from '#/app/event/eventBus';
import type { ISessionRequestAttributionService } from '#/session/requestAttribution/requestAttribution';
import { ContextAppendLoopEvent, ContextAppendMessage, ContextClear } from '#/agent/contextMemory/contextEvents';
import type { ContextMessage, PromptOrigin } from '#/agent/contextMemory/types';
import type { ProfileBindingSnapshot } from '#/agent/profile/profile';
import {
  EMPTY_LOOP_PROFILE,
  reduceLoopConfigUpdate,
  reduceLoopProfileBind,
  reduceLoopActiveTools,
} from '#/agent/profile/profileOps';
import { applyContextCompactionRecord } from '#/agent/contextMemory/contextOps';
import { cutTurnUndo, wireLinesOf } from '#/agent/undo/turnUndo';
import {
  foldAppendMessage,
  foldLoopEvent,
  foldSettle,
  resetFold,
  type LoopRecordedEvent,
} from '#/agent/contextMemory/loopEventFold';
import type { AssistantMessage, Message, ToolDescription, UserMessage } from '@moonshot-ai/core/llm/message';
import { toPublicUsage } from '@moonshot-ai/core/llm/usage';

import { CoreLoopEvent, isTurnStartingBlocked, turnOutcomeReason, turnStartingBlockedError } from './coreLoopEvent';
import { contextFromHistoryEntry, historyFromContextPreservingToolNotes } from './history';
import type { TurnResult } from './loop';
import { ToolsSettled, TurnCancel, TurnEnded, TurnPrompt, turnInterruptReason, type TurnReplyModel } from './turnOps';
import type {
  LoopEmitted,
  LoopInput,
  RemindMessage,
  StepOutcome,
  TurnOutcome,
} from '@moonshot-ai/core/loop/index';

export interface LoopJournalSnapshot {
  readonly input: LoopInput;
  readonly profile?: ProfileBindingSnapshot;
  readonly profileBound: boolean;
}

export interface LoopJournalCommitOptions {
  readonly events: IEventBus;
  readonly attribution: ISessionRequestAttributionService;
}

export interface TurnEndedCommit {
  readonly event: Extract<LoopEmitted, { type: 'turn.ended' }>;
  readonly result: TurnResult;
  readonly durationMs: number;
  readonly requestId: string | undefined;
  readonly replyModel?: { readonly requestId?: string; readonly model: TurnReplyModel };
}

interface PendingTurn {
  readonly entry?: UserMessage;
  readonly trigger: 'normal' | 'notify' | 'continue';
  readonly consumedPromptIds: string[];
  prompted: boolean;
  recorded: boolean;
}

interface StepJournal {
  readonly uuid: string;
  readonly streamedBlocks: Map<number, { startedAt: number; endedAt: number }>;
  started: boolean;
  assistant?: AssistantMessage;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function entryKey(entry: RemindMessage): string {
  return JSON.stringify([
    entry.role,
    entry.content,
    'toolCallId' in entry ? entry.toolCallId : undefined,
  ]);
}

function observeTurnRecord(clock: WireTurnClock, record: WireRecord): void {
  switch (record.type) {
    case 'turn.prompt': {
      const explicit = record['turnId'];
      clock.assignPrompt(typeof explicit === 'number' ? explicit : undefined);
      return;
    }
    case 'turn.ended': {
      const turnId = record['turnId'];
      if (typeof turnId === 'number' && Number.isInteger(turnId)) clock.observe(turnId);
      return;
    }
    case 'turn.cancel': {
      const turnId = record['turnId'];
      if (record['target'] === undefined || typeof turnId !== 'number') return;
      clock.cancelQueued(turnId);
      return;
    }
    case 'context.append_loop_event': {
      const event = record['event'];
      if (!isObject(event) || event['type'] === 'tool.result' || typeof event['turnId'] !== 'string') return;
      const turnId = Number.parseInt(event['turnId'], 10);
      if (Number.isInteger(turnId)) clock.observe(turnId);
      return;
    }
  }
}

function loopSnapshot(lines: readonly WireLine[]): LoopJournalSnapshot {
  return restoreLoopJournal(lines.map(({ record }) => record));
}

export function restoreLoopJournal(records: readonly WireRecord[]): LoopJournalSnapshot {
  records = normalizeLegacyTurnSteerRecords(records);
  const clock = new WireTurnClock();
  for (const record of records) observeTurnRecord(clock, record);

  const contextRecords: WireRecord[] = [];
  for (const record of records) appendContextRecord(contextRecords, record);
  return snapshotOf(foldContext(contextRecords), clock.nextTurnId);
}

function appendContextRecord(tail: WireRecord[], record: WireRecord, priorPrompts?: ReadonlySet<string>): void {
  if (record.type !== 'context.undo') {
    tail.push(record);
    return;
  }
  const count = record['count'];
  if (typeof count !== 'number') return;
  const { cut } = cutTurnUndo(wireLinesOf(tail), new Set(), count);
  if (cut === undefined) return;
  const removed = tail.splice(cut.index);
  const surviving = new Set<string>();
  for (const entry of tail) {
    if (entry.type === 'turn.prompt' && typeof entry['promptId'] === 'string') surviving.add(entry['promptId']);
  }
  for (const entry of removed) {
    if (entry.type !== 'context.append_message') continue;
    const { origin } = entry['message'] as ContextMessage;
    if (origin?.kind !== 'injection') continue;
    const owner = origin.ownerPromptId;
    if (owner === undefined || surviving.has(owner) || priorPrompts?.has(owner)) tail.push(entry);
  }
}

interface LoopCheckpoint {
  readonly context: readonly ContextMessage[];
  readonly profile?: ProfileBindingSnapshot;
  readonly profileBound: boolean;
  readonly settledTools?: readonly ToolDescription[];
  readonly requestingStep?: LoopRecordedEvent;
}

function foldContext(records: readonly WireRecord[], base?: LoopCheckpoint): LoopCheckpoint {
  let context: readonly ContextMessage[] = base === undefined ? [] : resetFold([...base.context]);
  let profile = base?.profile;
  let profileBound = base?.profileBound ?? false;
  let settledTools = base?.settledTools;
  let requestingStep = base?.requestingStep;
  if (requestingStep !== undefined) context = foldLoopEvent(context, requestingStep, true);
  for (const record of records) {
    switch (record.type) {
      case 'profile.bind':
        profile = reduceLoopProfileBind(profile, record as never);
        profileBound = true;
        break;
      case 'config.update':
        profile = reduceLoopConfigUpdate(profile ?? EMPTY_LOOP_PROFILE, record as never);
        break;
      case 'tools.set_active_tools':
        profile = reduceLoopActiveTools(profile ?? EMPTY_LOOP_PROFILE, record['names'] as readonly string[]);
        break;
      case 'tools.reset_active_tools':
        profile = reduceLoopActiveTools(profile ?? EMPTY_LOOP_PROFILE, undefined);
        break;
      case 'tools.settled': {
        const parsed = ToolsSettled.schema.safeParse(record);
        if (parsed.success) settledTools = parsed.data.tools;
        break;
      }
      case 'context.append_message':
        context = foldAppendMessage(context, record['message'] as ContextMessage, true);
        break;
      case 'context.append_loop_event': {
        const event = record['event'] as LoopRecordedEvent;
        requestingStep = event.type === 'step.begin' ? event : undefined;
        context = foldLoopEvent(context, event, true);
        break;
      }
      case 'context.apply_compaction':
        context = applyContextCompactionRecord(
          context,
          record as unknown as Parameters<typeof applyContextCompactionRecord>[1],
        );
        if (requestingStep !== undefined) context = foldLoopEvent(context, requestingStep, true);
        break;
      case 'context.clear':
        context = [];
        requestingStep = undefined;
        break;
    }
  }
  return { context, profile, profileBound, settledTools, requestingStep };
}

function snapshotOf(state: LoopCheckpoint, nextTurnId: number): LoopJournalSnapshot {
  const { profile, profileBound, settledTools: tools } = state;
  const context = freeze(foldSettle(state.context), true);
  const systemPrompt = profile?.systemPrompt;
  return {
    profile,
    profileBound,
    input: {
      profile: systemPrompt === undefined && tools === undefined
        ? undefined
        : {
            ...(systemPrompt === undefined ? {} : { systemPrompt }),
            ...(tools === undefined ? {} : { tools }),
          },
      messages: historyFromContextPreservingToolNotes(
        context.map((message) => message.llmTiming === undefined ? message : { ...message, llmTiming: undefined }),
      ),
      inbox: { normal: [], notify: [], remind: [] },
      nextTurnId,
    },
  };
}

function inputKey(input: unknown): string | undefined {
  const json = JSON.stringify(input);
  return json === undefined ? undefined : createHash('sha256').update(json).digest('base64');
}

function inputOrigin(origin: unknown) {
  if (!isObject(origin)) return undefined;
  return { kind: origin['kind'], trigger: origin['trigger'], phase: origin['phase'] };
}

function inputHeader(record: WireRecord): WireRecord {
  return {
    type: record.type,
    promptId: record['promptId'],
    messageId: record['messageId'],
    origin: inputOrigin(record['origin']),
    input: inputKey(record['input']),
  };
}

export function createLoopProjection(lines: readonly WireLine[]) {
  const source = new WireTurnClock();
  const clock = new WireTurnClock();
  const segments = new Map<number, number>();
  let active: number | undefined;
  const inputs: WireRecord[] = [];
  const adjacentSteers = new Set<number>();
  let previousVisible = false;
  const priorPrompts = new Set<string>();
  const tail: WireRecord[] = [];
  let base: LoopCheckpoint | undefined;
  let boundaryMessage: WireRecord | undefined;

  function observe(record: WireRecord): void {
    if (previousVisible && record.type === 'turn.steer') adjacentSteers.add(inputs.length);
    previousVisible = isVisibleWireTurnAppend(record);
    const explicit = record['turnId'];
    const id = typeof explicit === 'number' && Number.isInteger(explicit) ? explicit : undefined;
    switch (record.type) {
      case 'turn.prompt':
      case 'turn.steer': {
        const steer = record.type === 'turn.steer';
        const key = steer ? id ?? active : id;
        const turnId = steer && key !== undefined && segments.has(key) ? source.assignSteer() : source.assignPrompt(key);
        active = key ?? turnId;
        segments.set(active, turnId);
        clock.assignPrompt(turnId);
        if (!isWireTurnClockOnly(record)) inputs.push(inputHeader(record));
        return;
      }
      case 'turn.cancel':
      case 'turn.ended': {
        const key = id ?? active;
        const segment = key === undefined ? undefined : segments.get(key);
        const turnId = segment ?? id;
        if (record.type === 'turn.ended') {
          if (turnId !== undefined) {
            source.observe(turnId);
            clock.observe(turnId);
          }
          if (id === undefined || active === id) active = undefined;
        } else if (record['target'] !== undefined && turnId !== undefined) {
          source.cancelQueued(turnId);
          clock.cancelQueued(turnId);
        }
        return;
      }
      case 'context.append_loop_event': {
        const event = record['event'];
        if (isObject(event) && typeof event['turnId'] === 'string' && event['type'] !== 'tool.result') {
          const turnId = Number.parseInt(event['turnId'], 10);
          if (Number.isInteger(turnId)) clock.observe(segments.get(turnId) ?? turnId);
        }
        return;
      }
      case 'context.append_message': {
        const message = record['message'] as ContextMessage;
        if (message.role === 'user') {
          inputs.push({
            type: record.type,
            message: { role: 'user', id: message.id, origin: inputOrigin(message.origin), content: inputKey(message.content) },
          });
        }
      }
    }
  }

  function checkpoint(record: WireRecord): void {
    const state = foldContext(tail, base);
    for (const entry of tail) {
      if (entry.type === 'turn.prompt' && typeof entry['promptId'] === 'string') priorPrompts.add(entry['promptId']);
      if (entry.type !== 'context.append_message') continue;
      const { role, id, origin } = entry['message'] as ContextMessage;
      const ownerPromptId = origin?.kind === 'injection' ? origin.ownerPromptId : undefined;
      boundaryMessage = { type: entry.type, message: { role, id, origin: { kind: origin?.kind, ownerPromptId } } };
    }
    base = record.type === 'context.clear'
      ? { ...state, context: [], requestingStep: undefined }
      : { ...state, context: applyContextCompactionRecord(
          state.context, record as unknown as Parameters<typeof applyContextCompactionRecord>[1],
        ) };
    tail.length = 0;
  }

  function requiresReplay({ record }: WireLine): boolean {
    if (record.type === 'turn.steer' && adjacentSteers.size > 0) {
      const before = matchWireTurnInputRecords(inputs, true);
      const after = matchWireTurnInputRecords([...inputs, inputHeader(record)], true);
      return before.some(({ inputIndex, appendIndex }, i) => {
        const adjacent = appendIndex + 1;
        return adjacentSteers.has(adjacent) && (inputIndex === adjacent) !== (after[i]!.inputIndex === adjacent);
      });
    }
    if (boundaryMessage === undefined || record.type !== 'context.undo') return false;
    const count = record['count'];
    if (typeof count !== 'number') return false;
    return cutTurnUndo(wireLinesOf([boundaryMessage, ...tail]), new Set(), count).cut?.index === 0;
  }

  function apply(record: WireRecord): void {
    switch (record.type) {
      case 'context.clear':
      case 'context.apply_compaction':
        checkpoint(record);
        return;
      case 'turn.prompt':
      case 'context.append_message':
      case 'context.append_loop_event':
      case 'context.undo':
      case 'profile.bind':
      case 'config.update':
      case 'tools.set_active_tools':
      case 'tools.reset_active_tools':
      case 'tools.settled':
        appendContextRecord(tail, record, priorPrompts);
    }
  }

  function append(line: WireLine): void {
    if (requiresReplay(line)) throw new Error(`${line.record.type} changes earlier history; replay the complete loop chain`);
    const { record } = line;
    const previousAppend = previousVisible;
    observe(record);
    if (record.type !== 'turn.steer') return apply(record);
    const ids = record['promptIds'];
    const prompt: WireRecord = {
      type: 'turn.prompt', trigger: 'notify', origin: record['origin'], input: record['input'],
      promptId: typeof record['messageId'] === 'string' ? record['messageId'] : Array.isArray(ids) ? ids[0] : undefined,
    };
    const move = previousAppend && matchWireTurnInputRecords(inputs, true).at(-1)?.inputIndex === inputs.length - 1;
    tail.splice(tail.length - (move ? 1 : 0), 0, prompt);
  }

  for (const { record } of lines) observe(record);
  const effective: WireRecord[] = [];
  for (const record of normalizeLegacyTurnSteerRecords(lines.map((line) => line.record))) {
    appendContextRecord(effective, record);
  }
  for (const record of effective) apply(record);
  return { append, requiresReplay, snapshot: () => snapshotOf(foldContext(tail, base), clock.nextTurnId) };
}

function stepKey(turnId: number, step: number): string {
  return `${turnId}:${step}`;
}

function origin(entry: UserMessage): PromptOrigin {
  return (entry.attributes?.origin as PromptOrigin | undefined) ?? { kind: 'user' };
}

function normalizeFinishReason(reason: string): string {
  if (reason === 'tool_calls') return 'tool_use';
  if (reason === 'completed') return 'end_turn';
  if (reason === 'truncated') return 'max_tokens';
  return reason;
}

function stepFinishReason(outcome: StepOutcome, assistant: AssistantMessage | undefined): string {
  if (outcome.type === 'done' && outcome.cause?.reason === 'steered') return 'interrupted';
  switch (outcome.type) {
    case 'failed':
    case 'blocked':
      return 'error';
    case 'aborted':
      return 'interrupted';
    default: {
      const finish = assistant?.attributes?.finish?.finishReason;
      if (finish === 'tool_calls' && assistant?.toolCalls.length === 0) return 'other';
      if (finish !== undefined && finish !== null) return normalizeFinishReason(finish);
      return outcome.type === 'continue' ? 'tool_use' : 'end_turn';
    }
  }
}

function standaloneTurnError(outcome: TurnOutcome): KimiErrorPayload | undefined {
  if (outcome.type === 'failed') return outcome.error === undefined ? undefined : toKimiErrorPayload(outcome.error);
  if (!isTurnStartingBlocked(outcome)) return undefined;
  return toKimiErrorPayload(turnStartingBlockedError(outcome.cause));
}

function toolArguments(
  entry: AssistantMessage,
  toolCallId: string,
): { args: unknown; argsRaw?: string; argumentsError?: string } {
  const call = entry.toolCalls.find((candidate) => candidate.id === toolCallId);
  const args = call?.arguments;
  const errorPart = call?.argumentsError === undefined ? {} : { argumentsError: call.argumentsError };
  if (args === undefined || args === null) return { args: undefined, ...errorPart };
  try {
    return { args: JSON.parse(args) as unknown, argsRaw: args, ...errorPart };
  } catch {
    return { args, argsRaw: args, ...errorPart };
  }
}

function callIndexOf(entry: AssistantMessage, toolCallId: string): { callIndex?: number } {
  const callIndex = entry.toolCalls.findIndex((call) => call.id === toolCallId);
  return callIndex < 0 ? {} : { callIndex };
}

export class LoopJournal implements IDisposable {
  private readonly normal: UserMessage[] = [];
  private readonly notify: UserMessage[] = [];
  private readonly steps = new Map<string, StepJournal>();
  private readonly toolCallUuids = new Map<string, string>();
  private readonly turnEndedEvents = new Map<number, Extract<LoopEmitted, { type: 'turn.ended' }>>();
  private readonly commitSubscription: IDisposable | undefined;
  private turn: PendingTurn | undefined;
  private requestingStep: { readonly turnId: number; readonly step: number } | undefined;
  private settledToolsJson: string | undefined;

  constructor(
    private readonly wire: IWireService,
    private readonly agentId: string,
    private readonly dispatcher?: IEventDispatcher,
    private readonly commit?: LoopJournalCommitOptions,
  ) {
    if (dispatcher === undefined || commit === undefined) return;
    this.commitSubscription = dispatcher.onDidCommit(TurnEnded, (committed) => {
      const event = this.turnEndedEvents.get(committed.turnId);
      if (event === undefined) return;
      this.turnEndedEvents.delete(committed.turnId);
      commit.events.publish(new CoreLoopEvent({ agentId: this.agentId, event, committed }));
    });
  }

  dispose(): void {
    this.commitSubscription?.dispose();
    this.turnEndedEvents.clear();
  }

  commitTurnEnded({ event, result, durationMs, requestId, replyModel }: TurnEndedCommit): Promise<void> {
    if (!isTurnStartingBlocked(event.outcome)) this.writeTurnPrompt();
    const promptIds = this.unrecordedPromptIds(event);
    this.turn = undefined;
    const dispatcher = this.dispatcher;
    if (dispatcher === undefined) {
      this.writeStandaloneTurnEnded(event, promptIds);
      return Promise.resolve();
    }
    const modelSteps = this.commit?.attribution.finishModelSteps(this.agentId, event.turnId);
    this.turnEndedEvents.set(event.turnId, event);
    let dispatched: Promise<void>;
    try {
      dispatched = dispatcher.dispatch(new TurnEnded({
        agentId: this.agentId,
        turnId: event.turnId,
        reason: result.type,
        error: result.type === 'failed' || result.type === 'blocked' ? toKimiErrorPayload(result.error) : undefined,
        durationMs,
        interruptReason: result.type === 'completed' ? undefined : turnInterruptReason(result),
        stopReason: result.type === 'completed' ? result.stopReason : undefined,
        requestId,
        replyModel: modelSteps !== undefined && replyModel?.requestId === requestId ? replyModel?.model : undefined,
        modelSteps,
        continuation: event.continuation,
        ...(promptIds === undefined ? {} : { promptIds }),
      }));
    } catch (error) {
      this.turnEndedEvents.delete(event.turnId);
      throw error;
    }
    void dispatched.catch(() => {
      this.turnEndedEvents.delete(event.turnId);
    });
    return dispatched;
  }

  settleTools(tools: readonly ToolDescription[]): void {
    const normalized = tools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
      ...(tool.deferred === true ? { deferred: true as const } : {}),
    }));
    const serialized = JSON.stringify(normalized);
    if (this.settledToolsJson === serialized) return;
    this.settledToolsJson = serialized;
    const payload = { agentId: this.agentId, tools: normalized };
    if (this.dispatcher === undefined) {
      this.write({ type: 'tools.settled', ...payload });
      return;
    }
    void this.dispatcher.dispatch(new ToolsSettled(payload));
  }

  recordStreamPart(turnId: number, step: number, block: number): void {
    const journal = this.steps.get(stepKey(turnId, step));
    if (journal === undefined) return;
    const now = Date.now();
    const streamed = journal.streamedBlocks.get(block);
    if (streamed === undefined) {
      journal.streamedBlocks.set(block, { startedAt: now, endedAt: now });
    } else {
      streamed.endedAt = now;
    }
  }

  append(event: LoopEmitted): void {
    switch (event.type) {
      case 'prompt.submitted':
        this.normal.push(event.message);
        return;
      case 'prompt.notified':
        this.notify.push(event.message);
        return;
      case 'prompt.canceled':
        if (event.canceled) {
          const index = this.normal.findIndex((entry) => entry.attributes?.promptId === event.promptId);
          if (index >= 0) this.normal.splice(index, 1);
          if (event.startingTurnId !== undefined) {
            const cancellation = { agentId: this.agentId, turnId: event.startingTurnId, target: 'queued' as const };
            if (this.dispatcher === undefined) this.write({ type: 'turn.cancel', ...cancellation });
            else void this.dispatcher.dispatch(new TurnCancel(cancellation));
          }
        }
        return;
      case 'prompt.steered': {
        const entries = event.messages ?? [];
        if (entries.length === 0) return;
        const ids = new Set(event.promptIds);
        for (let index = this.normal.length - 1; index >= 0; index -= 1) {
          if (ids.has(this.normal[index]!.attributes?.promptId ?? '')) this.normal.splice(index, 1);
        }
        this.notify.push(...entries);
        return;
      }
      case 'turn.started':
        this.turnId = event.turnId;
        if (event.trigger === 'normal') this.normal.shift();
        this.turn = {
          entry: event.trigger === 'continue' ? undefined : event.message,
          trigger: event.trigger,
          consumedPromptIds: [],
          prompted: false,
          recorded: false,
        };
        return;
      case 'step.started': {
        this.writeTurnPrompt();
        this.steps.set(stepKey(event.turnId, event.step), {
          uuid: event.stepId,
          streamedBlocks: new Map(),
          started: false,
        });
        this.requestingStep = { turnId: event.turnId, step: event.step };
        return;
      }
      case 'llm.started': {
        const requesting = this.requestingStep;
        if (requesting === undefined) return;
        const step = this.steps.get(stepKey(requesting.turnId, requesting.step));
        if (step !== undefined) this.ensureStepStarted(requesting.turnId, requesting.step, step);
        return;
      }
      case 'llm.retry': {
        const requesting = this.requestingStep;
        if (requesting === undefined) return;
        this.steps.get(stepKey(requesting.turnId, requesting.step))?.streamedBlocks.clear();
        return;
      }
      case 'llm.requested': {
        const requesting = this.requestingStep;
        if (requesting === undefined) return;
        const key = stepKey(requesting.turnId, requesting.step);
        if (this.steps.has(key)) return;
        const step: StepJournal = { uuid: randomUUID(), streamedBlocks: new Map(), started: false };
        this.steps.set(key, step);
        this.ensureStepStarted(requesting.turnId, requesting.step, step);
        return;
      }
      case 'message.appended':
        this.appendMessage(event);
        return;
      case 'tool.started': {
        const step = this.steps.get(stepKey(event.turnId, event.step));
        const assistant = step?.assistant;
        if (step === undefined || assistant === undefined) return;
        this.ensureStepStarted(event.turnId, event.step, step);
        const uuid = randomUUID();
        this.toolCallUuids.set(event.toolCall.id, uuid);
        this.writeLoopEvent({
          type: 'tool.call',
          uuid,
          turnId: String(event.turnId),
          step: event.step,
          stepUuid: step.uuid,
          toolCallId: event.toolCall.id,
          ...callIndexOf(assistant, event.toolCall.id),
          rawId: event.toolCall.rawId,
          name: event.toolCall.name,
          ...toolArguments(assistant, event.toolCall.id),
          extras: event.toolCall.extras,
          ...(event.toolCall.passthrough === undefined ? {} : { passthrough: event.toolCall.passthrough }),
          display: event.display as ToolInputDisplay | undefined,
        });
        return;
      }
      case 'tool.ended': {
        if (!this.toolCallUuids.has(event.toolCallId)) return;
        const entry = event.outcome.message;
        this.writeLoopEvent({
          type: 'tool.result',
          parentUuid: this.toolCallUuids.get(event.toolCallId) ?? randomUUID(),
          toolCallId: event.toolCallId,
          result: Object.fromEntries(Object.entries(event.result ?? {
            output: entry.content,
            isError: entry.attributes?.isError,
            note: entry.attributes?.note,
            durationMs: entry.attributes?.durationMs,
          }).filter(([, value]) => value !== undefined)) as Extract<LoopRecordedEvent, { type: 'tool.result' }>['result'],
        });
        return;
      }
      case 'step.ended': {
        this.writeTurnPrompt();
        const key = stepKey(event.turnId, event.step);
        const step = this.steps.get(key);
        this.requestingStep = undefined;
        if (step === undefined) return;
        const assistant = step.assistant;
        const modelStep = this.commit?.attribution.modelStep(this.agentId, event.turnId, event.step);
        this.ensureStepStarted(event.turnId, event.step, step);
        this.steps.delete(key);
        this.writeLoopEvent({
          type: 'step.end',
          uuid: step.uuid,
          turnId: String(event.turnId),
          step: event.step,
          finishReason: stepFinishReason(event.outcome, assistant),
          usage: assistant?.attributes?.usage === undefined ? undefined : toPublicUsage(assistant.attributes.usage),
          llmFirstTokenLatencyMs: event.timing?.firstTokenLatencyMs ?? event.llmTiming?.llmFirstTokenLatencyMs,
          llmStreamDurationMs: event.timing?.streamDurationMs ?? event.llmTiming?.llmStreamDurationMs,
          llmRequestBuildMs: event.timing?.requestBuildMs,
          llmServerFirstTokenMs: event.timing?.serverFirstTokenMs,
          llmServerDecodeMs: event.timing?.serverDecodeMs,
          llmClientConsumeMs: event.timing?.clientConsumeMs,
          llmClientBlockedMs: event.timing?.clientBlockedMs,
          messageId: assistant?.attributes?.messageId,
          providerFinishReason: assistant?.attributes?.finish?.finishReason ?? undefined,
          rawFinishReason: assistant?.attributes?.finish?.rawFinishReason ?? undefined,
          provider: modelStep?.providerName ?? modelStep?.provider,
          protocol: modelStep?.provider,
          model: modelStep?.model,
          requestId: modelStep?.requestId,
        });
        return;
      }
      case 'turn.ended': {
        if (!isTurnStartingBlocked(event.outcome)) this.writeTurnPrompt();
        const promptIds = this.unrecordedPromptIds(event);
        this.turn = undefined;
        if (this.dispatcher !== undefined) return;
        this.writeStandaloneTurnEnded(event, promptIds);
        return;
      }
      case 'context.settled':
        this.settleContext(event.messages, event.reason);
        return;
      case 'tools.settled':
        this.settleTools(event.tools);
        return;
      default:
        return;
    }
  }

  runtimeSnapshot(): LoopJournalSnapshot {
    return this.wire.project('loop', loopSnapshot);
  }

  snapshot(): LoopJournalSnapshot {
    const snapshot = this.runtimeSnapshot();
    const tools = snapshot.input.profile?.tools;
    this.settledToolsJson = tools === undefined ? undefined : JSON.stringify(tools);
    return snapshot;
  }

  settled(): Promise<void> {
    return this.wire.settled();
  }

  private appendMessage(event: Extract<LoopEmitted, { type: 'message.appended' }>): void {
    const input = event.source === 'normal' || event.source === 'notify';
    if (input && this.turn !== undefined && event.promptId !== undefined) {
      this.turn.consumedPromptIds.push(event.promptId);
    }
    if (event.message === undefined) {
      if (input && this.turn !== undefined) this.turn.prompted = true;
      return;
    }
    this.writeTurnPrompt(input ? event.message as UserMessage : undefined);
    if (event.source === 'llm' || event.source === 'partial') {
      const assistant = event.message as AssistantMessage;
      const step = event.step === undefined ? undefined : this.steps.get(stepKey(event.turnId, event.step));
      if (step === undefined) return;
      this.ensureStepStarted(event.turnId, event.step!, step);
      step.assistant = assistant;
      for (const [block, part] of assistant.content.entries()) {
        const streamed = step.streamedBlocks.get(block);
        this.writeLoopEvent({
          type: 'content.part',
          uuid: randomUUID(),
          turnId: String(event.turnId),
          step: event.step!,
          stepUuid: step.uuid,
          block,
          part,
          startedAt: streamed?.startedAt,
          durationMs: streamed === undefined ? undefined : streamed.endedAt - streamed.startedAt,
        });
      }
      return;
    }
    if (event.source === 'tool') {
      const entry = event.message;
      if (entry.role !== 'tool') return;
      const toolCallId = entry.toolCallId;
      if (this.toolCallUuids.has(toolCallId)) return;
      const step = event.step === undefined ? undefined : this.steps.get(stepKey(event.turnId, event.step));
      const assistant = step?.assistant;
      if (step !== undefined && assistant !== undefined) {
        this.ensureStepStarted(event.turnId, event.step!, step);
        const uuid = randomUUID();
        this.toolCallUuids.set(toolCallId, uuid);
        const toolCall = assistant.toolCalls.find((call) => call.id === toolCallId);
        this.writeLoopEvent({
          type: 'tool.call',
          uuid,
          turnId: String(event.turnId),
          step: event.step!,
          stepUuid: step.uuid,
          toolCallId,
          ...callIndexOf(assistant, toolCallId),
          rawId: toolCall?.rawId,
          name: toolCall?.name ?? toolCallId,
          ...toolArguments(assistant, toolCallId),
          extras: toolCall?.extras,
          ...(toolCall?.passthrough === undefined ? {} : { passthrough: toolCall.passthrough }),
        });
      }
      this.appendContextMessage(entry);
      return;
    }
    this.appendContextMessage(event.message);
    if (event.source !== 'notify') return;
    const notifyIndex = this.notify.findIndex((entry) => entryKey(entry) === entryKey(event.message));
    if (notifyIndex >= 0) this.notify.splice(notifyIndex, 1);
  }

  private ensureStepStarted(turnId: number, stepNumber: number, step: StepJournal): void {
    if (step.started) return;
    step.started = true;
    this.writeLoopEvent({
      type: 'step.begin',
      uuid: step.uuid,
      turnId: String(turnId),
      step: stepNumber,
    });
  }

  private appendContextMessage(entry: Message): void {
    this.writeContextMessage(contextFromHistoryEntry(entry));
  }

  private writeContextMessage(message: ContextMessage): void {
    this.write({
      type: 'context.append_message',
      agentId: this.agentId,
      message,
    });
  }

  private writeTurnPrompt(entry?: UserMessage): void {
    const turn = this.turn;
    if (turn === undefined || turn.prompted) return;
    const prompt = entry ?? turn.entry;
    const input = prompt?.content ?? [];
    const promptOrigin: PromptOrigin = prompt === undefined ? { kind: 'user' } : origin(prompt);
    if (this.dispatcher === undefined) {
      this.write({
        type: 'turn.prompt',
        agentId: this.agentId,
        input,
        origin: promptOrigin,
        promptId: prompt?.attributes?.promptId,
        turnId: this.turnId,
        trigger: turn.trigger,
      });
    } else {
      void this.dispatcher.dispatch(new TurnPrompt({
        agentId: this.agentId,
        input,
        origin: promptOrigin,
        promptId: prompt?.attributes?.promptId,
        turnId: this.turnId,
        trigger: turn.trigger,
      }));
    }
    turn.prompted = true;
    turn.recorded = true;
  }

  private unrecordedPromptIds(event: Extract<LoopEmitted, { type: 'turn.ended' }>): readonly string[] | undefined {
    const turn = this.turn;
    if (turn === undefined || turn.recorded || !isTurnStartingBlocked(event.outcome)) return undefined;
    return [...turn.consumedPromptIds];
  }

  private turnId = 0;

  private writeStandaloneTurnEnded(
    event: Extract<LoopEmitted, { type: 'turn.ended' }>,
    promptIds: readonly string[] | undefined,
  ): void {
    const record: WireRecord = {
      type: 'turn.ended',
      agentId: this.agentId,
      turnId: event.turnId,
      reason: isTurnStartingBlocked(event.outcome) && event.outcome.cause.reason !== 'blocked'
        ? 'failed'
        : turnOutcomeReason(event.outcome),
      error: standaloneTurnError(event.outcome),
      durationMs: event.durationMs,
      stopReason: event.stopReason,
      requestId: event.requestId,
      continuation: event.continuation,
      ...(promptIds === undefined ? {} : { promptIds }),
    };
    this.write(record['requestId'] === undefined
      ? Object.fromEntries(Object.entries(record).filter(([key]) => key !== 'requestId')) as WireRecord
      : record);
  }

  private settleContext(messages: readonly Message[], reason: string | undefined): void {
    if (reason === 'compaction') return;
    if (reason === 'clear' || reason === 'context.clear') {
      this.write({ type: 'context.clear', agentId: this.agentId });
      return;
    }
    if (reason !== 'fork') throw new Error(`Unsupported Loop context replacement reason: ${reason ?? 'unknown'}`);
    for (const entry of messages) {
      this.write({
        type: 'context.append_message',
        agentId: this.agentId,
        message: contextFromHistoryEntry(entry),
      });
    }
  }

  private writeLoopEvent(event: LoopRecordedEvent): void {
    this.write({ type: 'context.append_loop_event', agentId: this.agentId, event });
  }

  private write(record: WireRecord): void {
    const timed = { ...record, time: record['time'] ?? Date.now() };
    if (timed.type === 'context.append_message' && this.dispatcher !== undefined) {
      void this.dispatcher.dispatch(new ContextAppendMessage({
        agentId: this.agentId,
        message: record['message'] as ContextMessage,
      }, timed.time));
      return;
    }
    if (timed.type === 'context.clear' && this.dispatcher !== undefined) {
      void this.dispatcher.dispatch(new ContextClear({ agentId: this.agentId }, timed.time));
      return;
    }
    if (timed.type === 'context.append_loop_event' && this.dispatcher !== undefined) {
      void this.dispatcher.dispatch(new ContextAppendLoopEvent({
        agentId: this.agentId,
        event: record['event'] as LoopRecordedEvent,
      }, timed.time));
      return;
    }
    this.wire.append(timed, dehydrateLoopJournalRecord);
  }
}

import { open } from 'node:fs/promises';

import { freeze } from 'immer';

import type {
  AssistantMessage,
  ContentPart,
  Message,
  ToolCall,
  ToolDescription,
} from '@moonshot-ai/core/llm/message';
import type { FinishInfo, LlmTiming } from '@moonshot-ai/core/llm/response';
import { emptyUsage, toPublicUsage } from '@moonshot-ai/core/llm/usage';
import { isLoopRecord, loopProjection, type LoopRecord } from '@moonshot-ai/core/loop/record';
import type { LoopInput } from '@moonshot-ai/core/loop/contract/command';
import { replay } from '@moonshot-ai/core/store/projection';

import {
  CRASHED,
  type LoopEmitted,
  type LoopLlmSettlement,
  type RawToolOutcome,
  type StepOutcome,
  type TurnOutcome,
} from '@moonshot-ai/core/loop/index';

import { buildContextCompactionShape, type ContextCompactionShape } from '#/agent/contextMemory/compactionHandoff';
import {
  createLoopEventFold,
  resetFold,
  type AssistantSealMeta,
  type LoopRecordedEvent,
} from '#/agent/contextMemory/loopEventFold';
import type { ContextMessage } from '#/agent/contextMemory/types';
import { readContextCompactionShapeInput } from './compactionRecord1x';
import type { ToolsSettledRecord, TurnCancelRecord, TurnEndedRecord, TurnPromptRecord } from './loopRecords';

import {
  EMPTY_LOOP_PROFILE,
  reduceLoopActiveTools,
  reduceLoopConfigUpdate,
  reduceLoopProfileBind,
  reduceProfileBindingFrames,
  type ProfileBindPayload,
  type ProfileBindingSnapshot,
} from '#/features/agentProfile/agent/profileReducer';
import type { FullCompactionBegin } from '#/features/compaction/compactionOps';
import type { ConfigUpdatePayload } from '#/features/agentProfile/agent/profileOps';

import { normalizeLegacyTurnSteerRecords } from '../human';
import { WireError, WireErrors } from '../errors';
import {
  isNewerWireVersion,
  migrateV1_4ToV1_5,
  migrateWireRecord,
  resolveWireMigrations,
  type WireMigration,
} from '../migration/migration';
import {
  assertWireRecordsReaderVersion,
  isWireMetadataRecord,
  isWireRecord,
  type WireRecord,
} from '../record';
import { restorableChain } from '../tree/fork';
import { parseTree, type WireLine } from '../tree/tree';
import { WireTurnClock } from '../turnClock';
import { isWireTurnClockOnly } from '../turnInput';
import { contextFromHistoryEntry, fromPersistentWireRecord, historyFromContextPreservingToolNotes } from './messageCodec';

import { TURN_ATTRIBUTION_SETTLED_TYPE, type TurnAttributionSettledFrame } from './attributionFrames';

export { TURN_ATTRIBUTION_SETTLED_TYPE, type TurnAttributionSettledFrame } from './attributionFrames';

export interface CompactionLifecycleFrame {
  readonly type: 'compaction.started' | 'compaction.completed' | 'compaction.cancelled';
  readonly agentId: string;
  readonly trigger?: 'manual' | 'auto';
  readonly instruction?: string;
  readonly result?: Omit<ContextCompactionShape, 'messages'>;
  readonly wireLines?: { readonly start: number; readonly end: number };
  readonly error?: unknown;
}

export interface LlmPartSealedFrame {
  readonly type: 'llm.part_sealed';
  readonly turnId: number;
  readonly step: number;
  readonly stepId: string;
  readonly block: number;
  readonly part: ContentPart;
  readonly startedAt?: number;
  readonly durationMs?: number;
}

export interface StepObservedFrame {
  readonly type: 'step.observed';
  readonly turnId: number;
  readonly step: number;
  readonly stepId: string;
  readonly provider?: string;
  readonly protocol?: string;
  readonly model?: string;
  readonly thinkingEffort?: string;
  readonly timing?: LlmTiming;
}

export interface DomainRecordFrame {
  readonly type: string;
  readonly [key: string]: unknown;
}

export type CanonicalEvent =
  | LoopEmitted
  | TurnAttributionSettledFrame
  | CompactionLifecycleFrame
  | LlmPartSealedFrame
  | StepObservedFrame
  | DomainRecordFrame;

export interface CanonicalReplayFrame {
  readonly seq: number;
  readonly time: number;
  readonly event: CanonicalEvent;
}

export interface Decoded1x {
  readonly frames: readonly CanonicalReplayFrame[];
  readonly nextTurnId: number;
  readonly toolStore: Readonly<Record<string, unknown>>;
  readonly turnErrors: Readonly<Record<number, unknown>>;
  readonly skippedLines?: readonly number[];
  readonly warnings?: readonly string[];
  /** Set when an unknown protocol version used a best-effort migration fallback; frames are empty and onRecord output is for diagnostic display only, never for model context restore. */
  readonly degraded?: true;
}

export interface Decode1xOptions {
  readonly pruneHistory?: boolean;
}

export interface Decode1xFileOptions extends Decode1xOptions {
  readonly turnLimit?: number;
  readonly onRecord?: (record: WireRecord, line: number, byteOffset: number, preparedRecord: WireRecord) => void;
  readonly onCorruptLine?: (line: number, truncatedTail: boolean) => void;
  /**
   * Diagnostic fallback when metadata declares an unknown older protocol_version without a migration chain.
   * Only onRecord diagnostic records are emitted; canonical frames stay empty (degraded: true).
   */
  readonly bestEffortUnknownVersion?: (version: string, error: Error) => void;
}

interface OpenTurnState {
  readonly turnId: number;
  readonly trigger: 'normal' | 'notify' | 'continue';
  promptIds: readonly string[];
  step: number;
  stepOpen: boolean;
  hasUserAppend: boolean;
}

interface PendingPromptState {
  readonly turnId: number;
  readonly promptId?: string;
  readonly trigger: 'normal' | 'notify' | 'continue';
}

interface OpenStepState {
  readonly turnId: number;
  readonly step: number;
  readonly uuid: string;
  hadContent: boolean;
  nextBlock: number;
}

interface EffectiveChain {
  readonly records: WireRecord[];
  readonly clockNextTurnId: number;
}

type StepEndRecord = Extract<LoopRecordedEvent, { type: 'step.end' }>;
type StepBeginRecord = Extract<LoopRecordedEvent, { type: 'step.begin' }>;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function timeOf(record: WireRecord): number {
  return typeof record.time === 'number' && Number.isFinite(record.time) ? record.time : 0;
}

function integerField(record: WireRecord, key: string): number | undefined {
  const value = record[key];
  return typeof value === 'number' && Number.isInteger(value) ? value : undefined;
}

function observeTurnRecord(clock: WireTurnClock, record: WireRecord): number | undefined {
  switch (record.type) {
    case 'turn.prompt':
      return clock.assignPrompt(integerField(record, 'turnId'));
    case 'turn.ended': {
      const turnId = integerField(record, 'turnId');
      if (turnId !== undefined) clock.observe(turnId);
      return undefined;
    }
    case 'turn.cancel': {
      const cancel = record as WireRecord & Partial<TurnCancelRecord>;
      if (cancel.target === undefined || cancel.turnId === undefined) return undefined;
      clock.cancelQueued(cancel.turnId);
      return undefined;
    }
    case 'context.append_loop_event': {
      const event = record['event'];
      if (!isObject(event) || event['type'] === 'tool.result' || typeof event['turnId'] !== 'string') return undefined;
      const turnId = Number.parseInt(event['turnId'], 10);
      if (Number.isInteger(turnId)) clock.observe(turnId);
      return undefined;
    }
  }
  return undefined;
}

function resolveEffectiveChain(
  entries: readonly WireLine[],
  lastLine: number,
  pruneHistory: boolean,
): EffectiveChain {
  const source = pruneHistory
    ? restorableChain(entries, parseTree(entries, lastLine)).map(({ record }) => record)
    : entries.map(({ record }) => record);
  const records = normalizeLegacyTurnSteerRecords(source);
  const rawClock = new WireTurnClock();
  for (const record of records) observeTurnRecord(rawClock, record);
  return { records, clockNextTurnId: rawClock.nextTurnId };
}

function safeToolArgs(call: ToolCall): unknown {
  if (call.arguments === null || call.arguments === undefined) return undefined;
  try {
    return JSON.parse(call.arguments) as unknown;
  } catch {
    return call.arguments;
  }
}

function stepTimingOf(event: StepEndRecord): LlmTiming | undefined {
  const timing: Record<string, number | undefined> = {
    firstTokenLatencyMs: event.llmFirstTokenLatencyMs,
    streamDurationMs: event.llmStreamDurationMs,
    requestBuildMs: event.llmRequestBuildMs,
    serverFirstTokenMs: event.llmServerFirstTokenMs,
    serverDecodeMs: event.llmServerDecodeMs,
    clientConsumeMs: event.llmClientConsumeMs,
    clientBlockedMs: event.llmClientBlockedMs,
  };
  if (!Object.values(timing).some((value) => value !== undefined)) return undefined;
  return Object.fromEntries(Object.entries(timing).filter(([, value]) => value !== undefined)) as unknown as LlmTiming;
}

function isDiscardedOpenStepFrame(event: CanonicalEvent): boolean {
  if (event.type === 'tool.started' || event.type === 'tool.ended' || event.type === 'llm.part_sealed') return true;
  if (event.type !== 'message.appended' || !('source' in event)) return false;
  return event.source === 'llm' || event.source === 'tool';
}

function stringifyErrorValue(value: unknown): string {
  if (typeof value === 'symbol' || typeof value === 'function' || typeof value === 'bigint') return value.toString();
  try {
    const serialized: unknown = JSON.stringify(value);
    return typeof serialized === 'string' ? serialized : 'undefined';
  } catch {
    return '[unserializable]';
  }
}

function plainErrorData(value: unknown, depth = 0): unknown {
  if (value === undefined || value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  if (depth >= 6) return stringifyErrorValue(value);
  if (Array.isArray(value)) return value.map((item) => plainErrorData(item, depth + 1));
  if (value instanceof Error) {
    const source = value as Error & Record<string, unknown>;
    const output: Record<string, unknown> = { name: value.name, message: value.message };
    for (const key of ['code', 'kind', 'statusCode', 'retryable']) {
      const field = source[key];
      if (typeof field === 'string' || typeof field === 'number' || typeof field === 'boolean') output[key] = field;
    }
    if (isObject(source['details'])) output['details'] = plainErrorData(source['details'], depth + 1);
    if (source['cause'] !== undefined && source['cause'] !== null) output['cause'] = plainErrorData(source['cause'], depth + 1);
    return output;
  }
  if (!isObject(value)) return stringifyErrorValue(value);
  const proto: unknown = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return stringifyErrorValue(value);
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, field]) => field !== undefined && typeof field !== 'function' && typeof field !== 'symbol')
      .map(([key, field]) => [key, plainErrorData(field, depth + 1)]),
  );
}

function turnOutcomeOf(record: TurnEndedRecord): TurnOutcome {
  switch (record.reason ?? 'completed') {
    case 'completed':
      return { type: 'done', cause: { by: 'loop', reason: record.stopReason ?? 'completed' } };
    case 'cancelled':
      return { type: 'aborted', reason: 'user_cancelled' };
    case 'failed':
      return { type: 'failed', error: record.error === undefined ? { name: 'Error', message: 'Turn failed' } : plainErrorData(record.error) };
    case 'blocked':
      return {
        type: 'blocked',
        at: 'turn.starting',
        cause: {
          by: 'hook',
          reason: 'blocked',
          ...(record.error?.message === undefined ? {} : { message: record.error.message }),
        },
      };
    default:
      return { type: 'failed', error: record.error === undefined ? { name: 'Error', message: 'Turn failed' } : plainErrorData(record.error) };
  }
}

function stepOutcomeOf(event: StepEndRecord | undefined, hasToolCalls: boolean, crashed: boolean): StepOutcome {
  if (crashed) return { type: 'aborted', reason: CRASHED };
  if (event === undefined) {
    return hasToolCalls ? { type: 'continue', cause: CRASHED } : { type: 'done', cause: CRASHED };
  }
  if (event.finishReason === 'error') return { type: 'failed', error: { name: 'Error', message: 'Step failed' } };
  if (event.finishReason === 'interrupted') return { type: 'aborted', reason: 'interrupted' };
  if (hasToolCalls || event.finishReason === 'tool_use' || event.finishReason === 'tool_calls') {
    return { type: 'continue', cause: { by: 'loop', reason: 'tool_calls' } };
  }
  return { type: 'done', cause: { by: 'loop', reason: event.finishReason ?? 'completed' } };
}

function withoutLlmTiming(messages: readonly ContextMessage[]): Message[] {
  return historyFromContextPreservingToolNotes(
    messages.map((message) => message.llmTiming === undefined ? message : { ...message, llmTiming: undefined }),
  );
}

function llmSettlementOf(stepEnd: StepEndRecord): LoopLlmSettlement {
  const usage = stepEnd.usage === undefined ? emptyUsage() : toPublicUsage(stepEnd.usage);
  const timing = stepTimingOf(stepEnd);
  const finish: FinishInfo | undefined =
    stepEnd.providerFinishReason !== undefined || stepEnd.rawFinishReason !== undefined
      ? { finishReason: stepEnd.providerFinishReason ?? null, rawFinishReason: stepEnd.rawFinishReason ?? null }
      : undefined;
  const base = {
    ...(stepEnd.requestId === undefined ? {} : { requestId: stepEnd.requestId }),
    ...(timing === undefined ? {} : { timing }),
  };
  if (stepEnd.finishReason === 'error') {
    return {
      type: 'failed',
      error: { kind: 'unknown', message: 'Step failed', retryable: false },
      ...base,
      usage,
      ...(finish === undefined ? {} : { finish }),
    };
  }
  if (stepEnd.finishReason === 'interrupted') return { type: 'aborted', ...base, usage };
  return {
    type: 'done',
    ...base,
    usage,
    ...(finish === undefined ? {} : { finish }),
    ...(stepEnd.messageId === undefined ? {} : { messageId: stepEnd.messageId }),
  };
}

function rawToolOutcomeOf(message: ContextMessage, cancelReason?: 'user_cancelled' | 'aborted'): RawToolOutcome {
  const output: string | readonly ContentPart[] = message.content.every((part) => part.type === 'text')
    ? message.content.map((part) => part.type === 'text' ? part.text : '').join('')
    : message.content;
  const fields = {
    output,
    ...(message.isError === undefined ? {} : { isError: message.isError }),
    ...(message.note === undefined ? {} : { note: message.note }),
    ...(message.durationMs === undefined ? {} : { durationMs: message.durationMs }),
  };
  if (cancelReason !== undefined) return { type: 'aborted', reason: cancelReason, ...fields, isError: true };
  if (message.isError === true) return { type: 'failed', error: { name: 'Error', message: 'Tool failed' }, ...fields, isError: true };
  return { type: 'succeeded', ...fields };
}

function plainDomainFrame(record: WireRecord): DomainRecordFrame {
  const { time: _time, ...payload } = record;
  return { ...payload };
}

function isToolsSettledRecord(record: WireRecord): record is WireRecord & ToolsSettledRecord {
  if (record.type !== 'tools.settled' || typeof record['agentId'] !== 'string' || !Array.isArray(record['tools'])) return false;
  return (record['tools'] as unknown[]).every((tool) =>
    isObject(tool) && typeof tool['name'] === 'string' && typeof tool['description'] === 'string' && isObject(tool['parameters']),
  );
}

function stepTurnId(raw: string | undefined, fallback: number): number {
  if (raw === undefined) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isInteger(parsed) ? parsed : fallback;
}

export function decode1xRecords(input: readonly WireRecord[], options: Decode1xOptions = {}): Decoded1x {
  return decode1xEntries(input.map((record, index) => ({ record, line: index + 1 })), input.length, options);
}

function decode1xEntries(
  entries: readonly WireLine[],
  lastLine: number,
  options: Decode1xOptions = {},
): Decoded1x {
  const { records, clockNextTurnId } = resolveEffectiveChain(entries, lastLine, options.pruneHistory ?? true);
  const frames: CanonicalReplayFrame[] = [];
  const toolStore: Record<string, unknown> = {};
  const turnErrors: Record<number, unknown> = {};
  let seq = 0;
  let stepFrameBuffer: CanonicalReplayFrame[] = [];
  let currentEventTime = 0;
  let maxEmittedNextTurnId = 0;
  let currentAgentId = 'main';
  let openTurn: OpenTurnState | undefined;
  let pendingPrompt: PendingPromptState | undefined;
  let profile: ProfileBindingSnapshot | undefined;
  let lastSystemPrompt: string | undefined;
  let lastToolsJson: string | undefined;
  let requestingStep: StepBeginRecord | undefined;
  let currentStepEnd: StepEndRecord | undefined;
  let context: ContextMessage[] = [];
  let openDraft: (ContextMessage & { role: 'assistant' }) | undefined;
  let openDraftIndex = -1;
  let openStep: OpenStepState | undefined;
  const clock = new WireTurnClock();
  const pendingToolNames = new Map<string, string>();
  const toolCallTurnIds = new Map<string, number>();
  const cancelledTurnReasons = new Map<number, 'user_cancelled' | 'aborted'>();
  const cancelledToolResults = new Map<string, 'user_cancelled' | 'aborted'>();

  const emit = (event: CanonicalEvent, time: number): void => {
    frames.push({ seq: ++seq, time, event });
  };
  const bufferOrEmit = (event: CanonicalEvent, time: number): void => {
    if (openDraft !== undefined) {
      stepFrameBuffer.push({ seq: 0, time, event });
      return;
    }
    emit(event, time);
  };
  const flushStepBuffer = (): void => {
    if (stepFrameBuffer.length === 0) return;
    for (const frame of stepFrameBuffer) emit(frame.event, frame.time);
    stepFrameBuffer = [];
  };

  function closeStep(time: number, crashed: boolean): void {
    const info = openStep;
    const hadToolCalls = (openDraft?.toolCalls.length ?? 0) > 0 || pendingToolNames.size > 0;
    if (info !== undefined || openDraft !== undefined) fold.settle(time);
    flushStepBuffer();
    if (info === undefined) return;
    if (openTurn !== undefined && openTurn.stepOpen) {
      const outcome = stepOutcomeOf(currentStepEnd, hadToolCalls, crashed);
      emit({ type: 'step.ended', turnId: openTurn.turnId, step: info.step, outcome }, time);
      openTurn.stepOpen = false;
    }
    openStep = undefined;
    currentStepEnd = undefined;
  }

  const settledPromptIds = new Set<string>();
  const emitPromptTerminals = (
    promptIds: readonly string[],
    reason: 'completed' | 'cancelled' | 'failed' | 'blocked',
    agentId: string,
    time: number,
  ): void => {
    const stamp = new Date(time).toISOString();
    for (const promptId of promptIds) {
      if (settledPromptIds.has(promptId)) continue;
      settledPromptIds.add(promptId);
      if (reason === 'cancelled') {
        emit({ type: 'prompt.aborted', agentId, promptId, abortedAt: stamp }, time);
      } else {
        emit({ type: 'prompt.completed', agentId, promptId, finishedAt: stamp, reason }, time);
      }
    }
  };

  const ensureTurn = (
    turnId: number,
    trigger: 'normal' | 'notify' | 'continue',
    promptIds: readonly string[],
    time: number,
  ): OpenTurnState => {
    if (openTurn !== undefined && openTurn.turnId !== turnId) {
      closeStep(time, true);
      emit({
        type: 'turn.ended',
        turnId: openTurn.turnId,
        outcome: { type: 'aborted', reason: CRASHED },
        promptIds: openTurn.promptIds,
      }, time);
      maxEmittedNextTurnId = Math.max(maxEmittedNextTurnId, openTurn.turnId + 1);
      openTurn = undefined;
    }
    if (openTurn === undefined) {
      openTurn = { turnId, trigger, promptIds, step: 0, stepOpen: false, hasUserAppend: false };
      emit({ type: 'turn.started', turnId, trigger, promptIds }, time);
      maxEmittedNextTurnId = Math.max(maxEmittedNextTurnId, turnId + 1);
    }
    return openTurn;
  };

  const emitLlmSettlement = (time: number): void => {
    const info = openStep;
    const stepEnd = currentStepEnd;
    if (info === undefined || stepEnd === undefined) return;
    const hasEvidence =
      stepEnd.usage !== undefined ||
      stepEnd.requestId !== undefined ||
      stepEnd.providerFinishReason !== undefined ||
      stepEnd.messageId !== undefined ||
      stepTimingOf(stepEnd) !== undefined ||
      stepEnd.provider !== undefined ||
      info.hadContent;
    if (!hasEvidence) return;
    emit({ type: 'llm.ended', turnId: info.turnId, step: info.step, outcome: llmSettlementOf(stepEnd) }, time);
  };

  const fold = createLoopEventFold({
    openAssistant: (time) => {
      const info = openStep;
      if (info === undefined) return;
      const stamp = time ?? currentEventTime;
      ensureTurn(info.turnId, openTurn?.trigger ?? 'normal', openTurn?.promptIds ?? [], stamp);
      if (openStep === undefined) return;
      if (openTurn !== undefined) {
        openTurn.step = info.step;
        openTurn.stepOpen = true;
      }
      openDraft = { role: 'assistant', content: [], toolCalls: [], partial: true };
      context.push(openDraft);
      openDraftIndex = context.length - 1;
      emit({ type: 'step.started', turnId: info.turnId, step: info.step, stepId: info.uuid }, stamp);
    },
    appendOpenContent: (part) => {
      if (openDraft === undefined || openDraftIndex < 0) return;
      openDraft = { ...openDraft, content: [...openDraft.content, part] };
      context[openDraftIndex] = openDraft;
      if (openStep !== undefined) openStep.hadContent = true;
    },
    insertOpenToolCall: (call, display, position) => {
      if (openDraft === undefined || openDraftIndex < 0) return;
      const toolCalls = [...openDraft.toolCalls];
      toolCalls.splice(position ?? toolCalls.length, 0, call);
      const displays = display === undefined
        ? openDraft.toolCallDisplays
        : { ...openDraft.toolCallDisplays, [call.id]: display };
      openDraft = { ...openDraft, toolCalls, toolCallDisplays: displays };
      context[openDraftIndex] = openDraft;
      pendingToolNames.set(call.id, call.name);
      if (openStep === undefined) return;
      toolCallTurnIds.set(call.id, openStep.turnId);
      bufferOrEmit({
        type: 'tool.started',
        turnId: openStep.turnId,
        step: openStep.step,
        toolCall: call,
        args: safeToolArgs(call),
        ...(display === undefined ? {} : { display }),
      }, currentEventTime);
    },
    dropOpenAssistant: () => {
      if (openDraftIndex >= 0) context.splice(openDraftIndex, 1);
      openDraft = undefined;
      openDraftIndex = -1;
      emitLlmSettlement(currentEventTime);
    },
    sealOpenAssistant: (meta?: AssistantSealMeta) => {
      if (openDraft === undefined || openStep === undefined) return;
      const sealedCtx: ContextMessage = {
        ...openDraft,
        usage: meta?.usage,
        llmTiming: meta?.llmTiming,
        providerMessageId: meta?.providerMessageId,
        partial: undefined,
      };
      const converted = withoutLlmTiming([sealedCtx])[0] as AssistantMessage;
      const { partial: _partial, llmTiming: _timing, ...restAttrs } = (converted.attributes ?? {}) as Record<string, unknown>;
      const attributes = Object.keys(restAttrs).length > 0 ? restAttrs : undefined;
      const assistant: AssistantMessage = {
        role: 'assistant',
        content: converted.content,
        toolCalls: converted.toolCalls,
        ...(attributes === undefined ? {} : { attributes: attributes as AssistantMessage['attributes'] }),
      };
      if (openDraftIndex >= 0) context[openDraftIndex] = sealedCtx;
      openDraft = undefined;
      openDraftIndex = -1;
      emitLlmSettlement(currentEventTime);
      emit({
        type: 'message.appended',
        turnId: openStep.turnId,
        step: openStep.step,
        source: 'llm',
        message: assistant,
      }, currentEventTime);
    },
    pushToolMessage: (message, time) => {
      const toolMessage = withoutLlmTiming([message])[0]!;
      const toolCallId = toolMessage.role === 'tool' ? toolMessage.toolCallId : undefined;
      const wasPending = toolCallId !== undefined && pendingToolNames.delete(toolCallId);
      if (toolCallId !== undefined) toolCallTurnIds.delete(toolCallId);
      const cancelReason = toolCallId === undefined ? undefined : cancelledToolResults.get(toolCallId);
      if (toolCallId !== undefined) cancelledToolResults.delete(toolCallId);
      const turnId = openStep?.turnId ?? openTurn?.turnId ?? 0;
      const step = openStep?.step ?? openTurn?.step ?? 0;
      const stamp = time ?? currentEventTime;
      context.push({ ...message, content: [] } as typeof message);
      if (toolCallId !== undefined && wasPending && openStep !== undefined) {
        bufferOrEmit({
          type: 'tool.ended',
          turnId,
          step,
          toolCallId,
          detached: false,
          outcome: rawToolOutcomeOf(message, cancelReason),
        }, stamp);
      }
      bufferOrEmit({ type: 'message.appended', turnId, step, source: 'tool', message: toolMessage }, stamp);
    },
    pushMessage: (message, time) => {
      const stamp = time ?? currentEventTime;
      context.push(message);
      const converted = withoutLlmTiming([message])[0]!;
      let turnId = openStep?.turnId ?? openTurn?.turnId ?? pendingPrompt?.turnId ?? 0;
      let step = openStep?.step ?? (openTurn?.stepOpen === true ? openTurn.step : undefined);
      let source: Extract<LoopEmitted, { type: 'message.appended' }>['source'] = 'remind';
      let promptId: string | undefined;

      if (message.role === 'assistant') {
        source = 'llm';
      } else if (message.role === 'tool') {
        source = 'tool';
      } else if (message.role === 'user') {
        const origin = message.origin;
        promptId = message.id;
        if (
          pendingPrompt !== undefined &&
          origin?.kind !== 'injection' &&
          (pendingPrompt.promptId === undefined || message.id === undefined || pendingPrompt.promptId === message.id)
        ) {
          turnId = pendingPrompt.turnId;
          source = pendingPrompt.trigger === 'notify' ? 'notify' : 'normal';
          promptId = message.id ?? pendingPrompt.promptId;
          ensureTurn(turnId, pendingPrompt.trigger, promptId === undefined ? [] : [promptId], stamp);
          if (openTurn !== undefined) openTurn.hasUserAppend = true;
          step = undefined;
          pendingPrompt = undefined;
        } else if (origin?.kind === 'task') {
          source = 'notify';
        }
      }
      bufferOrEmit({
        type: 'message.appended',
        turnId,
        ...(step === undefined ? {} : { step }),
        source,
        ...(promptId === undefined ? {} : { promptId }),
        message: converted,
      }, stamp);
    },
  });

  const syncProfile = (time: number): void => {
    const systemPrompt = profile?.systemPrompt;
    if (systemPrompt === undefined || systemPrompt === lastSystemPrompt) return;
    lastSystemPrompt = systemPrompt;
    emit({ type: 'system_prompt.settled', systemPrompt }, time);
  };

  const openStepFromBegin = (event: StepBeginRecord): void => {
    const turnId = stepTurnId(event.turnId, openTurn?.turnId ?? 0);
    const step = event.step ?? (openTurn?.step ?? 0) + 1;
    openStep = { turnId, step, uuid: event.uuid, hadContent: false, nextBlock: 0 };
    currentStepEnd = undefined;
  };

  for (const record of records) {
    const time = timeOf(record);
    if (typeof record['agentId'] === 'string') currentAgentId = record['agentId'];
    currentEventTime = time;
    const clockOnly = isWireTurnClockOnly(record);
    const assignedTurnId = observeTurnRecord(clock, record);
    if (clockOnly) continue;

    switch (record.type) {
      case 'agent.switched': {
        closeStep(time, true);
        if (openTurn !== undefined) {
          emit({
            type: 'turn.ended',
            turnId: openTurn.turnId,
            outcome: { type: 'aborted', reason: CRASHED },
            promptIds: openTurn.promptIds,
          }, time);
          emitPromptTerminals(openTurn.promptIds, 'cancelled', currentAgentId, time);
          maxEmittedNextTurnId = Math.max(maxEmittedNextTurnId, openTurn.turnId + 1);
          openTurn = undefined;
        }
        pendingPrompt = undefined;
        flushStepBuffer();
        break;
      }
      case 'turn.prompt': {
        const prompt = record as WireRecord & Partial<TurnPromptRecord>;
        const trigger = prompt.trigger ?? 'normal';
        const turnId = assignedTurnId ?? prompt.turnId ?? clock.nextTurnId;
        const explicitPromptIds = Array.isArray(prompt.promptIds)
          ? prompt.promptIds.filter((id): id is string => typeof id === 'string')
          : [];
        const promptIds = trigger === 'continue'
          ? []
          : explicitPromptIds.length > 0
            ? [...new Set(explicitPromptIds)]
            : prompt.promptId !== undefined
              ? [prompt.promptId]
              : [];
        if (openStep !== undefined || openDraft !== undefined || stepFrameBuffer.length > 0) {
          closeStep(time, true);
        }
        requestingStep = undefined;
        if (
          openTurn !== undefined &&
          openTurn.turnId === turnId &&
          !openTurn.hasUserAppend &&
          !openTurn.stepOpen &&
          openStep === undefined &&
          openDraft === undefined &&
          promptIds.length > 0
        ) {
          openTurn.promptIds = promptIds;
          const startedIndex = frames.findLastIndex((frame) => frame.event.type === 'turn.started' && frame.event.turnId === turnId);
          const started = startedIndex >= 0 ? frames[startedIndex] : undefined;
          if (started !== undefined && started.event.type === 'turn.started') {
            frames[startedIndex] = { ...started, event: { ...started.event, promptIds } };
          }
        }
        ensureTurn(turnId, trigger, promptIds, time);
        pendingPrompt = { turnId, promptId: prompt.promptId, trigger };
        break;
      }
      case 'turn.cancel': {
        const cancel = record as WireRecord & Partial<TurnCancelRecord>;
        if (cancel.target === 'active' && typeof cancel.turnId === 'number') {
          cancelledTurnReasons.set(cancel.turnId, cancel.reason === 'aborted' ? 'aborted' : 'user_cancelled');
        }
        if (cancel.turnId !== undefined && openTurn?.turnId === cancel.turnId && cancel.target === 'active') {
          ensureTurn(cancel.turnId, openTurn.trigger, openTurn.promptIds, time);
        }
        break;
      }
      case 'turn.ended': {
        const ended = record as WireRecord & TurnEndedRecord;
        if (!Number.isInteger(ended.turnId)) break;
        closeStep(time, ended.reason === 'cancelled');
        flushStepBuffer();
        const hasExplicitPromptIds = Array.isArray(ended.promptIds);
        const promptIds = hasExplicitPromptIds
          ? ended.promptIds.filter((id): id is string => typeof id === 'string')
          : [];
        const turn = ensureTurn(ended.turnId, openTurn?.trigger ?? 'normal', openTurn?.promptIds ?? promptIds, time);
        if (ended.requestId !== undefined || ended.replyModel !== undefined || ended.modelSteps !== undefined) {
          emit({
            type: TURN_ATTRIBUTION_SETTLED_TYPE,
            agentId: ended.agentId,
            turnId: ended.turnId,
            ...(ended.requestId === undefined ? {} : { requestId: ended.requestId }),
            ...(ended.replyModel === undefined ? {} : { replyModel: ended.replyModel }),
            ...(ended.modelSteps === undefined ? {} : { modelSteps: ended.modelSteps }),
          }, time);
        }
        if (ended.reason !== 'completed' && ended.reason !== 'cancelled' && ended.error !== undefined && ended.error !== null) {
          turnErrors[ended.turnId] = plainErrorData(ended.error);
        }
        const endedPromptIds = turn.promptIds.length > 0 ? turn.promptIds : promptIds;
        emit({
          type: 'turn.ended',
          turnId: ended.turnId,
          outcome: turnOutcomeOf(ended),
          ...(hasExplicitPromptIds || endedPromptIds.length > 0 ? { promptIds: endedPromptIds } : {}),
          ...(ended.durationMs === undefined ? {} : { durationMs: ended.durationMs }),
          ...(ended.continuation === undefined ? {} : { continuation: ended.continuation }),
        }, time);
        emitPromptTerminals(
          [...new Set([...turn.promptIds, ...promptIds])],
          ended.reason,
          typeof ended.agentId === 'string' ? ended.agentId : 'main',
          time,
        );
        maxEmittedNextTurnId = Math.max(maxEmittedNextTurnId, ended.turnId + 1);
        openTurn = undefined;
        pendingPrompt = undefined;
        break;
      }
      case 'context.append_loop_event': {
        const event = record['event'] as LoopRecordedEvent;
        if (!isObject(event)) break;
        if (event.type === 'tool.result' && event.result.isError === true) {
          const turnId = toolCallTurnIds.get(event.toolCallId) ?? openStep?.turnId;
          const cancelReason = turnId === undefined ? undefined : cancelledTurnReasons.get(turnId);
          if (cancelReason !== undefined) cancelledToolResults.set(event.toolCallId, cancelReason);
        }
        if (event.type === 'step.begin') {
          closeStep(time, false);
          requestingStep = event;
          const turnId = stepTurnId(event.turnId, openTurn?.turnId ?? 0);
          ensureTurn(turnId, openTurn?.trigger ?? 'normal', openTurn?.promptIds ?? [], time);
          openStepFromBegin(event);
        } else {
          requestingStep = undefined;
          if (event.type === 'step.end') {
            currentStepEnd = event;
          } else if ((event.type === 'content.part' || event.type === 'tool.call') && openStep === undefined && openTurn === undefined && event.turnId !== undefined) {
            ensureTurn(stepTurnId(event.turnId, 0), 'normal', [], time);
          }
          if (event.type === 'content.part') {
            const part = event.part as ContentPart | null | undefined;
            if (
              part !== null &&
              typeof part === 'object' &&
              (part.type === 'text' || part.type === 'think' || part.type === 'image_url' || part.type === 'audio_url' || part.type === 'video_url')
            ) {
              const block = typeof event.block === 'number' ? event.block : (openStep?.nextBlock ?? 0);
              if (openStep !== undefined) openStep.nextBlock = Math.max(openStep.nextBlock, block + 1);
              const turnId = stepTurnId(event.turnId, openStep?.turnId ?? openTurn?.turnId ?? 0);
              const step = event.step ?? openStep?.step ?? 0;
              const stepId = event.stepUuid ?? openStep?.uuid ?? '';
              bufferOrEmit({
                type: 'llm.part_sealed',
                turnId,
                step,
                stepId,
                block,
                part,
                ...(typeof event.startedAt === 'number' ? { startedAt: event.startedAt } : {}),
                ...(typeof event.durationMs === 'number' ? { durationMs: event.durationMs } : {}),
              }, time);
            }
          }
        }
        fold.loopEvent(event, time);
        if (event.type !== 'step.end') break;
        const observedStep = openStep;
        closeStep(time, event.finishReason === 'interrupted');
        if (observedStep !== undefined) {
          const timing = stepTimingOf(event);
          if (
            event.provider !== undefined ||
            event.protocol !== undefined ||
            event.model !== undefined ||
            event.thinkingEffort !== undefined ||
            timing !== undefined
          ) {
            emit({
              type: 'step.observed',
              turnId: observedStep.turnId,
              step: observedStep.step,
              stepId: observedStep.uuid,
              ...(event.provider === undefined ? {} : { provider: event.provider }),
              ...(event.protocol === undefined ? {} : { protocol: event.protocol }),
              ...(event.model === undefined ? {} : { model: event.model }),
              ...(event.thinkingEffort === undefined ? {} : { thinkingEffort: event.thinkingEffort }),
              ...(timing === undefined ? {} : { timing }),
            }, time);
          }
        }
        break;
      }
      case 'context.append_message':
        fold.appendMessage(record['message'] as ContextMessage, time);
        break;
      case 'context.apply_compaction': {
        if (fold.hasBufferedMessages) {
          closeStep(time, true);
        } else {
          if (openStep !== undefined && openTurn !== undefined && openTurn.stepOpen) {
            const hadToolCalls = (openDraft?.toolCalls.length ?? 0) > 0 || pendingToolNames.size > 0;
            emit({
              type: 'step.ended',
              turnId: openTurn.turnId,
              step: openStep.step,
              outcome: stepOutcomeOf(currentStepEnd, hadToolCalls, true),
            }, time);
            openTurn.stepOpen = false;
          }
          const surviving = stepFrameBuffer.filter((frame) => !isDiscardedOpenStepFrame(frame.event));
          stepFrameBuffer = [];
          for (const frame of surviving) emit(frame.event, frame.time);
          openStep = undefined;
          currentStepEnd = undefined;
        }
        const shape = buildContextCompactionShape(
          historyFromContextPreservingToolNotes(context),
          readContextCompactionShapeInput(record),
        );
        context = [...resetFold(shape.messages.map((message) => contextFromHistoryEntry(message)))];
        fold.reset();
        openDraft = undefined;
        openDraftIndex = -1;
        pendingToolNames.clear();
        const { messages: _messages, contextSummary: _contextSummary, ...rest } = shape;
        const result = typeof record['contextSummary'] === 'string'
          ? { ...rest, contextSummary: record['contextSummary'] }
          : rest;
        const rawWireLines = record['wireLines'];
        const wireLines = isObject(rawWireLines) && typeof rawWireLines['start'] === 'number' && typeof rawWireLines['end'] === 'number'
          ? { start: rawWireLines['start'], end: rawWireLines['end'] }
          : undefined;
        emit({ type: 'context.settled', reason: 'compaction', messages: withoutLlmTiming(context) }, time);
        emit({
          type: 'compaction.completed',
          agentId: typeof record['agentId'] === 'string' ? record['agentId'] : 'main',
          result,
          ...(wireLines === undefined ? {} : { wireLines }),
        }, time);
        if (requestingStep === undefined) break;
        if (openTurn === undefined || stepTurnId(requestingStep.turnId, openTurn.turnId) !== openTurn.turnId) {
          requestingStep = undefined;
          break;
        }
        openStepFromBegin(requestingStep);
        fold.loopEvent(requestingStep, time);
        break;
      }
      case 'context.clear':
        closeStep(time, true);
        fold.reset();
        openDraft = undefined;
        openDraftIndex = -1;
        pendingToolNames.clear();
        requestingStep = undefined;
        context = [];
        emit({ type: 'context.settled', reason: 'clear', messages: [] }, time);
        break;
      case 'profile.bind':
        profile = reduceLoopProfileBind(profile, record as WireRecord & ProfileBindPayload);
        syncProfile(time);
        emit(plainDomainFrame(record), time);
        break;
      case 'config.update':
        profile = reduceLoopConfigUpdate(profile ?? EMPTY_LOOP_PROFILE, record as WireRecord & ConfigUpdatePayload);
        syncProfile(time);
        bufferOrEmit(plainDomainFrame(record), time);
        break;
      case 'tools.set_active_tools':
        profile = reduceLoopActiveTools(profile ?? EMPTY_LOOP_PROFILE, record['names'] as readonly string[]);
        emit(plainDomainFrame(record), time);
        break;
      case 'tools.reset_active_tools':
        profile = reduceLoopActiveTools(profile ?? EMPTY_LOOP_PROFILE, undefined);
        emit(plainDomainFrame(record), time);
        break;
      case 'tools.settled': {
        if (!isToolsSettledRecord(record)) break;
        const normalized: ToolDescription[] = record.tools.map((tool) => ({
          name: tool.name,
          description: tool.description,
          parameters: tool.parameters,
          ...(tool.deferred === true ? { deferred: true as const } : {}),
        }));
        const json = JSON.stringify(normalized);
        if (json === lastToolsJson) break;
        lastToolsJson = json;
        emit({ type: 'tools.settled', tools: normalized }, time);
        break;
      }
      case 'full_compaction.begin': {
        const begin = record as WireRecord & Partial<FullCompactionBegin>;
        emit({
          type: 'compaction.started',
          agentId: typeof begin.agentId === 'string' ? begin.agentId : 'main',
          trigger: begin.source === 'manual' ? 'manual' : 'auto',
          ...(begin.instruction === undefined ? {} : { instruction: begin.instruction }),
        }, time);
        break;
      }
      case 'full_compaction.cancel': {
        const error = record['error'];
        emit({
          type: 'compaction.cancelled',
          agentId: typeof record['agentId'] === 'string' ? record['agentId'] : 'main',
          ...(error === undefined || error === null ? {} : { error: plainErrorData(error) }),
        }, time);
        break;
      }
      case 'tools.update_store':
        if (typeof record['key'] === 'string') toolStore[record['key']] = record['value'];
        bufferOrEmit(plainDomainFrame(record), time);
        break;
      case 'prompt.completed':
      case 'prompt.aborted': {
        const promptId = record['promptId'];
        if (typeof promptId === 'string') {
          if (settledPromptIds.has(promptId)) break;
          settledPromptIds.add(promptId);
        }
        emit(plainDomainFrame(record), time);
        break;
      }
      case 'llm.tools_snapshot':
      case 'prompt.steered':
      case 'interaction.request':
      case 'interaction.resolved':
      case 'subagent.spawned':
      case 'task.started':
      case 'task.terminated':
      case 'goal.create':
      case 'goal.update':
      case 'goal.clear':
      case 'plan_mode.enter':
      case 'plan_mode.cancel':
      case 'plan_mode.exit':
      case 'permission.set_mode':
      case 'permission.record_approval_result':
      case 'forked':
        bufferOrEmit(plainDomainFrame(record), time);
        break;
      default:
        break;
    }
  }

  closeStep(currentEventTime, true);
  if (openTurn !== undefined) {
    emit({
      type: 'turn.ended',
      turnId: openTurn.turnId,
      outcome: { type: 'aborted', reason: CRASHED },
      promptIds: openTurn.promptIds,
    }, currentEventTime);
    emitPromptTerminals(openTurn.promptIds, 'cancelled', currentAgentId, currentEventTime);
    maxEmittedNextTurnId = Math.max(maxEmittedNextTurnId, openTurn.turnId + 1);
  }
  flushStepBuffer();

  return { frames, nextTurnId: Math.max(clockNextTurnId, clock.nextTurnId, maxEmittedNextTurnId), toolStore, turnErrors };
}

export interface DecodedLoopState1x {
  readonly input: Omit<LoopInput, 'messages' | 'nextTurnId'> & { readonly messages: readonly Message[]; readonly nextTurnId: number };
  readonly profile?: ProfileBindingSnapshot;
  readonly profileBound: boolean;
}

export function decodeLoopState1x(decoded: Decoded1x): DecodedLoopState1x {
  const entries = decoded.frames.filter((frame): frame is CanonicalReplayFrame & { event: LoopRecord } => isLoopRecord(frame.event));
  const projected = replay(loopProjection(), entries);
  const { profile, bound: profileBound } = reduceProfileBindingFrames(decoded.frames);
  const systemPrompt = profile?.systemPrompt;
  const tools = projected.profile.tools;
  return {
    ...(profile === undefined ? {} : { profile }),
    profileBound,
    input: {
      profile: systemPrompt === undefined && tools === undefined
        ? undefined
        : {
            ...(systemPrompt === undefined ? {} : { systemPrompt }),
            ...(tools === undefined ? {} : { tools }),
          },
      messages: freeze([...projected.messages], true),
      inbox: { normal: [], notify: [], remind: [] },
      nextTurnId: Math.max(projected.nextTurnId, decoded.nextTurnId),
    },
  };
}

const CHUNK_BYTES = 1024 * 1024;

function bestEffortMigrations(): readonly WireMigration[] {
  try {
    return resolveWireMigrations('1.0');
  } catch {
    return [];
  }
}

export async function decode1xFile(path: string, options: Decode1xFileOptions = {}): Promise<Decoded1x> {
  const entries: WireLine[] = [];
  const skippedLines: number[] = [];
  let migrations: readonly WireMigration[] = [];
  let newerWireVersion = false;
  let sawMetadata = false;
  let degraded = false;
  let lineNo = 0;
  let byteOffset = 0;

  const handle = await open(path, 'r');
  try {
    let pending: Buffer | undefined;
    const consume = (lineBytes: Buffer, truncatedTail = false): void => {
      const startOffset = byteOffset;
      byteOffset += lineBytes.length + 1;
      lineNo += 1;
      const line = lineBytes.toString('utf8').replace(/\r$/, '');
      if (line.length === 0) return;
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
        if (!isWireRecord(parsed)) throw new SyntaxError('Malformed wire record');
      } catch {
        skippedLines.push(lineNo);
        options.onCorruptLine?.(lineNo, truncatedTail);
        return;
      }
      if (!sawMetadata) {
        sawMetadata = true;
        if (parsed.type === 'metadata') {
          assertWireRecordsReaderVersion([parsed]);
          if (!isWireMetadataRecord(parsed)) throw new Error('Agent wire metadata is malformed');
          newerWireVersion = isNewerWireVersion(parsed.protocol_version);
          if (!newerWireVersion) {
            try {
              migrations = resolveWireMigrations(parsed.protocol_version);
            } catch (error) {
              if (
                !(error instanceof WireError) ||
                error.code !== WireErrors.codes.WIRE_MIGRATION_MISSING ||
                options.bestEffortUnknownVersion === undefined
              ) {
                throw error;
              }
              degraded = true;
              options.bestEffortUnknownVersion(parsed.protocol_version, error);
              migrations = bestEffortMigrations();
            }
          }
          options.onRecord?.(parsed, lineNo, startOffset, parsed);
          if (!degraded) entries.push({ record: parsed, line: lineNo });
          return;
        }
        migrations = [migrateV1_4ToV1_5];
      }
      let prepared: WireRecord;
      try {
        const migrated = newerWireVersion ? parsed : migrateWireRecord(parsed, migrations);
        prepared = fromPersistentWireRecord(migrated);
      } catch {
        skippedLines.push(lineNo);
        options.onCorruptLine?.(lineNo, truncatedTail);
        return;
      }
      options.onRecord?.(parsed, lineNo, startOffset, prepared);
      if (!degraded) entries.push({ record: prepared, line: lineNo });
    };

    const stream = handle.createReadStream({ highWaterMark: CHUNK_BYTES }) as AsyncIterable<Buffer>;
    for await (const chunk of stream) {
      const data = pending === undefined ? chunk : Buffer.concat([pending, chunk]);
      let start = 0;
      for (let end = data.indexOf(0x0a, start); end !== -1; end = data.indexOf(0x0a, start)) {
        consume(data.subarray(start, end));
        start = end + 1;
      }
      pending = start === 0 ? data : data.subarray(start);
    }
    if (pending !== undefined && pending.length > 0) consume(pending, true);
  } finally {
    await handle.close();
  }

  const decoded: Decoded1x = degraded
    ? { frames: [], nextTurnId: 0, toolStore: {}, turnErrors: {}, degraded: true }
    : decode1xEntries(entries, lineNo, { pruneHistory: options.pruneHistory });
  const warnings = skippedLines.length > 0
    ? [`Skipped ${skippedLines.length} corrupt record(s) while replaying session history (lines ${skippedLines.join(', ')}).`]
    : undefined;
  const extras = {
    ...(skippedLines.length > 0 ? { skippedLines } : {}),
    ...(warnings === undefined ? {} : { warnings }),
  };
  if (options.turnLimit === undefined || degraded) return { ...decoded, ...extras };

  const userTurnIndices = decoded.frames.flatMap((frame, index) => {
    if (frame.event.type !== 'message.appended') return [];
    const message = (frame.event as Extract<LoopEmitted, { type: 'message.appended' }>).message;
    if (message?.role !== 'user') return [];
    const origin = message.attributes?.origin as { kind?: string } | undefined;
    return origin === undefined || origin.kind === 'user' ? [index] : [];
  });
  const limit = options.turnLimit;
  const cut = limit <= 0
    ? decoded.frames.length
    : userTurnIndices.length > limit
      ? userTurnIndices[userTurnIndices.length - limit]!
      : 0;
  let sliceStart = cut;
  if (sliceStart > 0 && sliceStart < decoded.frames.length) {
    const firstEvent = decoded.frames[sliceStart]!.event;
    const targetTurnId = 'turnId' in firstEvent && typeof firstEvent.turnId === 'number' ? firstEvent.turnId : undefined;
    if (targetTurnId !== undefined) {
      for (let index = sliceStart - 1; index >= 0; index -= 1) {
        const prev = decoded.frames[index]!.event;
        if ((prev.type === 'turn.started' || prev.type === 'turn.resumed') && prev.turnId === targetTurnId) {
          sliceStart = index;
          break;
        }
        if (prev.type === 'turn.ended') break;
      }
    }
  }
  const sliced = decoded.frames.slice(sliceStart);
  const windowNextTurnId = sliced.reduce((max, frame) => {
    const event = frame.event as { turnId?: number };
    return typeof event.turnId === 'number' ? Math.max(max, event.turnId + 1) : max;
  }, 0);
  return { frames: sliced, nextTurnId: windowNextTurnId, toolStore: decoded.toolStore, turnErrors: decoded.turnErrors, ...extras };
}

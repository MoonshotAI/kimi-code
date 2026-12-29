import { freeze, isDraft, original } from 'immer';

import type { FinishReason } from '@moonshot-ai/core/llm/response';
import { createToolMessage, type ContentPart, type PassthroughFields, type ToolCall } from '@moonshot-ai/core/llm/message';
import type { TokenUsage } from '@moonshot-ai/core/llm/usage';
import type { ToolInputDisplay } from '#/tool/toolInputDisplay';

import type { ContextMessage, ContextMessageTiming } from './types';
import { isVacuousContentPart } from './vacuousContent';

const TOOL_INTERRUPTED_ON_RESUME_OUTPUT =
  'Tool execution was interrupted before its result was recorded. Do not assume the tool completed successfully.';

export interface AssistantSealMeta {
  readonly usage?: TokenUsage;
  readonly llmTiming?: ContextMessageTiming;
  readonly providerMessageId?: string;
}

export type LoopRecordedEvent =
  | {
      readonly type: 'step.begin';
      readonly uuid: string;
      readonly turnId?: string;
      readonly step?: number;
    }
  | {
      readonly type: 'step.end';
      readonly uuid: string;
      readonly turnId?: string;
      readonly step?: number;
      readonly finishReason?: string;
      readonly usage?: TokenUsage;
      readonly llmFirstTokenLatencyMs?: number;
      readonly llmStreamDurationMs?: number;
      readonly llmRequestBuildMs?: number;
      readonly llmServerFirstTokenMs?: number;
      readonly llmServerDecodeMs?: number;
      readonly llmClientConsumeMs?: number;
      readonly llmClientBlockedMs?: number;
      readonly messageId?: string;
      readonly providerFinishReason?: FinishReason;
      readonly rawFinishReason?: string;
      readonly provider?: string;
      readonly protocol?: string;
      readonly model?: string;
      readonly requestId?: string;
      readonly thinkingEffort?: string;
    }
  | {
      readonly type: 'content.part';
      readonly stepUuid: string;
      readonly part: ContentPart;
      readonly block?: number;
      readonly startedAt?: number;
      readonly durationMs?: number;
      readonly uuid?: string;
      readonly turnId?: string;
      readonly step?: number;
    }
  | {
      readonly type: 'tool.call';
      readonly stepUuid: string;
      readonly toolCallId: string;
      readonly callIndex?: number;
      readonly rawId?: string;
      readonly name: string;
      readonly args?: unknown;
      readonly argsRaw?: string;
      readonly argumentsError?: string;
      readonly extras?: Record<string, unknown>;
      readonly passthrough?: PassthroughFields;
      readonly display?: ToolInputDisplay;
      readonly uuid?: string;
      readonly turnId?: string;
      readonly step?: number;
    }
  | {
      readonly type: 'tool.result';
      readonly toolCallId: string;
      readonly result: {
        readonly output: string | readonly ContentPart[];
        readonly isError?: boolean;
        readonly note?: string;
        readonly durationMs?: number;
      };
      readonly parentUuid?: string;
    };

export interface LoopEventFoldSink {
  openAssistant(time: number | undefined): void;
  appendOpenContent(part: ContentPart): void;
  insertOpenToolCall(call: ToolCall, display?: ToolInputDisplay, position?: number): void;
  dropOpenAssistant(): void;
  sealOpenAssistant(meta?: AssistantSealMeta): void;
  pushToolMessage(message: ContextMessage, time: number | undefined): void;
  pushMessage(message: ContextMessage, time: number | undefined): void;
}

export interface LoopEventFold {
  readonly hasBufferedMessages: boolean;
  appendMessage(message: ContextMessage, time?: number): void;
  loopEvent(event: LoopRecordedEvent, time?: number): void;
  settle(time?: number): void;
  reset(): void;
}

export function recordedToolCall(
  event: Extract<LoopRecordedEvent, { type: 'tool.call' }>,
): ToolCall {
  // Older journals used an empty string for a call with no argument deltas.
  const legacyArgs = event.args === '' ? {} : event.args;
  return {
    type: 'function',
    id: event.toolCallId,
    name: event.name,
    arguments: event.argsRaw ?? (legacyArgs === undefined ? null : JSON.stringify(legacyArgs)),
    ...(event.argumentsError === undefined ? {} : { argumentsError: event.argumentsError }),
    extras: event.extras,
    ...(event.passthrough === undefined ? {} : { passthrough: event.passthrough }),
    rawId: event.rawId,
  };
}

export function placeToolCall(placed: number[], callIndex: number): number {
  const later = placed.findIndex((known) => known > callIndex);
  const position = later < 0 ? placed.length : later;
  placed.splice(position, 0, callIndex);
  return position;
}

export function createLoopEventFold(sink: LoopEventFoldSink): LoopEventFold {
  return createLoopEventFoldWithState(sink);
}

interface ReplayFold extends LoopEventFold {
  readonly hasBufferedMessages: boolean;
}

interface InitialFoldState {
  readonly openHasToolCalls: boolean;
  readonly openVacuous: boolean;
  readonly pendingToolCalls: readonly { readonly id: string; readonly name: string }[];
}

function createLoopEventFoldWithState(
  sink: LoopEventFoldSink,
  initial?: InitialFoldState,
): ReplayFold {
  let openStepUuid: string | null | undefined = initial === undefined ? undefined : null;
  let openHasToolCalls = initial?.openHasToolCalls ?? false;
  let openVacuous = initial?.openVacuous ?? true;
  let openCallIndexes: number[] | undefined = initial === undefined ? [] : undefined;
  let openCallIds: string[] = [];
  let nextResultIndex = 0;
  const heldResults = new Map<string, { message: ContextMessage; time: number | undefined }>();
  const pending = new Map<string, string>(
    initial?.pendingToolCalls.map((call) => [call.id, call.name]),
  );
  let deferred: { message: ContextMessage; time: number | undefined }[] = [];

  const flushDeferred = (): void => {
    if (pending.size > 0 || heldResults.size > 0 || deferred.length === 0) return;
    for (const entry of deferred) sink.pushMessage(entry.message, entry.time);
    deferred = [];
  };
  const releaseHeldResults = (): void => {
    for (const toolCallId of openCallIds) {
      const held = heldResults.get(toolCallId);
      if (held !== undefined) sink.pushToolMessage(held.message, held.time);
    }
    heldResults.clear();
  };
  const releaseResultsInOrder = (): void => {
    while (openCallIndexes !== undefined) {
      const toolCallId = openCallIds[openCallIndexes.indexOf(nextResultIndex)];
      const held = toolCallId === undefined ? undefined : heldResults.get(toolCallId);
      if (toolCallId === undefined || held === undefined) return;
      sink.pushToolMessage(held.message, held.time);
      heldResults.delete(toolCallId);
      nextResultIndex += 1;
    }
  };
  const closePending = (time: number | undefined): void => {
    if (pending.size === 0 && heldResults.size === 0) return;
    const order = openCallIndexes === undefined ? [...pending.keys()] : openCallIds;
    for (const toolCallId of order) {
      const held = heldResults.get(toolCallId);
      if (held !== undefined) {
        sink.pushToolMessage(held.message, held.time);
        continue;
      }
      if (!pending.has(toolCallId)) continue;
      const hasRecordedResult = deferred.some(
        (entry) => entry.message.role === 'tool' && entry.message.toolCallId === toolCallId,
      );
      if (!hasRecordedResult) sink.pushToolMessage(interruptedToolMessage(toolCallId), time);
    }
    heldResults.clear();
    pending.clear();
    flushDeferred();
  };
  const settleOpen = (time: number | undefined, meta?: AssistantSealMeta): void => {
    if (openStepUuid === undefined) return;
    closePending(time);
    if (!openHasToolCalls && openVacuous) {
      sink.dropOpenAssistant();
    } else {
      sink.sealOpenAssistant(meta);
    }
    openStepUuid = undefined;
  };
  const placeOpenCall = (toolCallId: string, callIndex: number | undefined): number | undefined => {
    if (openCallIndexes === undefined || callIndex === undefined) {
      releaseHeldResults();
      openCallIndexes = undefined;
      return undefined;
    }
    const position = placeToolCall(openCallIndexes, callIndex);
    openCallIds.splice(position, 0, toolCallId);
    return position;
  };
  const acceptsOpenStep = (stepUuid: string): boolean => {
    if (openStepUuid === undefined) return false;
    if (openStepUuid === null) {
      openStepUuid = stepUuid;
      return true;
    }
    return stepUuid === openStepUuid;
  };

  return {
    get hasBufferedMessages() {
      return deferred.length > 0 || heldResults.size > 0;
    },
    appendMessage(message, time) {
      if (pending.size > 0 || heldResults.size > 0) {
        deferred.push({ message, time });
        return;
      }
      sink.pushMessage(message, time);
    },
    loopEvent(event, time) {
      switch (event.type) {
        case 'step.begin': {
          settleOpen(time);
          sink.openAssistant(time);
          openStepUuid = event.uuid;
          openHasToolCalls = false;
          openVacuous = true;
          openCallIndexes = [];
          openCallIds = [];
          nextResultIndex = 0;
          return;
        }
        case 'step.end': {
          settleOpen(time, stepEndSealMeta(event));
          flushDeferred();
          return;
        }
        case 'content.part': {
          if (!acceptsOpenStep(event.stepUuid)) return;
          const part = event.part as ContentPart | null | undefined;
          if (part === null || typeof part !== 'object') return;
          if (part.type !== 'text' && part.type !== 'think' && part.type !== 'image_url' && part.type !== 'audio_url' && part.type !== 'video_url') return;
          sink.appendOpenContent(part);
          openVacuous = openVacuous && isVacuousContentPart(part);
          return;
        }
        case 'tool.call': {
          if (!acceptsOpenStep(event.stepUuid)) return;
          const call = recordedToolCall(event);
          sink.insertOpenToolCall(call, event.display, placeOpenCall(event.toolCallId, event.callIndex));
          pending.set(event.toolCallId, event.name);
          openHasToolCalls = true;
          return;
        }
        case 'tool.result': {
          if (!pending.has(event.toolCallId)) return;
          pending.delete(event.toolCallId);
          const output = event.result.output;
          const message: ContextMessage = {
            ...createToolMessage(
              event.toolCallId,
              typeof output === 'string' ? output : [...output],
            ),
            isError: event.result.isError,
            note: event.result.note,
            durationMs: event.result.durationMs,
          };
          if (openCallIndexes === undefined) {
            sink.pushToolMessage(message, time);
          } else {
            heldResults.set(event.toolCallId, { message, time });
            releaseResultsInOrder();
          }
          flushDeferred();
          return;
        }
      }
    },
    settle(time) {
      settleOpen(time);
      flushDeferred();
    },
    reset() {
      openStepUuid = undefined;
      openHasToolCalls = false;
      openVacuous = true;
      pending.clear();
      deferred = [];
    },
  };
}

interface FoldSink extends LoopEventFoldSink {
  current(): readonly ContextMessage[];
  setMutable(mutable: boolean): void;
}

interface BoundFold {
  readonly fold: ReplayFold;
  readonly sink: FoldSink;
}

const boundFoldMap = new WeakMap<object, BoundFold>();

export function foldAppendMessage(
  state: readonly ContextMessage[],
  message: ContextMessage,
  mutable = false,
): readonly ContextMessage[] {
  const bound = boundOf(state, mutable);
  bound.sink.setMutable(mutable);
  bound.fold.appendMessage(message, undefined);
  return bind(bound, bound.sink.current());
}

export function foldLoopEvent(
  state: readonly ContextMessage[],
  event: LoopRecordedEvent,
  mutable = false,
): readonly ContextMessage[] {
  const bound = boundOf(state, mutable);
  bound.sink.setMutable(mutable);
  bound.fold.loopEvent(event, undefined);
  return bind(bound, bound.sink.current());
}

export function foldBeforeCompaction(state: readonly ContextMessage[]): readonly ContextMessage[] {
  // A compaction can replace the fold before step.begin drains an interrupted
  // tool batch. Leave unbuffered steps alone: legacy cuts count the open frame.
  const bound = boundOf(state, false);
  return bound.fold.hasBufferedMessages ? foldSettle(state) : state;
}

export function foldSettle(state: readonly ContextMessage[]): readonly ContextMessage[] {
  const bound = boundOf(state, false);
  bound.fold.settle(undefined);
  return bind(bound, bound.sink.current());
}

export function resetFold(state: readonly ContextMessage[]): readonly ContextMessage[] {
  const sink = createFoldSink(state, false);
  boundFoldMap.set(state, { fold: createLoopEventFoldWithState(sink), sink });
  return state;
}

function boundOf(state: readonly ContextMessage[], mutable: boolean): BoundFold {
  const key = keyOf(state);
  let bound = boundFoldMap.get(key);
  if (bound === undefined || bound.sink.current() !== key) {
    const sink = createFoldSink(key, mutable);
    bound = { fold: createLoopEventFoldWithState(sink, recoverFoldState(key)), sink };
    boundFoldMap.set(key, bound);
  }
  return bound;
}

function bind(bound: BoundFold, state: readonly ContextMessage[]): readonly ContextMessage[] {
  boundFoldMap.set(state, bound);
  return state;
}

function keyOf(state: readonly ContextMessage[]): readonly ContextMessage[] {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (isDraft(state) ? original(state as any) : state) as readonly ContextMessage[];
}

function createFoldSink(initial: readonly ContextMessage[], initialMutable: boolean): FoldSink {
  let current: readonly ContextMessage[] = initial;
  let mutable = false;
  const setMutable = (next: boolean): void => {
    mutable = next;
    if (mutable && Object.isFrozen(current)) current = [...current];
  };
  setMutable(initialMutable);
  let openIndex = findOpenAssistantIndex(initial);
  const updateOpen = (update: (message: ContextMessage) => ContextMessage): void => {
    if (openIndex === -1) return;
    if (mutable) {
      (current as ContextMessage[])[openIndex] = update(current[openIndex]!);
      return;
    }
    const next = current.slice();
    next[openIndex] = freeze(update(next[openIndex]!), true);
    current = Object.freeze(next);
  };
  return {
    current: () => current,
    setMutable,
    openAssistant: () => {
      if (mutable) {
        (current as ContextMessage[]).push({ role: 'assistant', content: [], toolCalls: [], partial: true });
      } else {
        current = Object.freeze([
          ...current,
          freeze<ContextMessage>({ role: 'assistant', content: [], toolCalls: [], partial: true }, true),
        ]);
      }
      openIndex = current.length - 1;
    },
    appendOpenContent: (part) => {
      updateOpen((message) => ({ ...message, content: [...message.content, part] }));
    },
    insertOpenToolCall: (call, display, position) => {
      updateOpen((message) => {
        if (message.role !== 'assistant') return message;
        const toolCalls = [...message.toolCalls];
        toolCalls.splice(position ?? toolCalls.length, 0, call);
        return {
          ...message,
          toolCalls,
          toolCallDisplays:
            display === undefined
              ? message.toolCallDisplays
              : { ...message.toolCallDisplays, [call.id]: display },
        };
      });
    },
    dropOpenAssistant: () => {
      if (openIndex === -1) return;
      if (mutable) {
        (current as ContextMessage[]).splice(openIndex, 1);
      } else {
        current = Object.freeze([...current.slice(0, openIndex), ...current.slice(openIndex + 1)]);
      }
      openIndex = -1;
    },
    sealOpenAssistant: (meta) => {
      updateOpen((message) => ({
        ...message,
        usage: meta?.usage,
        llmTiming: meta?.llmTiming,
        providerMessageId: meta?.providerMessageId,
        partial: undefined,
      }));
      openIndex = -1;
    },
    pushToolMessage: (message) => {
      if (mutable) {
        (current as ContextMessage[]).push(message);
      } else {
        current = Object.freeze([...current, freeze(message, true)]);
      }
    },
    pushMessage: (message) => {
      if (mutable) {
        (current as ContextMessage[]).push(message);
      } else {
        current = Object.freeze([...current, freeze(message, true)]);
      }
    },
  };
}

function findOpenAssistantIndex(state: readonly ContextMessage[]): number {
  for (let i = state.length - 1; i >= 0; i--) {
    if (state[i]!.partial === true) return i;
  }
  return -1;
}

function recoverFoldState(state: readonly ContextMessage[]): InitialFoldState | undefined {
  const openIndex = findOpenAssistantIndex(state);
  if (openIndex === -1) return undefined;
  const open = state[openIndex]!;
  if (open.role !== 'assistant') return undefined;
  const resolvedToolCallIds = new Set<string>();
  for (let i = openIndex + 1; i < state.length; i++) {
    const message = state[i]!;
    if (message.role === 'tool' && message.toolCallId !== undefined) {
      resolvedToolCallIds.add(message.toolCallId);
    }
  }
  return {
    openHasToolCalls: open.toolCalls.length > 0,
    openVacuous: open.content.every(isVacuousContentPart),
    pendingToolCalls: open.toolCalls
      .filter((call) => !resolvedToolCallIds.has(call.id))
      .map((call) => ({ id: call.id, name: call.name })),
  };
}

function interruptedToolMessage(toolCallId: string): ContextMessage {
  return {
    ...createToolMessage(toolCallId, TOOL_INTERRUPTED_ON_RESUME_OUTPUT),
    isError: true,
  };
}

function stepEndSealMeta(
  event: Extract<LoopRecordedEvent, { type: 'step.end' }>,
): AssistantSealMeta | undefined {
  const timing: ContextMessageTiming = {
    llmFirstTokenLatencyMs: event.llmFirstTokenLatencyMs,
    llmStreamDurationMs: event.llmStreamDurationMs,
  };
  const hasTiming = Object.values(timing).some((value) => value !== undefined);
  if (event.usage === undefined && !hasTiming && event.messageId === undefined) return undefined;
  return {
    usage: event.usage,
    llmTiming: hasTiming ? timing : undefined,
    providerMessageId: event.messageId,
  };
}

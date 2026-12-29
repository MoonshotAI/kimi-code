import { randomUUID } from 'node:crypto';

import type { IDisposable } from '#/_base/di/lifecycle';
import type { KimiErrorPayload } from '#/_base/errors/serialize';
import { toKimiErrorPayload } from '#/errors';
import type { ToolInputDisplay } from '#/tool/toolInputDisplay';
import type { IWireService } from '#/wire/wire';
import type { WireRecord } from '#/wire/record';
import { dehydrateLoopJournalRecord } from '#/wire/dehydrate';
import type { IEventDispatcher } from '#/state/eventDispatcher';
import type { ISessionRequestAttributionService } from '#/session/requestAttribution/requestAttribution';
import {
  isTurnStartingBlocked,
  stepStopReason,
  turnOutcomeReason,
  turnStartingBlockedError,
} from '#/agent/loop/outcome';
import { stepFinishReason } from '#/wire/stepFinishReason';
import { ContextAppendLoopEvent, ContextAppendMessage, ContextClear } from '#/agent/contextMemory/contextEvents';
import type { ContextMessage, PromptOrigin } from '#/agent/contextMemory/types';
import type { LoopRecordedEvent } from '#/agent/contextMemory/loopEventFold';
import type { AssistantMessage, Message, ToolDescription, UserMessage } from '@moonshot-ai/core/llm/message';
import { toPublicUsage } from '@moonshot-ai/core/llm/usage';
import type { LlmTiming } from '@moonshot-ai/core/llm/response';

import { contextFromHistoryEntry } from '#/wire/v1x/messageCodec';
import type { TurnResult } from './loop';
import { ToolsSettled, TurnEnded, turnInterruptReason, TurnPrompt } from './turnOps';
import type {
  LoopEmitted,
  RemindMessage,
  TurnOutcome,
} from '@moonshot-ai/core/loop/index';

export interface LoopJournalCommitOptions {
  readonly attribution: ISessionRequestAttributionService;
}

export interface TurnEndedCommit {
  readonly event: Extract<LoopEmitted, { type: 'turn.ended' }>;
  readonly result: TurnResult;
  readonly durationMs: number;
  readonly requestId: string | undefined;
  readonly time?: number;
}

interface PendingTurn {
  entry?: UserMessage;
  readonly trigger: 'normal' | 'notify' | 'continue';
  readonly promptIds: readonly string[];
  prompted: boolean;
  recorded: boolean;
}

interface StepJournal {
  readonly uuid: string;
  readonly streamedBlocks: Map<number, { startedAt: number; endedAt: number }>;
  started: boolean;
  assistant?: AssistantMessage;
  timing?: LlmTiming;
}

function entryKey(entry: RemindMessage): string {
  return JSON.stringify([
    entry.role,
    entry.content,
    'toolCallId' in entry ? entry.toolCallId : undefined,
  ]);
}

function stepKey(turnId: number, step: number): string {
  return `${turnId}:${step}`;
}

function origin(entry: UserMessage): PromptOrigin {
  return (entry.attributes?.origin as PromptOrigin | undefined) ?? { kind: 'user' };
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
  private turn: PendingTurn | undefined;
  private requestingStep: { readonly turnId: number; readonly step: number } | undefined;
  private settledToolsJson: string | undefined;

  constructor(
    private readonly wire: IWireService,
    private readonly agentId: string,
    private readonly dispatcher?: IEventDispatcher,
    private readonly commit?: LoopJournalCommitOptions,
  ) {
  }

  dispose(): void {
  }

  commitTurnEnded({ event, result, durationMs, requestId, time }: TurnEndedCommit): Promise<void> {
    const previous = this.writeTime;
    this.writeTime = time ?? Date.now();
    try {
      return this.commitTurnEndedNow(event, result, durationMs, requestId);
    } finally {
      this.writeTime = previous;
    }
  }

  private commitTurnEndedNow(
    event: Extract<LoopEmitted, { type: 'turn.ended' }>,
    result: TurnResult,
    durationMs: number,
    requestId: string | undefined,
  ): Promise<void> {
    if (!isTurnStartingBlocked(event.outcome)) this.writeTurnPrompt();
    const promptIds = this.unrecordedPromptIds(event);
    this.turn = undefined;
    const dispatcher = this.dispatcher;
    if (dispatcher === undefined) {
      this.writeStandaloneTurnEnded(event, promptIds);
      return Promise.resolve();
    }
    const summary = this.commit?.attribution.turnSummary(this.agentId, event.turnId);
    const dispatched = dispatcher.dispatch(new TurnEnded({
        agentId: this.agentId,
        turnId: event.turnId,
        reason: result.type,
        error: result.type === 'failed' || result.type === 'blocked' ? toKimiErrorPayload(result.error) : undefined,
        durationMs,
        interruptReason: result.type === 'completed' ? undefined : turnInterruptReason(result),
        stopReason: result.type === 'completed' ? result.stopReason : undefined,
        requestId: summary?.requestId ?? requestId,
        replyModel: result.type !== 'cancelled' ? summary?.replyModel : undefined,
        modelSteps: summary?.modelSteps,
        continuation: event.continuation,
      ...(promptIds === undefined ? {} : { promptIds }),
    }, this.writeTime));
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
    void this.dispatcher.dispatch(new ToolsSettled(payload, this.writeTime));
  }

  recordStreamPart(turnId: number, step: number, block: number, time?: number): void {
    const journal = this.steps.get(stepKey(turnId, step));
    if (journal === undefined) return;
    const now = time ?? this.writeTime ?? Date.now();
    const streamed = journal.streamedBlocks.get(block);
    if (streamed === undefined) {
      journal.streamedBlocks.set(block, { startedAt: now, endedAt: now });
    } else {
      streamed.endedAt = now;
    }
  }

  private writeTime: number | undefined;

  append(event: LoopEmitted, time?: number): void {
    const previous = this.writeTime;
    this.writeTime = time ?? Date.now();
    try {
      this.appendNow(event);
    } finally {
      this.writeTime = previous;
    }
  }

  private appendNow(event: LoopEmitted): void {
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
        this.lastStopReason = event.promptOnly === true ? 'prompt_only' : undefined;
        if (event.trigger === 'normal') this.normal.shift();
        this.turn = {
          trigger: event.trigger,
          promptIds: [...event.promptIds],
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
      case 'llm.ended': {
        const step = this.steps.get(stepKey(event.turnId, event.step));
        if (step !== undefined) step.timing = event.outcome.timing;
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
        const { output, isError, note, durationMs, stopTurn, stopTurnReason } = event.outcome;
        this.writeLoopEvent({
          type: 'tool.result',
          parentUuid: this.toolCallUuids.get(event.toolCallId) ?? randomUUID(),
          toolCallId: event.toolCallId,
          result: Object.fromEntries(Object.entries({
            output,
            isError,
            note,
            durationMs,
            stopTurn,
            stopTurnReason,
          }).filter(([, value]) => value !== undefined)) as Extract<LoopRecordedEvent, { type: 'tool.result' }>['result'],
        });
        return;
      }
      case 'step.ended': {
        const stopReason = stepStopReason(event.outcome);
        if (stopReason !== undefined) this.lastStopReason = stopReason;
        this.writeTurnPrompt();
        const key = stepKey(event.turnId, event.step);
        const step = this.steps.get(key);
        this.requestingStep = undefined;
        if (step === undefined) return;
        const assistant = step.assistant;
        const timing = step.timing;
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
          llmFirstTokenLatencyMs: timing?.firstTokenLatencyMs,
          llmStreamDurationMs: timing?.streamDurationMs,
          llmRequestBuildMs: timing?.requestBuildMs,
          llmServerFirstTokenMs: timing?.serverFirstTokenMs,
          llmServerDecodeMs: timing?.serverDecodeMs,
          llmClientConsumeMs: timing?.clientConsumeMs,
          llmClientBlockedMs: timing?.clientBlockedMs,
          messageId: assistant?.attributes?.messageId,
          providerFinishReason: assistant?.attributes?.finish?.finishReason ?? undefined,
          rawFinishReason: assistant?.attributes?.finish?.rawFinishReason ?? undefined,
          provider: modelStep?.providerName ?? modelStep?.provider,
          protocol: modelStep?.provider,
          model: modelStep?.model,
          requestId: modelStep?.requestId,
          thinkingEffort: modelStep?.thinkingEffort,
        });
        return;
      }
      case 'turn.ended': {
        if (this.dispatcher !== undefined) {
          this.turn = undefined;
          return;
        }
        if (this.turn !== undefined && !this.turn.recorded && event.outcome.type === 'aborted') {
          this.turn = undefined;
          return;
        }
        if (!isTurnStartingBlocked(event.outcome)) this.writeTurnPrompt();
        const promptIds = this.unrecordedPromptIds(event);
        this.turn = undefined;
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

  syncRestoredTools(tools: readonly ToolDescription[] | undefined): void {
    this.settledToolsJson = tools === undefined ? undefined : JSON.stringify(tools);
  }

  settled(): Promise<void> {
    return this.wire.settled();
  }

  private appendMessage(event: Extract<LoopEmitted, { type: 'message.appended' }>): void {
    const input = event.source === 'normal' || event.source === 'notify';
    if (input && this.turn !== undefined && event.message.role === 'user') {
      this.turn.entry ??= event.message;
    }
    if (input || this.turn?.trigger === 'continue') {
      this.writeTurnPrompt(input ? (event.message as UserMessage) : undefined);
    }
    if (event.source === 'llm') {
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
      }, this.writeTime));
    }
    turn.prompted = true;
    turn.recorded = true;
  }

  private unrecordedPromptIds(event: Extract<LoopEmitted, { type: 'turn.ended' }>): readonly string[] | undefined {
    const turn = this.turn;
    if (turn === undefined || turn.recorded || turn.trigger !== 'normal' || !isTurnStartingBlocked(event.outcome)) return undefined;
    return turn.promptIds.slice(0, 1);
  }

  private turnId = 0;
  private lastStopReason: string | undefined;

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
      stopReason: this.lastStopReason,
      requestId: this.commit?.attribution.turnSummary(this.agentId, event.turnId)?.requestId,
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
    const timed = { ...record, time: record['time'] ?? this.writeTime ?? Date.now() };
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

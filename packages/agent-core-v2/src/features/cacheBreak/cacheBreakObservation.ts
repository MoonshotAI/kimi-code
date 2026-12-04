import { createHash } from 'node:crypto';

import { createDecorator } from '#/_base/di/instantiation';
import { Disposable } from '#/_base/di/lifecycle';
import { IAgentLoopService } from '#/agent/loop/loop';
import { llmToolsSnapshotPayload } from '#/agent/loop/llmRequestOps';
import { requestKindForTelemetry, requestSourceOf } from '#/agent/loop/requesterContract';
import { IAgentStateService } from '#/agent/state/agentState';
import type { AgentLLMRequestSource } from '#/agent/usage/usage';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import type { CacheBreakDetectedEvent } from '#/app/telemetry/events';
import { defineState } from '#/state/state';
import type { Message } from '@moonshot-ai/core/llm/message';
import type { LlmRequest, ThinkingEffort } from '@moonshot-ai/core/llm/request';
import type { LlmOutcome } from '@moonshot-ai/core/llm/response';
import { grandTotal, inputTotal, type TokenUsage } from '@moonshot-ai/core/llm/usage';
import type { LoopLlmRunObservation, LoopLlmRunObserver } from '@moonshot-ai/core/loop/index';

const CACHE_BREAK_MIN_DROP_TOKENS = 2000;
const CACHE_BREAK_DROP_RATIO = 0.95;

interface RecordedRequestSnapshot {
  readonly toolsHash: string;
  readonly systemPromptHash: string;
  readonly messageCount: number;
  readonly historyHash: string;
  readonly messages: readonly Message[];
}

interface MeasuredRequest extends Omit<RecordedRequestSnapshot, 'messages'> {
  readonly modelAlias: string;
  readonly contextRevision: number;
  readonly inputTokens: number;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly thinkingEffort: ThinkingEffort;
  readonly requestKind?: string;
  readonly turnId?: number;
  readonly step?: number;
  readonly traceId?: string;
  readonly usage: TokenUsage;
}

interface CacheBreakRunContext {
  readonly modelAlias: string;
  readonly thinkingEffort: ThinkingEffort;
  readonly systemPrompt: string;
  readonly source: AgentLLMRequestSource;
  readonly contextRevision: number;
}

export const llmRequesterLastMeasuredRequestKey = defineState<MeasuredRequest | undefined>(
  'llmRequester.lastMeasuredRequest',
  () => undefined as MeasuredRequest | undefined,
);

export const IAgentCacheBreakObserver = createDecorator<IAgentCacheBreakObserver>('agentCacheBreakObserver');

export interface IAgentCacheBreakObserver {
  readonly _serviceBrand: undefined;
}

export class AgentCacheBreakObserver extends Disposable implements IAgentCacheBreakObserver, LoopLlmRunObserver {
  declare readonly _serviceBrand: undefined;
  private readonly historyRevision: () => number;

  constructor(
    @ITelemetryService private readonly telemetry: ITelemetryService,
    @IAgentStateService private readonly states: IAgentStateService,
    @IAgentLoopService loop: IAgentLoopService,
  ) {
    super();
    this.states.contributeState(llmRequesterLastMeasuredRequestKey);
    this.historyRevision = () => loop.historyRevision();
    this._register(loop.registerLlmObserver(this));
  }

  start(request: LlmRequest): AgentCacheBreakObservation {
    const modelAlias = request.attributes?.modelAlias;
    if (modelAlias === undefined) throw new Error('llm request has no bound model');
    return new AgentCacheBreakObservation(this, {
      modelAlias,
      thinkingEffort: request.model.thinking?.effort ?? 'off',
      systemPrompt: request.profile?.systemPrompt ?? '',
      source: requestSourceOf(request.attributes),
      contextRevision: this.historyRevision(),
    });
  }

  recordAttempt(observation: AgentCacheBreakObservation, attemptRequest: LlmRequest): void {
    const messages = attemptRequest.content.messages.map(({ attributes: _attributes, ...message }) => message);
    observation.snapshot = {
      toolsHash: llmToolsSnapshotPayload(attemptRequest.profile?.tools ?? []).hash,
      systemPromptHash: fingerprint(attemptRequest.profile?.systemPrompt ?? observation.context.systemPrompt),
      messageCount: messages.length,
      historyHash: fingerprint(JSON.stringify(messages)),
      messages,
    };
  }

  completeRequest(
    observation: AgentCacheBreakObservation,
    outcome: Extract<LlmOutcome, { type: 'done' }>,
  ): void {
    const recorded = observation.snapshot;
    const { usage } = outcome;
    if (recorded === undefined || usage === undefined) return;
    const inputTokens = inputTotal(usage);
    if (inputTokens === undefined || inputTokens + usage.output <= 0) return;
    const request = observation.context;
    const measured: MeasuredRequest = {
      modelAlias: request.modelAlias,
      contextRevision: request.contextRevision,
      toolsHash: recorded.toolsHash,
      systemPromptHash: recorded.systemPromptHash,
      messageCount: recorded.messageCount,
      historyHash: recorded.historyHash,
      inputTokens,
      startedAt: observation.startedAt,
      finishedAt: Date.now(),
      thinkingEffort: request.thinkingEffort,
      requestKind: requestKindForTelemetry(request.source),
      turnId: request.source.turnId,
      step: request.source.type === 'turn' ? request.source.step : undefined,
      traceId: outcome.requestId,
      usage,
    };
    this.trackCacheBreak(measured, recorded.messages);
    this.states.set(llmRequesterLastMeasuredRequestKey, measured);
  }

  private trackCacheBreak(curr: MeasuredRequest, messages: readonly Message[]): void {
    const prev = this.states.get(llmRequesterLastMeasuredRequestKey);
    if (prev === undefined || prev.contextRevision !== curr.contextRevision) return;
    const prevRead = prev.usage.inputCacheRead;
    const currRead = curr.usage.inputCacheRead;
    const prevTotal = grandTotal(prev.usage);
    if (prevRead === undefined || currRead === undefined || prevTotal === undefined) return;
    const readDrop = prevRead - currRead;
    const reusableDrop = prevTotal - currRead;
    const readBreak = currRead < prevRead * CACHE_BREAK_DROP_RATIO && readDrop > CACHE_BREAK_MIN_DROP_TOKENS;
    const reuseBreak = currRead < prevTotal * CACHE_BREAK_DROP_RATIO && reusableDrop > CACHE_BREAK_MIN_DROP_TOKENS;
    if (!readBreak && !reuseBreak) return;
    const properties: CacheBreakDetectedEvent = {
      request_kind: curr.requestKind,
      turn_id: curr.turnId,
      step_no: curr.step,
      trace_id: curr.traceId,
      prev_request_kind: prev.requestKind,
      prev_turn_id: prev.turnId,
      prev_step_no: prev.step,
      prev_trace_id: prev.traceId,
      prev_model: prev.modelAlias,
      curr_model: curr.modelAlias,
      prev_effort: prev.thinkingEffort,
      curr_effort: curr.thinkingEffort,
      prev_input_cache_read: prevRead,
      curr_input_cache_read: currRead,
      prev_input_other: prev.usage.inputOther,
      curr_input_other: curr.usage.inputOther,
      prev_output: prev.usage.output,
      curr_output: curr.usage.output,
      prev_input_cache_creation: prev.usage.inputCacheCreation,
      curr_input_cache_creation: curr.usage.inputCacheCreation,
      prev_total_tokens: prevTotal,
      cache_reuse_ratio: currRead / prevTotal,
      cache_read_drop_ratio: prevRead === 0 ? undefined : readDrop / prevRead,
      tools_match: prev.toolsHash === curr.toolsHash,
      system_prompt_match: prev.systemPromptHash === curr.systemPromptHash,
      history_prefix_match: historyPrefixMatches(prev, messages),
      gap_ms: curr.startedAt - prev.finishedAt,
      interval_ms: curr.finishedAt - prev.finishedAt,
    };
    this.telemetry.track2('cache_break_detected', properties);
  }
}

export class AgentCacheBreakObservation implements LoopLlmRunObservation {
  readonly startedAt = Date.now();
  snapshot: RecordedRequestSnapshot | undefined;

  constructor(
    private readonly observer: AgentCacheBreakObserver,
    readonly context: CacheBreakRunContext,
  ) {}

  attempt(request: LlmRequest): void {
    this.observer.recordAttempt(this, request);
  }

  settle(outcome: LlmOutcome): void {
    if (outcome.type === 'done') this.observer.completeRequest(this, outcome);
  }
}

function fingerprint(content: string): string {
  return createHash('sha256').update(content).digest('hex');
}

function historyPrefixMatches(baseline: MeasuredRequest, messages: readonly Message[]): boolean {
  return (
    baseline.messageCount <= messages.length &&
    fingerprint(JSON.stringify(messages.slice(0, baseline.messageCount))) === baseline.historyHash
  );
}

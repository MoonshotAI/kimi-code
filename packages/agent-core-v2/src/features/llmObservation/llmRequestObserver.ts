import { createHash } from 'node:crypto';
import { isManagedKimiCodeBaseUrl } from '@moonshot-ai/kimi-code-oauth';

import { createDecorator } from '#/_base/di/instantiation';
import { ILogService, type LogContext } from '#/_base/log/log';
import { isAbortError } from '#/_base/utils/abort';
import { parseBooleanEnv } from '#/_base/utils/env';
import { retryErrorFields } from '#/_base/utils/retry';
import { apiRequestId } from '#/agent/llm/requestTrace';
import {
  KIMI_CODE_INFINITE_RETRY_ENV,
  agentLLMRequestLogFields,
  requestKindForTelemetry,
  requestSourceOf,
} from '#/agent/llm/requesterContract';
import { llmRequestTraceKey, LlmToolsSnapshot, llmToolsSnapshotPayload } from '#/agent/loop/llmRequestOps';
import { countMediaParts } from '#/agent/loop/mediaPolicy';
import { hasStrictStructureRecovery } from '#/agent/loop/projectionPolicy';
import { WarningIssued } from '#/agent/profile/profileOps';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IAgentStateService } from '#/agent/state/agentState';
import { cacheProbeUsage } from '#/features/usage/agent/cacheProbe';
import type { AgentLLMRequestLogFields, AgentLLMRequestSource } from '#/features/usage/agent/usage';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import type { ApiErrorEvent } from '#/app/telemetry/events';
import { unwrapErrorCause } from '#/errors';
import {
  APIStatusError,
  classifyApiError,
  errorDiagnostics,
  isRetryableGenerateError,
} from '#/features/providerCatalog/catalog/errors';
import { requestModelOf, type RequestModel } from '#/features/providerCatalog/catalog/requester';
import { ISessionRequestAttributionService } from '#/session/requestAttribution/requestAttribution';
import { ISessionUsageService } from '#/features/usage/session/sessionUsage';
import { IEventDispatcher } from '#/state/eventDispatcher';
import { defineState } from '#/state/state';
import type { Message, ToolDescription as Tool } from '@moonshot-ai/core/llm/message';
import type { LlmRunObservation, LlmRunObserver } from '@moonshot-ai/core/llm/policy/observer';
import type { LlmRecoveryRecord } from '@moonshot-ai/core/llm/policy/recovery';
import type { LlmRequest, ThinkingEffort } from '@moonshot-ai/core/llm/request';
import type { LlmOutcome, LlmRunEvent, LlmTiming } from '@moonshot-ai/core/llm/response';
import { inputTotal, usageSourceOf, type TokenUsage } from '@moonshot-ai/core/llm/usage';

export interface ResolvedRequestContext {
  readonly model: RequestModel;
  readonly modelAlias: string;
  readonly thinkingEffort: ThinkingEffort;
  readonly systemPrompt: string;
  readonly usedContextTokens?: number;
  readonly promptCacheProbe: 'compaction' | undefined;
  readonly source: AgentLLMRequestSource;
  readonly logFields: AgentLLMRequestLogFields;
}

interface AttemptObservation {
  previousMediaCount?: number;
  previousMediaRecovery?: LlmRecoveryRecord;
}

interface RequestLogInput {
  readonly systemPrompt: string;
  readonly tools: readonly Tool[];
  readonly messages: readonly Message[];
  readonly fields?: AgentLLMRequestLogFields;
}

type RequestProjection = 'strict' | 'media-degraded' | 'media-stripped' | 'strict-media-degraded' | 'strict-media-stripped';

export const llmRequesterLastConfigLogSignatureKey = defineState<string | undefined>(
  'llmRequester.lastConfigLogSignature',
  () => undefined as string | undefined,
);
export const llmRequesterEmittedThinkingEffortWarningsKey = defineState<Set<string>>(
  'llmRequester.emittedThinkingEffortWarnings',
  () => new Set(),
);

export const IAgentLlmRequestObserver = createDecorator<IAgentLlmRequestObserver>('agentLlmRequestObserver');

export interface IAgentLlmRequestObserver extends LlmRunObserver {
  readonly _serviceBrand: undefined;
}

export class AgentLlmRequestObserver implements IAgentLlmRequestObserver {
  declare readonly _serviceBrand: undefined;

  constructor(
    @ILogService private readonly log: ILogService,
    @ITelemetryService private readonly telemetry: ITelemetryService,
    @IEventDispatcher private readonly dispatcher: IEventDispatcher,
    @ISessionUsageService private readonly usage: ISessionUsageService,
    @IAgentScopeContext private readonly scopeContext: IAgentScopeContext,
    @IAgentStateService private readonly states: IAgentStateService,
    @ISessionRequestAttributionService private readonly attribution: ISessionRequestAttributionService,
    @IBootstrapService private readonly bootstrap: IBootstrapService,
  ) {
    if (!this.states.has(llmRequestTraceKey)) this.states.contributeState(llmRequestTraceKey);
    this.states.contributeState(llmRequesterLastConfigLogSignatureKey);
    this.states.contributeState(llmRequesterEmittedThinkingEffortWarningsKey);
  }

  private get infiniteRetry(): boolean {
    return parseBooleanEnv(this.bootstrap.getEnv(KIMI_CODE_INFINITE_RETRY_ENV)) === true;
  }

  start(request: LlmRequest): AgentLlmRequestObservation {
    const infiniteRetry = this.infiniteRetry;
    const source = requestSourceOf(request.attributes);
    const modelAlias = request.attributes?.modelAlias;
    if (modelAlias === undefined) throw new Error('llm request has no bound model');
    const context: ResolvedRequestContext = {
      model: requestModelOf(request),
      modelAlias,
      thinkingEffort: request.model.thinking?.effort ?? 'off',
      systemPrompt: request.profile?.systemPrompt ?? '',
      usedContextTokens: request.content.usedTokens,
      promptCacheProbe: request.attributes?.promptCacheProbe,
      source,
      logFields: agentLLMRequestLogFields(source),
    };
    this.noteModel(context);
    return new AgentLlmRequestObservation(this, source, context, infiniteRetry);
  }

  setRequestId(source: AgentLLMRequestSource, requestId: string | undefined, active = true): void {
    if (source.type !== 'turn') return;
    this.telemetry.setContext({ request_id: active ? requestId : undefined });
    this.attribution.noteActiveRequest(this.scopeContext.agentId, requestId, active, source);
  }

  noteModel(request: ResolvedRequestContext): void {
    const { source, model } = request;
    if (source.type !== 'turn' || source.step === undefined) return;
    this.attribution.noteModel(this.scopeContext.agentId, source.turnId, source.step, {
      model: model.spec.name, provider: model.protocol, isKfc: isManagedKimiCodeBaseUrl(model.endpoint.baseUrl),
    });
  }

  recordAttempt(
    observation: AgentLlmRequestObservation,
    attemptRequest: LlmRequest,
    appliedRecoveries: readonly LlmRecoveryRecord[],
  ): void {
    const request = observation.requireContext();
    observation.setRequestId(undefined);
    const wireMessages = attemptRequest.content.messages.map(({ attributes: _attributes, ...message }) => message);
    const attemptInput = {
      systemPrompt: attemptRequest.profile?.systemPrompt ?? request.systemPrompt,
      tools: attemptRequest.profile?.tools,
      messages: wireMessages,
    };
    const mediaRecovery = latestMediaRecovery(appliedRecoveries);
    const projection = projectionNameOf(appliedRecoveries, mediaRecovery);
    const fields = projection === undefined ? request.logFields : { ...request.logFields, projection };
    const media = observation.media;
    const currentMediaCount = countMediaParts(attemptInput.messages);
    const mediaPolicyChanged =
      media.previousMediaCount !== undefined && media.previousMediaRecovery !== mediaRecovery;
    const droppedMediaCount = media.previousMediaCount === undefined ? 0 : media.previousMediaCount - currentMediaCount;
    media.previousMediaCount = currentMediaCount;
    media.previousMediaRecovery = mediaRecovery;
    const mediaProjection =
      mediaRecovery === undefined
        ? undefined
        : mediaRecovery.action === 'degraded'
          ? 'media-degraded'
          : 'media-stripped';
    if (mediaPolicyChanged && droppedMediaCount > 0 && mediaProjection !== undefined) {
      try {
        void this.dispatcher.dispatch(
          new WarningIssued({
            agentId: this.scopeContext.agentId,
            code: mediaProjection,
            message:
              mediaProjection === 'media-degraded'
                ? 'Provider rejected the request as too large; older media were dropped and the request was retried.'
                : 'Provider rejected the media in the request; all media were omitted and the request was retried.',
          }),
        );
      } catch {
      }
    }
    this.warnAboutAnthropicThinkingEffort(request);
    const logInput: RequestLogInput = {
      systemPrompt: attemptInput.systemPrompt,
      tools: attemptInput.tools ?? [],
      messages: attemptInput.messages,
      fields,
    };
    const toolsSnapshot = llmToolsSnapshotPayload(logInput.tools);
    if (!this.states.get(llmRequestTraceKey).seenToolsHashes.includes(toolsSnapshot.hash)) {
      void this.dispatcher.dispatch(new LlmToolsSnapshot({
        agentId: this.scopeContext.agentId,
        hash: toolsSnapshot.hash,
        tools: toolsSnapshot.tools,
      }));
    }
    this.logRequest(request, logInput);
  }

  reportEvent(
    observation: AgentLlmRequestObservation,
    event: LlmRunEvent,
    infiniteRetry: boolean,
  ): void {
    const request = observation.requireContext();
    if (event.type === 'llm.delta.request_id') {
      observation.setRequestId(event.requestId);
      return;
    }
    if (event.type === 'llm.delta.response_header') return;
    if (event.type !== 'llm.retry') return;
    if (event.reason === 'backoff') {
      if (infiniteRetry) {
        this.log.warn('llm request failed; retrying indefinitely (KIMI_CODE_INFINITE_RETRY)', {
          model: request.model.spec.name,
          ...request.logFields,
          attempt: event.failedAttempt,
          delayMs: event.delayMs,
          ...retryErrorFields(event.error),
        });
      }
      return;
    }
    if (event.reason !== 'recovery') return;
    if (event.strategy === 'structure') {
      this.log.warn('provider rejected request structure; resending with strict projection', {
        model: request.model.spec.name,
        ...request.logFields,
      });
      this.telemetry.track2('llm_request_projection_fallback', {
        projection: 'strict',
        error_type: event.error.kind,
        model: request.model.id,
        turn_id: request.source.turnId,
      });
      return;
    }
    if (event.strategy !== 'media-degrade') return;
    const degraded = event.action === 'degraded';
    this.log.warn(
      degraded
        ? 'provider rejected request as too large; resending with degraded media'
        : event.error.kind === 'request_too_large'
          ? 'provider rejected request as too large; resending with rejected media stripped'
          : 'provider rejected an image in the request; resending with rejected media stripped',
      {
        model: request.model.spec.name,
        ...request.logFields,
      },
    );
    this.telemetry.track2('llm_request_projection_fallback', {
      projection: degraded ? 'media-degraded' : 'media-stripped',
      error_type: event.error.kind,
      model: request.model.id,
      turn_id: request.source.turnId,
    });
  }

  completeRequest(
    observation: AgentLlmRequestObservation,
    outcome: Extract<LlmOutcome, { type: 'done' }>,
  ): void {
    const request = observation.requireContext();
    observation.setRequestId(outcome.requestId);
    const { usage, timing } = outcome;
    if (request.promptCacheProbe === 'compaction') {
      this.telemetry.track2('prompt_cache_probe', {
        source: 'compaction',
        turn_id: request.source.turnId,
        provider_type: request.model.providerType ?? request.model.protocol,
        protocol: request.model.protocol,
        ...cacheProbeUsage(usageSourceOf(usage) === 'remote' ? usage : undefined),
      });
    }
    void this.usage.record(
      this.scopeContext.agentContext,
      request.modelAlias,
      usage,
      request.source,
      observation.startedAt,
    );
    this.logResponse(request.logFields, usage, timing);
  }

  failRequest(
    observation: AgentLlmRequestObservation,
    error: unknown,
    signal: AbortSignal,
    outcomeRequestId?: string,
  ): void {
    const aborted = isAbortError(error) || signal.aborted;
    const requestId = aborted
      ? undefined
      : (outcomeRequestId ?? apiRequestId(error) ?? observation.currentRequestId);
    if (!aborted) {
      this.logRequestFailure(observation, error);
      this.trackApiError(observation, error, requestId);
    }
    observation.setRequestId(requestId, false);
  }

  private logRequest(request: ResolvedRequestContext, input: RequestLogInput): void {
    const logFields: AgentLLMRequestLogFields = input.fields ?? {};
    const snapshot = llmToolsSnapshotPayload(input.tools);
    const config = {
      provider: request.model.protocol,
      model: request.model.spec.name,
      modelAlias: request.modelAlias,
      thinkingEffort: request.thinkingEffort,
      systemPromptChars: input.systemPrompt.length,
      toolCount: snapshot.tools.length,
    };
    const signature = JSON.stringify({
      ...config,
      systemPromptHash: fingerprint(input.systemPrompt),
      toolsHash: snapshot.hash,
    });
    if (signature !== this.states.get(llmRequesterLastConfigLogSignatureKey)) {
      this.states.set(llmRequesterLastConfigLogSignatureKey, signature);
      this.log.info('llm config', { ...logFields, ...config });
    }

    const partialMessageCount = input.messages.filter(
      (message) => 'partial' in message && message.partial === true,
    ).length;
    const requestFields: LogContext = { ...logFields };
    if (partialMessageCount > 0) requestFields['partialMessageCount'] = partialMessageCount;
    this.log.info('llm request', requestFields);
  }

  private logResponse(
    fields: AgentLLMRequestLogFields | undefined,
    usage: TokenUsage,
    timing: LlmTiming | undefined,
  ): void {
    if (timing === undefined) return;
    const payload: LogContext = {
      ...fields,
      ttftMs: timing.firstTokenLatencyMs,
      streamDurationMs: timing.streamDurationMs,
      outputTokens: usage.output,
    };
    if (timing.requestBuildMs !== undefined) payload['requestBuildMs'] = timing.requestBuildMs;
    if (timing.serverFirstTokenMs !== undefined) payload['serverFirstTokenMs'] = timing.serverFirstTokenMs;
    if (timing.serverDecodeMs !== undefined) payload['serverDecodeMs'] = timing.serverDecodeMs;
    if (timing.clientConsumeMs !== undefined) payload['clientConsumeMs'] = timing.clientConsumeMs;
    if (timing.clientBlockedMs !== undefined) payload['clientBlockedMs'] = timing.clientBlockedMs;
    this.log.info('llm response', payload);
  }

  private logRequestFailure(observation: AgentLlmRequestObservation, error: unknown): void {
    const modelAlias = observation.context?.modelAlias ?? 'unknown';
    this.log.warn('llm request failed', {
      ...agentLLMRequestLogFields(observation.source),
      model: modelAlias,
      ...retryErrorFields(error),
      diagnostics: errorDiagnostics(error),
    });
  }

  private trackApiError(observation: AgentLlmRequestObservation, error: unknown, requestId?: string): void {
    const model = observation.context?.model;
    const modelAlias = observation.context?.modelAlias ?? 'unknown';
    const source = observation.source;
    const classification = classifyApiError(unwrapErrorCause(error));
    const properties: ApiErrorEvent = {
      error_type: classification.kind,
      model: model?.id ?? modelAlias,
      alias: modelAlias,
      provider_type: model?.providerType ?? model?.protocol,
      protocol: model?.protocol,
      retryable: isRetryableGenerateError(error),
      duration_ms: Math.max(0, Date.now() - observation.startedAt),
      turn_id: source.turnId,
      request_kind: requestKindForTelemetry(source),
      request_id: requestId,
    };
    if (source.type === 'turn' && source.step !== undefined) properties['step_no'] = source.step;
    const statusCode = apiStatusCode(error);
    if (statusCode !== undefined) properties['status_code'] = statusCode;
    const currentTurn = this.usage.status(this.scopeContext.agentContext).currentTurn;
    if (currentTurn !== undefined) properties['input_tokens'] = inputTotal(currentTurn);
    this.telemetry.track2('api_error', properties);
  }

  private warnAboutAnthropicThinkingEffort(request: ResolvedRequestContext): void {
    if (request.model.protocol !== 'anthropic') return;
    const effort = request.thinkingEffort;
    if (effort === 'on' || effort === 'off') return;
    const supportEfforts = request.model.spec.thinking?.supportEfforts?.filter((value) => value.length > 0);
    if (supportEfforts === undefined || supportEfforts.length === 0 || supportEfforts.includes(effort)) return;
    const code = 'anthropic-thinking-effort-not-listed';
    const knownEfforts = supportEfforts.join(',');
    const message = `Thinking effort "${effort}" is not listed for model "${request.model.spec.name}" (known: ${supportEfforts.join(', ')}). The configured value will be sent unchanged to the Anthropic-compatible backend.`;
    const key = [code, request.modelAlias, request.model.spec.name, effort, knownEfforts].join('\u0000');
    const emitted = this.states.get(llmRequesterEmittedThinkingEffortWarningsKey);
    if (emitted.has(key)) return;
    emitted.add(key);
    try {
      this.log.warn(message, {
        modelAlias: request.modelAlias,
        model: request.model.spec.name,
        effort,
        knownEfforts,
      });
    } catch {
    }
    try {
      void this.dispatcher.dispatch(
        new WarningIssued({ agentId: this.scopeContext.agentId, code, message }),
      );
    } catch {
    }
  }
}

export class AgentLlmRequestObservation implements LlmRunObservation {
  readonly startedAt = Date.now();
  readonly media: AttemptObservation = {};
  currentRequestId: string | undefined;

  constructor(
    private readonly observer: AgentLlmRequestObserver,
    readonly source: AgentLLMRequestSource,
    readonly context: ResolvedRequestContext,
    private readonly infiniteRetry: boolean,
  ) {
    this.setRequestId(undefined);
  }

  attempt(
    request: LlmRequest,
    info: { readonly appliedRecoveries: readonly LlmRecoveryRecord[] },
  ): void {
    this.observer.recordAttempt(this, request, info.appliedRecoveries);
  }

  event(event: LlmRunEvent): void {
    this.observer.reportEvent(this, event, this.infiniteRetry);
  }

  settle(outcome: LlmOutcome, signal: AbortSignal): void {
    if (outcome.type === 'done') this.observer.completeRequest(this, outcome);
    else if (outcome.type === 'failed') this.observer.failRequest(this, outcome.error, signal, outcome.requestId);
    else this.setRequestId(undefined);
  }

  setRequestId(requestId: string | null | undefined, active = true): void {
    const resolved = requestId ?? undefined;
    this.currentRequestId = resolved;
    this.observer.setRequestId(this.source, resolved, active);
  }

  requireContext(): ResolvedRequestContext {
    return this.context;
  }
}

function latestMediaRecovery(recoveries: readonly LlmRecoveryRecord[]): LlmRecoveryRecord | undefined {
  return recoveries.findLast((recovery) => recovery.strategy === 'media-degrade');
}

function projectionNameOf(
  recoveries: readonly LlmRecoveryRecord[],
  media: LlmRecoveryRecord | undefined,
): RequestProjection | undefined {
  if (hasStrictStructureRecovery(recoveries)) {
    if (media === undefined) return 'strict';
    return media.action === 'degraded' ? 'strict-media-degraded' : 'strict-media-stripped';
  }
  if (media === undefined) return undefined;
  return media.action === 'degraded' ? 'media-degraded' : 'media-stripped';
}

function fingerprint(content: string): string {
  return createHash('sha256').update(content).digest('hex');
}

function apiStatusCode(error: unknown): number | undefined {
  const raw = unwrapErrorCause(error);
  if (raw instanceof APIStatusError) return raw.statusCode;
  if (typeof raw === 'object' && raw !== null) {
    const statusCode = (raw as Record<string, unknown>)['statusCode'];
    if (typeof statusCode === 'number') return statusCode;
    const status = (raw as Record<string, unknown>)['status'];
    if (typeof status === 'number') return status;
  }
  if (typeof error === 'object' && error !== null) {
    const details = (error as Record<string, unknown>)['details'];
    if (typeof details === 'object' && details !== null) {
      const statusCode = (details as Record<string, unknown>)['statusCode'];
      if (typeof statusCode === 'number') return statusCode;
    }
  }
  return undefined;
}

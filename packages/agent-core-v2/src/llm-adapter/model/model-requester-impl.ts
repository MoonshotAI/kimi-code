import * as fs from 'node:fs';
import * as nodePath from 'node:path';
import { performance, type EventLoopUtilization } from 'node:perf_hooks';

import { AsyncEventQueue } from '#/_base/asyncEventQueue';
import { applyCredential } from '#human/credentials/credentials';
import { emptyResponseError } from '#human/llm/empty-response';
import type { LlmErrorMessage } from '#human/llm/errors';
import { NO_FINISH, type FinishInfo } from '#human/llm/finish-reason';
import type {
  ProviderMediaContribution,
  ImageUploadInput,
  VideoUploadInput,
} from '#human/llm/media/upload';
import { createMessageAccumulator, type ImageURLPart, type VideoURLPart } from '#human/llm/message';
import type { LlmModel } from '#human/llm/model';
import type { ProtocolName } from '#human/llm/protocol/base';
import {
  LLM_BODY_TIMEOUT_ENV,
  LLM_HEADERS_TIMEOUT_ENV,
  resolveLlmBodyTimeoutMs,
  resolveLlmHeadersTimeoutMs,
} from '#human/llm/requester/limits';
import {
  type ExtraParams,
  type LlmRequestConfig,
  type LlmRequestContent,
  type LlmRequestEvent,
  type LlmRequester,
} from '#human/llm/requester/requester';
import type { TokenUsage } from '#human/llm/usage';
import { mergeUsagePatch } from '#human/llm/usage';

import {
  APITimeoutError,
  ChatProviderError,
  errorFromLlmMessage,
  ImageUploadUnsupportedError,
  isAbortError,
  llmMessageFromError,
  traceIdFromHeadersRecord,
  VideoUploadUnsupportedError,
} from '../contract/errors';
import {
  fromLlmAssistantMessage,
  toLlmMessage,
  type StreamedMessagePart,
  type Tool,
} from '../contract/message';
import { translateProviderError } from '../protocol/errors';
import type { Model } from './catalog';
import type {
  ModelRequestEvent,
  ModelRequestInput,
  ModelRequestParams,
  ModelRequester,
  ModelRequestTiming,
  SamplingOptions,
} from './model-requester';
import { withSessionHeader } from './session-header';

export interface ResolvedLlmModel {
  readonly requester: LlmRequester;
  readonly protocol: ProtocolName;
  readonly model: LlmModel;
  readonly media?: ProviderMediaContribution;
}

export interface ModelLlmGateway {
  resolve(model: Model): ResolvedLlmModel;
}

interface StreamDecodeStats {
  readonly serverDecodeMs: number;
  readonly clientConsumeMs: number;
  readonly clientBlockedMs?: number;
}

interface DecodeBlockingProbe {
  begin(): void;
  blockedMs(): number | undefined;
}

let eluUsable: boolean | undefined;

function isEluUsable(): boolean {
  eluUsable ??= typeof performance.eventLoopUtilization === 'function';
  return eluUsable;
}

function decodeBlockingProbe(): DecodeBlockingProbe | undefined {
  if (!isEluUsable()) return undefined;
  let begun: EventLoopUtilization = performance.eventLoopUtilization();
  return {
    begin() {
      begun = performance.eventLoopUtilization();
    },
    blockedMs() {
      const { active, idle } = performance.eventLoopUtilization(begun);
      return active > 0 || idle > 0 ? active : undefined;
    },
  };
}

interface StallTimeout {
  readonly signal: (signal: AbortSignal | undefined) => AbortSignal;
  onSent(): void;
  onChunk(): void;
  stop(): void;
  reason(): string | undefined;
}

function readStallBudgets(): { readonly headersMs?: number; readonly bodyMs?: number } {
  try {
    return { headersMs: resolveLlmHeadersTimeoutMs(), bodyMs: resolveLlmBodyTimeoutMs() };
  } catch {
    return {};
  }
}

function createStallTimeout(onStall: (error: APITimeoutError) => void): StallTimeout {
  const { headersMs, bodyMs } = readStallBudgets();
  const enabled = headersMs !== undefined || bodyMs !== undefined;
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stalled: string | undefined;

  const clear = (): void => {
    if (timer === undefined) return;
    clearTimeout(timer);
    timer = undefined;
  };

  const arm = (budgetMs: number | undefined, reason: () => string): void => {
    clear();
    if (budgetMs === undefined || budgetMs <= 0 || stalled !== undefined) return;
    timer = setTimeout(() => {
      timer = undefined;
      stalled = reason();
      const error = new APITimeoutError(stalled);
      onStall(error);
      controller.abort(error);
    }, budgetMs);
    timer.unref?.();
  };

  return {
    signal: (signal) => {
      if (!enabled) return signal ?? controller.signal;
      return signal === undefined
        ? controller.signal
        : AbortSignal.any([signal, controller.signal]);
    },
    onSent: () => {
      arm(
        headersMs,
        () =>
          `The LLM endpoint sent no response headers within ${headersMs} ms (${LLM_HEADERS_TIMEOUT_ENV}).`,
      );
    },
    onChunk: () => {
      arm(
        bodyMs,
        () => `The LLM stream sent no chunk within ${bodyMs} ms (${LLM_BODY_TIMEOUT_ENV}).`,
      );
    },
    stop: clear,
    reason: () => stalled,
  };
}

export class ModelRequesterImpl implements ModelRequester {
  private cached: ResolvedLlmModel | undefined;
  private cachedRequester: LlmRequester | undefined;

  constructor(
    readonly model: Model,
    private readonly gateway: ModelLlmGateway,
  ) {}

  private resolve(): ResolvedLlmModel {
    if (this.cached === undefined) {
      this.cached = this.gateway.resolve(this.model);
    }
    return this.cached;
  }

  private requesterFor(resolved: ResolvedLlmModel): LlmRequester {
    if (this.cachedRequester === undefined) {
      this.cachedRequester = throwToEvent(resolved.requester);
    }
    return this.cachedRequester;
  }

  request(
    input: ModelRequestInput,
    signal?: AbortSignal,
    params?: ModelRequestParams,
  ): AsyncIterable<ModelRequestEvent> {
    const queue = new AsyncEventQueue<ModelRequestEvent>();
    void this.runRequest(input, signal, queue, params).then(
      () => queue.end(),
      (error) => queue.fail(error),
    );
    return queue;
  }

  async uploadVideo(
    input: string | VideoUploadInput,
    options?: { readonly signal?: AbortSignal },
  ): Promise<VideoURLPart> {
    const resolved = this.resolve();
    const uploader = resolved.media?.uploadVideo;
    if (uploader === undefined) {
      throw new VideoUploadUnsupportedError(
        `Model "${this.model.id}" (protocol=${this.model.protocol}) does not support video upload`,
      );
    }
    const video = typeof input === 'string' ? readVideoFile(input) : input;
    const credential = await this.model.credentialProvider?.resolve();
    const model = applyCredential(resolved.model, credential);
    return uploader(video, { model, signal: options?.signal });
  }

  async uploadImage(
    input: ImageUploadInput,
    options?: { readonly signal?: AbortSignal },
  ): Promise<ImageURLPart> {
    const resolved = this.resolve();
    const uploader = resolved.media?.uploadImage;
    if (uploader === undefined) {
      throw new ImageUploadUnsupportedError(
        `Model "${this.model.id}" (protocol=${this.model.protocol}) does not support image upload`,
      );
    }
    const credential = await this.model.credentialProvider?.resolve();
    const model = applyCredential(resolved.model, credential);
    return uploader(input, { model, signal: options?.signal });
  }

  async checkUploadFailed(
    id: string,
    options?: { readonly signal?: AbortSignal },
  ): Promise<boolean> {
    const resolved = this.resolve();
    const checker = resolved.media?.checkUploadFailed;
    if (checker === undefined) return false;
    const credential = await this.model.credentialProvider?.resolve();
    const model = applyCredential(resolved.model, credential);
    return checker(id, { model, signal: options?.signal });
  }

  private async runRequest(
    input: ModelRequestInput,
    signal: AbortSignal | undefined,
    queue: AsyncEventQueue<ModelRequestEvent>,
    params?: ModelRequestParams,
  ): Promise<void> {
    signal?.throwIfAborted();
    const resolved = this.resolve();
    const requester = this.requesterFor(resolved);

    let requestStartedAt = Date.now();
    let requestSentAt: number | undefined;
    let firstChunkAt: number | undefined;
    let streamEndedAt: number | undefined;

    const epochOffset = Date.now() - performance.now();
    let firstTokenAt: number | undefined;
    let lastTokenAt: number | undefined;
    let serverDecodeMs = 0;
    let clientConsumeMs = 0;
    let lastResumeAt = 0;
    const decodeBlocking = decodeBlockingProbe();

    let accumulator = createMessageAccumulator();
    let usage: TokenUsage | undefined;
    let finish: FinishInfo | undefined;
    let messageId: string | undefined;
    let traceId: string | null | undefined;
    let failed: LlmErrorMessage | undefined;

    const baseModel =
      params?.headers === undefined
        ? resolved.model
        : {
            ...resolved.model,
            defaultHeaders: { ...resolved.model.defaultHeaders, ...params.headers },
          };
    const config: LlmRequestConfig = {
      model: baseModel,
      systemPrompt: input.systemPrompt,
      tools: wireTools(input.tools),
      cacheKey: params?.cacheKey,
      thinking:
        params?.thinkingEffort === undefined
          ? undefined
          : { effort: params.thinkingEffort, keep: params.thinkingKeep },
      responseFormat: input.responseFormat,
      maxCompletionTokens: params?.maxCompletionTokens,
      maxContextTokens: params?.maxContextTokens,
      extraParams: samplingExtraParams(resolved.protocol, params?.sampling),
    };
    const content: LlmRequestContent = {
      messages: input.messages.map(toLlmMessage),
      usedContextTokens: params?.usedContextTokens,
    };

    const credential = await this.model.credentialProvider?.resolve();
    const requestModel = applyCredential(
      withSessionHeader(baseModel, params?.sessionId),
      credential,
    );
    const stall = createStallTimeout((error) => {
      queue.fail(error);
    });
    try {
      await requester.generate(
        { ...config, model: requestModel },
        content,
        {
          signal: stall.signal(signal),
          onBufferedPart: () => stall.onChunk(),
          onEvent: (event: LlmRequestEvent) => {
            switch (event.type) {
              case 'llm.sent': {
                stall.onSent();
                const now = Date.now();
                if (requestSentAt !== undefined) {
                  requestStartedAt = now;
                  accumulator = createMessageAccumulator();
                  usage = undefined;
                  finish = undefined;
                  messageId = undefined;
                }
                requestSentAt = now;
                return;
              }
              case 'llm.streaming.headers': {
                stall.onChunk();
                traceId = traceIdFromHeadersRecord(event.headers);
                params?.onTraceId?.(traceId);
                return;
              }
              case 'llm.streaming.part': {
                stall.onChunk();
                const arrivedAt = Date.now();
                if (firstChunkAt === undefined) {
                  firstChunkAt = arrivedAt;
                  decodeBlocking?.begin();
                } else {
                  serverDecodeMs += arrivedAt - lastResumeAt;
                }

                if (carriesOutputTokens(event.part)) {
                  const outputPartAt = epochOffset + performance.now();
                  if (firstTokenAt === undefined) firstTokenAt = outputPartAt;
                  lastTokenAt = outputPartAt;
                }
                accumulator.push(event.part);
                queue.push({ type: 'part', part: event.part });
                lastResumeAt = Date.now();
                clientConsumeMs += lastResumeAt - arrivedAt;
                return;
              }
              case 'llm.streaming.usage': {
                usage = mergeUsagePatch(usage, event.usage);
                return;
              }
              case 'llm.streaming.finish': {
                finish = event.finish;
                return;
              }
              case 'llm.streaming.message_id': {
                messageId = event.messageId;
                return;
              }
              case 'llm.failed.syntax':
              case 'llm.failed.remote': {
                failed = event.error;
                return;
              }
              case 'llm.request.retrying': {
                accumulator = createMessageAccumulator();
                usage = undefined;
                finish = undefined;
                messageId = undefined;
                return;
              }
              case 'llm.done': {
                streamEndedAt = Date.now();
                if (firstChunkAt !== undefined) {
                  serverDecodeMs += streamEndedAt - lastResumeAt;
                }
                return;
              }
            }
          },
        },
      );
    } catch (error) {
      const stallReason = stall.reason();
      if (stallReason !== undefined) throw new APITimeoutError(stallReason);
      throw error;
    } finally {
      stall.stop();
    }

    const stallReason = stall.reason();
    if (stallReason !== undefined) throw new APITimeoutError(stallReason);

    if (failed !== undefined) {
      params?.onAttemptFailure?.({
        usage,
        messageId,
        timing:
          firstChunkAt === undefined
            ? undefined
            : buildStreamTiming(
                requestStartedAt,
                requestSentAt,
                firstChunkAt,
                streamEndedAt ?? Date.now(),
                finalizeDecodeStats(decodeBlocking?.blockedMs(), {
                  serverDecodeMs,
                  clientConsumeMs,
                }),
                { firstTokenAt, lastTokenAt },
              ),
      });
      throw errorFromLlmMessage(failed);
    }

    const emptyError = emptyResponseError(accumulator.finish(), config.model, finish ?? NO_FINISH);
    if (emptyError !== null) {
      throw errorFromLlmMessage(emptyError);
    }

    if (finish === undefined) {
      throw errorFromLlmMessage({
        kind: 'provider',
        message: `The API stream ended without a finish event. Provider: ${config.model.provider}, model: ${config.model.model}`,
        retryable: true,
      });
    }

    if (usage !== undefined) {
      queue.push({ type: 'usage', usage, model: this.model.name });
    }
    queue.push({
      type: 'finish',
      message: fromLlmAssistantMessage(accumulator.finish()),
      providerFinishReason: finish?.finishReason ?? undefined,
      rawFinishReason: finish?.rawFinishReason ?? undefined,
      id: messageId,
      traceId: traceId ?? undefined,
    });
    if (firstChunkAt !== undefined) {
      queue.push({
        type: 'timing',
        ...buildStreamTiming(
          requestStartedAt,
          requestSentAt,
          firstChunkAt,
          streamEndedAt,
          finalizeDecodeStats(decodeBlocking?.blockedMs(), {
            serverDecodeMs,
            clientConsumeMs,
          }),
          { firstTokenAt, lastTokenAt },
        ),
      });
    }
  }
}

export function carriesOutputTokens(part: StreamedMessagePart): boolean {
  return part.type === 'text' || part.type === 'think' || part.type === 'tool_call_part';
}

function finalizeDecodeStats(
  blockedMs: number | undefined,
  raw: StreamDecodeStats,
): StreamDecodeStats {
  if (blockedMs === undefined) return raw;
  return {
    serverDecodeMs: raw.serverDecodeMs,
    clientConsumeMs: raw.clientConsumeMs,
    clientBlockedMs: Math.max(0, Math.round(blockedMs) - raw.clientConsumeMs),
  };
}

function throwToEvent(inner: LlmRequester): LlmRequester {
  return {
    async generate(config, content, control) {
      try {
        await inner.generate(config, content, control);
      } catch (error) {
        if (isAbortError(error)) throw error;
        const message = llmMessageFromError(error);
        if (message === undefined) throw translateProviderError(error);
        control.onEvent?.({ type: 'llm.failed.remote', error: message });
      }
    },
  };
}

function wireTools(tools: readonly Tool[]): readonly Tool[] {
  if (!tools.some((tool) => tool.deferred === true)) return tools;
  return tools.filter((tool) => tool.deferred !== true);
}

function samplingExtraParams(
  protocol: ProtocolName,
  sampling: SamplingOptions | undefined,
): ExtraParams | undefined {
  if (sampling === undefined) return undefined;
  const { temperature, topP } = sampling;
  if (temperature === undefined && topP === undefined) return undefined;
  switch (protocol) {
    case 'openai':
      return { openai: { temperature, top_p: topP } };
    case 'openai_responses':
      return { responses: { temperature, top_p: topP } };
    case 'anthropic':
      return { anthropic: { temperature, top_p: topP } };
    case 'google-genai':
      return { googleGenai: { temperature, topP } };
  }
}

const EXT_TO_MIME: Record<string, string> = {
  mp4: 'video/mp4',
  mpeg: 'video/mpeg',
  mov: 'video/quicktime',
  webm: 'video/webm',
  mkv: 'video/x-matroska',
  avi: 'video/x-msvideo',
  flv: 'video/x-flv',
  '3gp': 'video/3gpp',
};

function readVideoFile(path: string): VideoUploadInput {
  if (!fs.existsSync(path)) {
    throw new ChatProviderError(`Video file not found: ${path}`);
  }
  const filename = nodePath.basename(path);
  const ext = filename.includes('.') ? filename.split('.').pop()!.toLowerCase() : '';
  const mimeType = EXT_TO_MIME[ext];
  if (mimeType === undefined) {
    throw new ChatProviderError(
      `KimiFiles.uploadVideo: file extension does not indicate a video type: ${filename}`,
    );
  }
  const data = fs.readFileSync(path);
  return { data: new Uint8Array(data), mimeType, filename };
}

type MutableModelRequestTiming = {
  -readonly [K in keyof ModelRequestTiming]: ModelRequestTiming[K];
};

export function buildStreamTiming(
  requestStartedAt: number,
  requestSentAt: number | undefined,
  firstChunkAt: number,
  streamEndedAt: number | undefined,
  decodeStats: StreamDecodeStats | undefined,
  outputParts: { firstTokenAt: number | undefined; lastTokenAt: number | undefined } = {
    firstTokenAt: undefined,
    lastTokenAt: undefined,
  },
): ModelRequestTiming {
  const outputEndedAt = streamEndedAt ?? Date.now();
  const timing: MutableModelRequestTiming = {
    firstTokenLatencyMs: Math.max(0, firstChunkAt - requestStartedAt),
    streamDurationMs: Math.max(0, outputEndedAt - firstChunkAt),
  };
  if (outputParts.firstTokenAt !== undefined) {
    timing.llmFirstTokenOffsetMs = outputParts.firstTokenAt;
  }
  if (outputParts.lastTokenAt !== undefined) {
    timing.llmLastTokenOffsetMs = outputParts.lastTokenAt;
  }
  if (outputParts.firstTokenAt !== undefined && outputParts.lastTokenAt !== undefined) {
    timing.llmWindowOnFrameClock = true;
  }
  if (requestSentAt !== undefined) {
    const sentAt = Math.min(Math.max(requestSentAt, requestStartedAt), firstChunkAt);
    timing.requestBuildMs = sentAt - requestStartedAt;
    timing.serverFirstTokenMs = firstChunkAt - sentAt;
  }
  if (decodeStats !== undefined) {
    timing.serverDecodeMs = Math.max(0, decodeStats.serverDecodeMs);
    timing.clientConsumeMs = Math.max(0, decodeStats.clientConsumeMs);
    if (decodeStats.clientBlockedMs !== undefined) {
      timing.clientBlockedMs = Math.max(0, decodeStats.clientBlockedMs);
    }
  }
  return timing;
}

import type { FinishReason } from '#human/llm/finish-reason';
import type { ImageUploadInput, VideoUploadInput } from '#human/llm/media/upload';
import type { ResponseFormat } from '#human/llm/response-format';
import type { ThinkingEffort } from '#human/llm/thinking';
import type { TokenUsage } from '#human/llm/usage';

import type {
  Message,
  StreamedMessagePart,
  Tool,
  ImageURLPart,
  VideoURLPart,
} from '../contract/message';
import type { Model } from './catalog';

export interface SamplingOptions {
  readonly temperature?: number;
  readonly topP?: number;
}

export interface ModelRequestInput {
  readonly systemPrompt: string;
  readonly tools: readonly Tool[];
  readonly messages: readonly Message[];
  readonly responseFormat?: ResponseFormat;
}

export interface ModelRequestTiming {
  readonly firstTokenLatencyMs: number;
  readonly streamDurationMs: number;
  readonly requestBuildMs?: number;
  readonly serverFirstTokenMs?: number;
  readonly serverDecodeMs?: number;
  readonly clientConsumeMs?: number;
  readonly clientBlockedMs?: number;

  readonly llmFirstTokenOffsetMs?: number;
  readonly llmLastTokenOffsetMs?: number;

  readonly llmWindowOnFrameClock?: boolean;
}

export type ModelRequestEvent =
  | { readonly type: 'part'; readonly part: StreamedMessagePart }
  | { readonly type: 'usage'; readonly usage: TokenUsage; readonly model?: string }
  | {
      readonly type: 'finish';
      readonly message: Message;
      readonly providerFinishReason?: FinishReason;
      readonly rawFinishReason?: string;
      readonly id?: string;
      readonly traceId?: string;
    }
  | ({ readonly type: 'timing' } & ModelRequestTiming);

export interface ModelRequestAttemptFailure {
  readonly usage?: TokenUsage;
  readonly messageId?: string;
  readonly timing?: ModelRequestTiming;
}

export interface ModelRequestParams {
  readonly cacheKey?: string;
  readonly sessionId?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly sampling?: SamplingOptions;
  readonly thinkingEffort?: ThinkingEffort;
  readonly thinkingKeep?: string;
  readonly maxCompletionTokens?: number;
  readonly usedContextTokens?: number;
  readonly maxContextTokens?: number;
  readonly onTraceId?: (traceId: string | null) => void;
  readonly onAttemptFailure?: (failure: ModelRequestAttemptFailure) => void;
}

export interface ModelRequester {
  readonly model: Model;

  request(
    input: ModelRequestInput,
    signal?: AbortSignal,
    params?: ModelRequestParams,
  ): AsyncIterable<ModelRequestEvent>;

  uploadVideo?(
    input: string | VideoUploadInput,
    options?: { readonly signal?: AbortSignal },
  ): Promise<VideoURLPart>;

  uploadImage?(
    input: ImageUploadInput,
    options?: { readonly signal?: AbortSignal },
  ): Promise<ImageURLPart>;

  checkUploadFailed?(
    id: string,
    options?: { readonly signal?: AbortSignal },
  ): Promise<boolean>;
}

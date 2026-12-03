/**
 * @deprecated Legacy standalone Kimi provider implementation. The engine
 * (agent-core-v2) uses the trait-composed providers built from the shared
 * kosong contract layer instead; this class is kept for the standalone
 * `createProvider` surface and its tests.
 */
import { randomUUID } from 'node:crypto';

import OpenAI from 'openai';

import { KIMI_OPEN_PLATFORM_API_BASE_GLOBAL } from '@moonshot-ai/runtime-shared';

import { parseTraceId } from '#/errors';
import type { ContentPart, Message, StreamedMessagePart, ToolCall } from '#/message';
import type {
  ChatProvider,
  FinishReason,
  GenerateOptions,
  MaxCompletionTokensOptions,
  ProviderRequestAuth,
  ResponseFormat,
  StreamedMessage,
  ThinkingEffort,
  VideoUploadInput,
} from '#/provider';
import type { Tool } from '#/tool';
import type { TokenUsage } from '#/usage';

import { createSharedFetch } from '../http/undici-agent';
import type { ToolCallIdPolicy } from '../provider';
import {
  convertChatCompletionStreamToolCall,
  type BufferedChatCompletionToolCall,
} from './chat-completions-stream';
import { classifyKimiQuotaError } from './kimi-errors';
import { KimiFiles } from './kimi-files';
import { normalizeKimiToolSchema } from './kimi-schema';
import {
  convertContentPart,
  convertOpenAIError,
  extractUsage,
  isFunctionToolCall,
  normalizeOpenAIFinishReason,
  type OpenAIContentPart,
  type OpenAIToolParam,
  toolToOpenAI,
} from './openai-common';
import { ReasoningKeyDialect, type ReasoningKey } from './reasoning-key';
import {
  mergeRequestHeaders,
  requireProviderApiKey,
  resolveAuthBackedClient,
  AuthClientLRU,
} from './request-auth';
import { normalizeToolCallIdsForProvider, sanitizeToolCallId } from './tool-call-id';
export interface KimiOptions {
  apiKey?: string | undefined;
  baseUrl?: string | undefined;
  model: string;
  stream?: boolean | undefined;
  defaultHeaders?: Record<string, string> | undefined;
  generationKwargs?: GenerationKwargs | undefined;
  clientFactory?: (auth: ProviderRequestAuth) => OpenAI;
}

export interface GenerationKwargs {
  /**
   * Legacy completion-budget alias. The Moonshot Kimi API still accepts
   * `max_tokens`, but for reasoning models it shares the budget with
   * `reasoning_content` and a small value can cause a 200 response with no
   * `content`. Prefer `max_completion_tokens`. When both are set
   * `max_completion_tokens` wins; this provider normalizes by sending only
   * `max_completion_tokens` on the wire.
   */
  max_tokens?: number | undefined;
  max_completion_tokens?: number | undefined;
  temperature?: number | undefined;
  top_p?: number | undefined;
  n?: number | undefined;
  presence_penalty?: number | undefined;
  frequency_penalty?: number | undefined;
  stop?: string | string[] | undefined;
  prompt_cache_key?: string | undefined;
  extra_body?: ExtraBody;
}

export interface ThinkingConfig {
  type?: 'enabled' | 'disabled';
  effort?: string;
  keep?: unknown;
  [key: string]: unknown;
}

export interface ExtraBody {
  thinking?: ThinkingConfig;
  [key: string]: unknown;
}
const KIMI_TOOL_CALL_ID_POLICY: ToolCallIdPolicy = {
  normalize: (id) => sanitizeToolCallId(id, 64),
  maxLength: 64,
};
interface OpenAIMessage {
  role: string;
  content?: string | OpenAIContentPart[] | undefined;
  tool_calls?: OpenAIToolCallOut[] | undefined;
  tool_call_id?: string | undefined;
  name?: string | undefined;
  reasoning_content?: string | undefined;
  reasoning_details?: string | undefined;
  reasoning?: string | undefined;
  /** Message-level tool declarations (`messages[].tools`), see convertMessage. */
  tools?: OpenAIToolParam[] | undefined;
}

interface OpenAIToolCallOut {
  type: string;
  id: string;
  function: { name: string; arguments: string | null };
  extras?: Record<string, unknown> | undefined;
}

function isEffectivelyEmptyContent(parts: ContentPart[]): boolean {
  for (const part of parts) {
    if (part.type !== 'text') return false;
    if (part.text.trim() !== '') return false;
  }
  return true;
}

function convertMessage(
  message: Message,
  preservedThinkingEnabled: boolean,
  reasoningKey: ReasoningKey,
): OpenAIMessage {
  let reasoningContent = '';
  let hasReasoningPart = false;
  const nonThinkParts: ContentPart[] = [];

  for (const part of message.content) {
    if (part.type === 'think') {
      hasReasoningPart = true;
      reasoningContent += part.think;
    } else {
      nonThinkParts.push(part);
    }
  }

  // Build the OpenAI message.
  const result: OpenAIMessage = { role: message.role };
  const hasToolCalls = message.toolCalls.length > 0;
  const shouldOmitContent =
    message.role === 'assistant' && hasToolCalls && isEffectivelyEmptyContent(nonThinkParts);

  if (!shouldOmitContent) {
    // content: serialize to string if single text, array otherwise
    const firstPart = nonThinkParts[0];
    if (nonThinkParts.length === 1 && firstPart?.type === 'text') {
      result.content = firstPart.text;
    } else if (nonThinkParts.length > 0) {
      result.content = nonThinkParts
        .map((p) => convertContentPart(p))
        .filter((p): p is OpenAIContentPart => p !== null);
    }
  }

  if (message.name !== undefined) {
    result.name = message.name;
  }

  if (hasToolCalls) {
    result.tool_calls = message.toolCalls.map((tc) => {
      const mapped: OpenAIToolCallOut = {
        type: tc.type,
        id: tc.id,
        function: { name: tc.name, arguments: tc.arguments },
      };
      if (tc.extras !== undefined) {
        mapped.extras = tc.extras;
      }
      return mapped;
    });
  }

  if (message.toolCallId !== undefined) {
    result.tool_call_id = message.toolCallId;
  }

  if (hasReasoningPart || (preservedThinkingEnabled && message.role === 'assistant')) {
    // Echo thinking back under the dialect the endpoint spoke (detected from
    // inbound responses; defaults to `reasoning_content`). Newer vLLM dropped
    // `reasoning_content` on its request side and only honors `reasoning`.
    result[reasoningKey] = reasoningContent;
  }

  // Message-level tool declarations: a system message carrying `tools` loads
  // those definitions mid-conversation (`messages[].tools` in the Kimi
  // contract; each entry is a full OpenAI-compatible tool param). Reusing
  // convertTool keeps schema normalization and the `$` builtin_function
  // branch identical to the top-level `tools[]` path. Such a message carries
  // no `content` — the empty-content branch above already omits the field.
  if (message.tools !== undefined && message.tools.length > 0) {
    result.tools = message.tools.map((tool) => convertTool(tool));
  }

  return result;
}
function convertTool(tool: Tool): OpenAIToolParam {
  if (tool.name.startsWith('$')) {
    // Kimi builtin functions start with `$`
    return {
      type: 'builtin_function',
      function: { name: tool.name },
    };
  }
  const converted = toolToOpenAI(tool);
  return {
    ...converted,
    function: {
      ...converted.function,
      parameters: normalizeKimiToolSchema(tool.parameters),
    },
  };
}

function responseFormatToOpenAI(format: ResponseFormat): Record<string, unknown> {
  if (format.type === 'json_object') {
    return { type: 'json_object' };
  }
  return {
    type: 'json_schema',
    json_schema: {
      name: format.jsonSchema.name,
      schema: format.jsonSchema.schema,
      strict: format.jsonSchema.strict,
      description: format.jsonSchema.description,
    },
  };
}
/**
 * Extract usage from a streaming chunk. Moonshot may place usage in
 * `choices[0].usage` in addition to the top-level `usage` field.
 */
export function extractUsageFromChunk(
  chunk: Record<string, unknown>,
): Record<string, unknown> | null {
  // Top-level usage
  if (
    chunk['usage'] !== null &&
    chunk['usage'] !== undefined &&
    typeof chunk['usage'] === 'object'
  ) {
    return chunk['usage'] as Record<string, unknown>;
  }
  // choices[0].usage (Moonshot proprietary)
  const choices = chunk['choices'];
  if (!Array.isArray(choices) || choices.length === 0) {
    return null;
  }
  const firstChoice = choices[0] as Record<string, unknown> | undefined;
  if (firstChoice === undefined) {
    return null;
  }
  const choiceUsage = firstChoice['usage'];
  if (choiceUsage !== null && choiceUsage !== undefined && typeof choiceUsage === 'object') {
    return choiceUsage as Record<string, unknown>;
  }
  return null;
}

class KimiStreamedMessage implements StreamedMessage {
  private _id: string | null = null;
  private _usage: TokenUsage | null = null;
  private _finishReason: FinishReason | null = null;
  private _rawFinishReason: string | null = null;
  private readonly _iter: AsyncGenerator<StreamedMessagePart>;

  constructor(
    response: OpenAI.Chat.ChatCompletion | AsyncIterable<OpenAI.Chat.ChatCompletionChunk>,
    isStream: boolean,
    private readonly _traceId: string | null,
    private readonly _reasoningKeyDialect: ReasoningKeyDialect,
  ) {
    if (isStream) {
      this._iter = this._convertStreamResponse(
        response as AsyncIterable<OpenAI.Chat.ChatCompletionChunk>,
      );
    } else {
      this._iter = this._convertNonStreamResponse(response as OpenAI.Chat.ChatCompletion);
    }
  }

  get id(): string | null {
    return this._id;
  }

  get usage(): TokenUsage | null {
    return this._usage;
  }

  get finishReason(): FinishReason | null {
    return this._finishReason;
  }

  get rawFinishReason(): string | null {
    return this._rawFinishReason;
  }

  get traceId(): string | null {
    return this._traceId;
  }

  async *[Symbol.asyncIterator](): AsyncIterator<StreamedMessagePart> {
    yield* this._iter;
  }

  private _captureFinishReason(raw: string | null | undefined): void {
    const normalized = normalizeOpenAIFinishReason(raw);
    this._finishReason = normalized.finishReason;
    this._rawFinishReason = normalized.rawFinishReason;
  }

  private async *_convertNonStreamResponse(
    response: OpenAI.Chat.ChatCompletion,
  ): AsyncGenerator<StreamedMessagePart> {
    this._id = response.id;
    if (response.usage) {
      this._usage = extractUsage(response.usage) ?? null;
    }
    this._captureFinishReason(response.choices[0]?.finish_reason ?? null);

    const message = response.choices[0]?.message;
    if (!message) return;

    // Reasoning dialect: accept any known wire key and remember which one the
    // endpoint used, so the next request echoes thinking back under the same
    // field (newer vLLM renamed `reasoning_content` to `reasoning`).
    const reasoning = this._reasoningKeyDialect.observe(message);
    if (reasoning !== undefined) {
      yield { type: 'think', think: reasoning } satisfies StreamedMessagePart;
    }

    if (message.content) {
      yield { type: 'text', text: message.content } satisfies StreamedMessagePart;
    }

    if (message.tool_calls) {
      for (const toolCall of message.tool_calls) {
        if (!isFunctionToolCall(toolCall)) continue;
        yield {
          type: 'function',
          id: toolCall.id || randomUUID(),
          name: toolCall.function.name,
          arguments: toolCall.function.arguments,
        } satisfies ToolCall;
      }
    }
  }

  private async *_convertStreamResponse(
    response: AsyncIterable<OpenAI.Chat.ChatCompletionChunk>,
  ): AsyncGenerator<StreamedMessagePart> {
    const bufferedToolCalls = new Map<number | string, BufferedChatCompletionToolCall>();

    try {
      for await (const chunk of response) {
        if (chunk.id) {
          this._id = chunk.id;
        }

        // Extract usage from chunk (supports top-level and choices[0].usage)
        const rawChunk = chunk as unknown as Record<string, unknown>;
        const rawUsage = extractUsageFromChunk(rawChunk);
        if (rawUsage) {
          this._usage = extractUsage(rawUsage) ?? null;
        }

        if (!chunk.choices || chunk.choices.length === 0) {
          continue;
        }

        const choice = chunk.choices[0];
        if (!choice) continue;

        // Capture finish_reason whenever the chunk carries one. The Chat
        // Completions API only sets it on the final chunk for a given
        // choice, but defensively re-capturing on every non-null value
        // keeps the latest signal available even if upstream re-emits.
        if (choice.finish_reason !== null && choice.finish_reason !== undefined) {
          this._captureFinishReason(choice.finish_reason);
        }

        const delta = choice.delta;

        // Reasoning dialect: same detection as the non-stream path.
        const reasoning = this._reasoningKeyDialect.observe(delta);
        if (reasoning !== undefined) {
          yield { type: 'think', think: reasoning } satisfies StreamedMessagePart;
        }

        // text content
        if (delta.content) {
          yield { type: 'text', text: delta.content } satisfies StreamedMessagePart;
        }

        // tool calls — preserve `index` on every yielded part so the generate
        // loop can route interleaved argument deltas from parallel tool calls.
        for (const toolCall of delta.tool_calls ?? []) {
          for (const part of convertChatCompletionStreamToolCall(toolCall, bufferedToolCalls)) {
            yield part;
          }
        }
      }
    } catch (error: unknown) {
      throw convertOpenAIError(error, classifyKimiQuotaError);
    }
  }
}
export class KimiChatProvider implements ChatProvider {
  readonly name: string = 'kimi';

  /**
   * See {@link ChatProvider.maxCompletionTokens}. Mirrors the request-time
   * normalization: `max_completion_tokens` wins over the legacy `max_tokens`
   * alias.
   */
  get maxCompletionTokens(): number | undefined {
    return this._generationKwargs.max_completion_tokens ?? this._generationKwargs.max_tokens;
  }

  private _model: string;
  private _stream: boolean;
  private _apiKey: string | undefined;
  private _baseUrl: string;
  private _defaultHeaders: Record<string, string> | undefined;
  private _generationKwargs: GenerationKwargs;
  private _client: OpenAI | undefined;
  private _clientFactory: ((auth: ProviderRequestAuth) => OpenAI) | undefined;
  private readonly _authClientLRU: AuthClientLRU<OpenAI>;
  private _files: KimiFiles | undefined;
  private _reasoningKeyDialect: ReasoningKeyDialect;

  constructor(options: KimiOptions) {
    const apiKey = options.apiKey ?? process.env['KIMI_API_KEY'];
    this._apiKey = apiKey === undefined || apiKey.length === 0 ? undefined : apiKey;
    this._baseUrl =
      options.baseUrl ?? process.env['KIMI_BASE_URL'] ?? KIMI_OPEN_PLATFORM_API_BASE_GLOBAL;
    this._defaultHeaders = options.defaultHeaders;
    this._clientFactory = options.clientFactory;
    this._authClientLRU = new AuthClientLRU<OpenAI>();
    this._model = options.model;
    this._stream = options.stream ?? true;
    this._generationKwargs = { ...options.generationKwargs };
    this._client =
      this._apiKey === undefined
        ? undefined
        : new OpenAI({
            apiKey: this._apiKey,
            baseURL: this._baseUrl,
            defaultHeaders: this._defaultHeaders,
            fetch: createSharedFetch(),
            // The SDK's internal backoff sleep never observes the turn's
            // AbortSignal, so retry is owned by the engine's step-retry layer.
            maxRetries: 0,
          } as ConstructorParameters<typeof OpenAI>[0]);
    this._reasoningKeyDialect = new ReasoningKeyDialect();
  }

  get modelName(): string {
    return this._model;
  }

  /**
   * File upload client for Kimi/Moonshot.
   *
   * Use this to upload videos (and other media in the future) to the file
   * service and receive a content part that can be embedded in chat
   * messages.
   */
  get files(): KimiFiles {
    this._files ??= new KimiFiles({
      apiKey: this._apiKey,
      baseUrl: this._baseUrl,
      defaultHeaders: this._defaultHeaders,
      clientFactory: this._clientFactory,
    });
    return this._files;
  }

  uploadVideo(input: string | VideoUploadInput, options?: GenerateOptions) {
    return this.files.uploadVideo(input, options);
  }

  get thinkingEffort(): ThinkingEffort | null {
    const thinking = this._generationKwargs.extra_body?.thinking;
    if (thinking === undefined) return null;
    if (thinking.type === 'disabled') return 'off';
    // A model that enables thinking without an effort is treated as boolean ("on").
    return thinking.effort ?? 'on';
  }

  get modelParameters(): Record<string, unknown> {
    return {
      model: this._model,
      baseUrl: this._baseUrl,
      ...this._generationKwargs,
    };
  }

  async generate(
    systemPrompt: string,
    tools: Tool[],
    history: Message[],
    options?: GenerateOptions,
  ): Promise<StreamedMessage> {
    const messages: OpenAIMessage[] = [];
    if (systemPrompt) {
      messages.push({ role: 'system', content: systemPrompt });
    }
    const thinking = this._generationKwargs.extra_body?.thinking;
    const preservedThinkingEnabled = thinking?.keep === 'all' && thinking.type !== 'disabled';
    // The kimi provider never pins an explicit reasoning key, so the dialect
    // always resolves to one of the known wire keys.
    const reasoningKey = this._reasoningKeyDialect.outboundKey() as ReasoningKey;
    const normalizedHistory = normalizeToolCallIdsForProvider(history, KIMI_TOOL_CALL_ID_POLICY);
    for (const msg of normalizedHistory) {
      messages.push(convertMessage(msg, preservedThinkingEnabled, reasoningKey));
    }

    const kwargs: Record<string, unknown> = {
      ...this._generationKwargs,
    };

    // Remove undefined values from kwargs
    for (const key of Object.keys(kwargs)) {
      if (kwargs[key] === undefined) {
        delete kwargs[key];
      }
    }

    // Normalize the legacy `max_tokens` alias to Kimi's preferred
    // `max_completion_tokens`. When both are set, `max_completion_tokens`
    // wins (confirmed against the live Moonshot API). When neither is
    // set, send no cap — the upstream loop is responsible for clamping
    // against the current input size and model context window.
    if (kwargs['max_completion_tokens'] === undefined && kwargs['max_tokens'] !== undefined) {
      kwargs['max_completion_tokens'] = kwargs['max_tokens'];
    }
    delete kwargs['max_tokens'];

    const { extra_body: extraBody, ...requestKwargs } = kwargs;

    const createParams: Record<string, unknown> = {
      model: this._model,
      messages,
      stream: this._stream,
      ...requestKwargs,
      ...(extraBody as Record<string, unknown> | undefined),
    };
    if (options?.responseFormat !== undefined) {
      createParams['response_format'] = responseFormatToOpenAI(options.responseFormat);
    }

    if (tools.length > 0) {
      createParams['tools'] = tools.map((t) => convertTool(t));
    }

    if (this._stream) {
      createParams['stream_options'] = { include_usage: true };
    }

    try {
      const client = this._createClient(options?.auth);
      // Use type assertion via unknown because we pass the Moonshot-proprietary
      // `thinking` field (via extra_body) that doesn't exist in the OpenAI type definitions.
      options?.onRequestSent?.();
      // `withResponse()` resolves as soon as the response headers arrive
      // (before the stream body), so the KFC `x-trace-id` header is available
      // even for a stream the caller later cancels mid-flight.
      const { data, response } = await client.chat.completions
        .create(
          createParams as unknown as OpenAI.Chat.ChatCompletionCreateParamsNonStreaming,
          options?.signal ? { signal: options.signal } : undefined,
        )
        .withResponse();
      return new KimiStreamedMessage(
        data as unknown as
          | OpenAI.Chat.ChatCompletion
          | AsyncIterable<OpenAI.Chat.ChatCompletionChunk>,
        this._stream,
        parseTraceId(response.headers),
        this._reasoningKeyDialect,
      );
    } catch (error: unknown) {
      throw convertOpenAIError(error, classifyKimiQuotaError);
    }
  }

  withThinking(effort: ThinkingEffort): KimiChatProvider {
    let thinking: ThinkingConfig;
    if (effort === 'off') {
      thinking = { type: 'disabled' };
    } else {
      thinking = effort === 'on' ? { type: 'enabled' } : { type: 'enabled', effort };
    }
    // Replace extra_body.thinking wholesale so a stale `effort` from a previous
    // withThinking call can never linger on a disabled or non-effort thinking
    // object — but carry over a `keep` set earlier via withExtraBody (the
    // KIMI_MODEL_THINKING_KEEP path applies keep after withThinking and merges
    // on top, so it is unaffected either way).
    const oldExtra = this._generationKwargs.extra_body ?? {};
    const keep = oldExtra.thinking?.keep;
    if (keep !== undefined) {
      thinking = { ...thinking, keep };
    }
    return this._withGenerationKwargs({
      extra_body: { ...oldExtra, thinking },
    });
  }

  withGenerationKwargs(kwargs: GenerationKwargs): KimiChatProvider {
    return this._withGenerationKwargs(kwargs);
  }

  withMaxCompletionTokens(
    maxCompletionTokens: number,
    options?: MaxCompletionTokensOptions,
  ): KimiChatProvider {
    let cap = maxCompletionTokens;
    if (
      options?.usedContextTokens !== undefined &&
      options?.maxContextTokens !== undefined &&
      options.maxContextTokens > 0
    ) {
      cap = Math.min(cap, options.maxContextTokens - options.usedContextTokens);
    }
    return this._withGenerationKwargs({ max_completion_tokens: Math.max(1, cap) });
  }

  withExtraBody(extraBody: ExtraBody): KimiChatProvider {
    const oldExtra = this._generationKwargs.extra_body ?? {};
    const merged: ExtraBody = { ...oldExtra, ...extraBody };
    const oldThinking = oldExtra.thinking;
    const newThinking = extraBody.thinking;
    if (oldThinking !== undefined && newThinking !== undefined) {
      merged.thinking = { ...oldThinking, ...newThinking };
    }
    return this._withGenerationKwargs({ extra_body: merged });
  }

  private _createClient(auth: ProviderRequestAuth | undefined): OpenAI {
    return resolveAuthBackedClient(
      {
        cachedClient: this._client,
        clientFactory: this._clientFactory,
        authClientLRU: this._authClientLRU,
      },
      auth,
      (a) => {
        const defaultHeaders = mergeRequestHeaders(this._defaultHeaders, a?.headers);
        return new OpenAI({
          apiKey: requireProviderApiKey('KimiChatProvider', a, this._apiKey),
          baseURL: this._baseUrl,
          defaultHeaders,
          fetch: createSharedFetch(),
          // Same reason as the constructor-time client: the SDK's internal
          // backoff sleep never observes the turn's AbortSignal.
          maxRetries: 0,
        } as ConstructorParameters<typeof OpenAI>[0]);
      },
    );
  }

  private _withGenerationKwargs(kwargs: GenerationKwargs): KimiChatProvider {
    const clone = this._clone();
    clone._generationKwargs = { ...clone._generationKwargs, ...kwargs };
    return clone;
  }

  private _clone(): KimiChatProvider {
    const clone = Object.assign(
      Object.create(Object.getPrototypeOf(this) as object) as KimiChatProvider,
      this,
    );
    clone._generationKwargs = { ...this._generationKwargs };
    // Do not share the memoized KimiFiles instance with the clone; let it be
    // lazily re-created on first access.
    clone._files = undefined;
    // `_client` is intentionally shared with the original instance. Per-step
    // budget clamping (the `withMaxCompletionTokens` morph path) relies on
    // this clone being cheap. If a future change introduces a retry path that
    // REPLACES `clone._client` with a freshly built client (and closes the old
    // one), the original instance's `_client` would become a dangling
    // reference to a closed socket. Keep `_client` shared and never mutate it
    // after construction; instead build a new KimiChatProvider when a real
    // new client is required.
    // `_reasoningKeyDialect` is shared for the same reason: the dialect
    // learned from a response on any per-step clone must steer the next
    // request's outbound reasoning key.
    return clone;
  }
}

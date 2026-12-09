import type {
  ContentPart,
  Message,
  ToolCall,
  ToolDescription,
} from '@moonshot-ai/core/llm/message';
import type {
  LlmSampling,
  ThinkingRequestOptions,
} from '@moonshot-ai/core/llm/request';
import { mediaUrlOf } from '#/llm/protocol/kit/media';
import { SyntaxRequestFormatError, ThinkingConfigError } from '#/llm/protocol/errors';
import type { NativeModule, PipelineSpec } from '#/llm/protocol/pipeline';
import type { MediaSupport } from '#/llm/protocol/rules/media';
import type { LlmModule } from '#/llm/protocol/protocol';

import type {
  GoogleAIPlanContent,
  GoogleAIPlanExtraParams,
  GoogleAIPlanFunctionTool,
  GoogleAIPlanInputStep,
  GoogleAIPlanOptions,
  GoogleAIPlanRequest,
} from './contract';

const SKIP_THOUGHT_SIGNATURE_VALIDATOR = 'skip_thought_signature_validator';

export interface GoogleAIPlanParams {
  readonly thinkingLevel?: string;
  readonly thinkingSummaries?: string;
  readonly maxOutputTokens?: number;
  readonly temperature?: number;
  readonly topP?: number;
  readonly seed?: number;
  readonly stopSequences?: readonly string[];
}

export type NativeMessage = GoogleAIPlanInputStep;
export type NativeTool = GoogleAIPlanFunctionTool;

function mimeFromUrl(url: string, fallback: string): string {
  let pathname: string;
  try {
    pathname = new URL(url).pathname.toLowerCase();
  } catch {
    return fallback;
  }
  if (pathname.endsWith('.png')) return 'image/png';
  if (pathname.endsWith('.jpg') || pathname.endsWith('.jpeg')) return 'image/jpeg';
  if (pathname.endsWith('.gif')) return 'image/gif';
  if (pathname.endsWith('.webp')) return 'image/webp';
  if (pathname.endsWith('.mp3') || pathname.endsWith('.mpeg')) return 'audio/mpeg';
  if (pathname.endsWith('.wav')) return 'audio/wav';
  if (pathname.endsWith('.ogg')) return 'audio/ogg';
  if (pathname.endsWith('.mp4')) return 'video/mp4';
  if (pathname.endsWith('.pdf')) return 'application/pdf';
  return fallback;
}

function mediaContent(
  type: 'image' | 'audio' | 'video' | 'document',
  url: string,
  fallbackMime: string,
): GoogleAIPlanContent {
  if (url.startsWith('data:')) {
    const comma = url.indexOf(',');
    if (comma >= 0) {
      const meta = url.slice(0, comma);
      const data = url.slice(comma + 1);
      const mime = /^data:([^;]+)/.exec(meta)?.[1] ?? fallbackMime;
      return { type, data, mime_type: mime };
    }
  }
  return { type, uri: url, mime_type: mimeFromUrl(url, fallbackMime) };
}

function contentOfPart(part: ContentPart): GoogleAIPlanContent | undefined {
  switch (part.type) {
    case 'text':
      return { type: 'text', text: part.text };
    case 'image_url':
      return mediaContent('image', mediaUrlOf(part), 'image/jpeg');
    case 'audio_url':
      return mediaContent('audio', mediaUrlOf(part), 'audio/mpeg');
    case 'video_url':
      return mediaContent('video', mediaUrlOf(part), 'video/mp4');
    case 'document_url':
      return mediaContent('document', part.documentUrl.url, part.documentUrl.mimeType);
    case 'think':
      return undefined;
  }
}

function toolCallOf(toolCallId: string, messages: readonly Message[]): ToolCall | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.role !== 'assistant') continue;
    const call = message.toolCalls.findLast((candidate) => candidate.id === toolCallId);
    if (call !== undefined) return call;
  }
  return undefined;
}

function toolCallIdToName(toolCallId: string, messages: readonly Message[]): string {
  const call = toolCallOf(toolCallId, messages);
  if (call !== undefined) return call.name;
  const withoutEntropy = toolCallId.replace(/_[0-9a-f]{8}$/, '');
  const match = /^(.+)_[^_]+$/.exec(withoutEntropy);
  return match?.[1] ?? withoutEntropy;
}

function toolCallRawId(call: ToolCall): string {
  return call.rawId ?? call.id;
}

function toolSignature(call: ToolCall): string | undefined {
  const signature = call.extras?.['thought_signature_b64'];
  return typeof signature === 'string' && signature.length > 0 ? signature : undefined;
}

function hasAnySignature(messages: readonly Message[]): boolean {
  for (const message of messages) {
    if (message.role !== 'assistant') continue;
    if (message.content.some((part) => part.type === 'think' && part.encrypted !== undefined)) {
      return true;
    }
    if (message.toolCalls.some((call) => toolSignature(call) !== undefined)) return true;
  }
  return false;
}

function lowerToolResult(message: Message, messages: readonly Message[]): GoogleAIPlanInputStep[] {
  if (message.role !== 'tool') return [];
  const call = toolCallOf(message.toolCallId, messages);
  const name = call?.name ?? toolCallIdToName(message.toolCallId, messages);
  const content = message.content.flatMap((part) => {
    const lowered = contentOfPart(part);
    return lowered === undefined ? [] : [lowered];
  });
  const result =
    content.length === 0
      ? ''
      : content.length === 1 && content[0]?.type === 'text'
        ? content[0].text
        : content;
  return [
    {
      type: 'function_result',
      call_id: call === undefined ? message.toolCallId : toolCallRawId(call),
      name,
      result,
      ...(message.attributes?.isError === true ? { is_error: true } : {}),
    },
  ];
}

export function lowerMessage(
  message: Message,
  module: LlmModule<GoogleAIPlanOptions>,
): readonly GoogleAIPlanInputStep[] {
  if (message.role === 'tool') {
    return lowerToolResult(message, module.content.messages);
  }
  if (message.role === 'system') {
    const text = message.content
      .filter((part): part is Extract<ContentPart, { type: 'text' }> => part.type === 'text')
      .map((part) => part.text)
      .join('\n');
    return text.length === 0
      ? []
      : [{ type: 'user_input', content: [{ type: 'text', text: `<system>${text}</system>` }] }];
  }
  if (message.role === 'user') {
    const content = message.content.flatMap((part) => {
      const lowered = contentOfPart(part);
      return lowered === undefined ? [] : [lowered];
    });
    return content.length === 0 ? [] : [{ type: 'user_input', content }];
  }

  const steps: GoogleAIPlanInputStep[] = [];
  let output: GoogleAIPlanContent[] = [];
  const flushOutput = (): void => {
    if (output.length === 0) return;
    steps.push({ type: 'model_output', content: output });
    output = [];
  };
  for (const part of message.content) {
    if (part.type === 'text') {
      output.push({ type: 'text', text: part.text });
      continue;
    }
    if (part.type === 'think') {
      flushOutput();
      steps.push({
        type: 'thought',
        ...(part.encrypted === undefined ? {} : { signature: part.encrypted }),
        ...(part.think.length === 0 ? {} : { summary: [{ type: 'text', text: part.think }] }),
      });
      continue;
    }
    const lowered = contentOfPart(part);
    if (lowered !== undefined) output.push(lowered);
  }
  flushOutput();

  const signed = hasAnySignature(module.content.messages);
  for (const call of message.toolCalls) {
    let args: unknown = {};
    if (call.arguments !== null && call.arguments.length > 0) {
      try {
        args = JSON.parse(call.arguments);
      } catch {
        throw new SyntaxRequestFormatError('Tool call arguments must be valid JSON.');
      }
    }
    const signature = toolSignature(call);
    steps.push({
      type: 'function_call',
      id: toolCallRawId(call),
      name: call.name,
      arguments: args,
      ...(signature !== undefined
        ? { signature }
        : signed
          ? {}
          : { signature: SKIP_THOUGHT_SIGNATURE_VALIDATOR }),
    });
  }
  return steps;
}

function supportsExtraHigh(model: string): boolean {
  return model.includes('gemini-4-neon') || model.includes('gemini-4-hydrogen');
}

function thinkingParams(
  thinking: ThinkingRequestOptions | undefined,
  module: LlmModule<GoogleAIPlanOptions>,
): Partial<GoogleAIPlanParams> | undefined {
  if (thinking === undefined) return undefined;
  if (thinking.effort === 'off') {
    throw new ThinkingConfigError(
      'thinking-cannot-disable',
      `Model '${module.model.spec.name}' always reasons and thinking cannot be turned off.`,
    );
  }
  const requested = thinking.effort;
  if (requested === 'minimal') {
    throw new ThinkingConfigError(
      'effort-unsupported',
      `Model '${module.model.spec.name}' does not support the minimal thinking level.`,
    );
  }
  const level =
    requested === 'xhigh' || requested === 'max'
      ? supportsExtraHigh(module.model.spec.name)
        ? 'xhigh'
        : 'high'
      : requested === 'on' || !['low', 'medium', 'high'].includes(requested)
        ? 'high'
        : requested;
  return { thinkingLevel: level, thinkingSummaries: 'auto' };
}

function samplingParams(sampling: LlmSampling): Partial<GoogleAIPlanParams> {
  if (
    sampling.topK !== undefined ||
    sampling.presencePenalty !== undefined ||
    sampling.frequencyPenalty !== undefined
  ) {
    throw new SyntaxRequestFormatError(
      'Google AI plan does not support topK, presencePenalty, or frequencyPenalty.',
    );
  }
  return {
    temperature: sampling.temperature,
    topP: sampling.topP,
    seed: sampling.seed,
    stopSequences: sampling.stop,
  };
}

function responseFormatParams(): GoogleAIPlanParams {
  throw new SyntaxRequestFormatError('Google AI plan does not support response formats yet.');
}

function defaultTool(tool: ToolDescription): GoogleAIPlanFunctionTool {
  return {
    type: 'function',
    name: tool.name,
    description: tool.description,
    parameters: tool.parameters,
  };
}

function generationConfig(
  params: GoogleAIPlanParams,
  extras: GoogleAIPlanExtraParams | undefined,
): GoogleAIPlanRequest['params']['generation_config'] {
  return {
    max_output_tokens: params.maxOutputTokens,
    temperature: params.temperature,
    top_p: params.topP,
    seed: params.seed,
    stop_sequences: params.stopSequences,
    thinking_level: extras?.thinkingLevel ?? params.thinkingLevel,
    thinking_summaries: extras?.thinkingSummaries ?? params.thinkingSummaries,
    tool_choice: 'auto',
  };
}

function flatten(
  native: NativeModule<NativeMessage, NativeTool, GoogleAIPlanParams>,
  module: LlmModule<GoogleAIPlanOptions>,
): GoogleAIPlanRequest {
  const extras = module.options?.extras;
  return {
    params: {
      model: module.model.spec.name,
      input: native.messages,
      stream: true,
      store: extras?.store ?? false,
      system_instruction: native.system,
      tools: native.tools.length === 0 ? undefined : native.tools,
      previous_interaction_id: extras?.previousInteractionId,
      continuation_token: extras?.continuationToken,
      service_tier: extras?.serviceTier,
      generation_config: generationConfig(native.params, extras),
    },
  };
}

export const googleAIPlanMedia: MediaSupport = {
  kinds: {
    image: { mimes: 'any', sources: ['url', 'inline', 'file'], inToolResult: 'native' },
    video: { mimes: 'any', sources: ['url', 'inline', 'file'], inToolResult: 'native' },
    audio: { mimes: 'any', sources: ['url', 'inline', 'file'], inToolResult: 'native' },
  },
};

export const googleAIPlanPipeline: PipelineSpec<
  GoogleAIPlanOptions,
  NativeMessage,
  NativeTool,
  GoogleAIPlanParams,
  GoogleAIPlanRequest
> = {
  legality: {
    sampling: [
      'temperature',
      'topP',
      'topK',
      'seed',
      'stop',
      'presencePenalty',
      'frequencyPenalty',
    ],
    responseFormats: [],
  },
  media: googleAIPlanMedia,
  thinking: (thinking, module) => thinkingParams(thinking, module),
  responseFormat: responseFormatParams,
  maxOutputTokens: (cap: number) => ({ maxOutputTokens: cap }),
  sampling: samplingParams,
  tool: defaultTool,
  message: lowerMessage,
  flatten,
};

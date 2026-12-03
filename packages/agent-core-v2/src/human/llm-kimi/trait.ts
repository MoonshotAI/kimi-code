import { KIMI_OPEN_PLATFORM_API_BASE_GLOBAL } from '@moonshot-ai/runtime-shared';

import { providerImagePolicy } from '#/llm/media/image-formats';
import type { ContentPart, ToolDescription } from '#/llm/message';
import type { LlmModel } from '#/llm/model';
import type { ProtocolEndpoint, ProviderConnection } from '#/llm/protocol/connection';
import { CONTEXT_MANAGEMENT_BETA } from '#/llm/requester/bases/anthropic/contract';
import type { AnthropicTrait } from '#/llm/requester/bases/anthropic/trait';
import type { OpenAIResponsesTrait } from '#/llm/requester/bases/openai-responses/trait';
import type {
  OpenAIWireMessage,
  OpenAIWireToolCall,
} from '#/llm/requester/bases/openai/contract';
import type { OpenAITrait } from '#/llm/requester/bases/openai/trait';

import { normalizeKimiToolSchema } from './schema';

export const KIMI_API_KEY_ENV = 'KIMI_API_KEY';
export const KIMI_BASE_URL_ENV = 'KIMI_BASE_URL';
export const KIMI_DEFAULT_BASE_URL = KIMI_OPEN_PLATFORM_API_BASE_GLOBAL;

const kimiEndpoint: ProtocolEndpoint = {
  apiKeyEnv: KIMI_API_KEY_ENV,
  baseUrlEnv: KIMI_BASE_URL_ENV,
  defaultBaseUrl: KIMI_DEFAULT_BASE_URL,
};

export const kimiConnection: ProviderConnection = {
  endpoint: () => kimiEndpoint,
};

export interface KimiThinkingConfig {
  type?: 'enabled' | 'disabled';
  effort?: string;
  keep?: unknown;
  [key: string]: unknown;
}

function isEffectivelyEmptyContent(parts: readonly ContentPart[]): boolean {
  for (const part of parts) {
    if (part.type !== 'text') {
      return false;
    }
    if (part.text.trim() !== '') {
      return false;
    }
  }
  return true;
}

function convertKimiTool(tool: ToolDescription): Record<string, unknown> {
  if (tool.name.startsWith('$')) {
    return {
      type: 'builtin_function',
      function: { name: tool.name },
    };
  }
  return {
    type: 'function',
    function: {
      name: tool.name,
      description: tool.description,
      parameters: normalizeKimiToolSchema(tool.parameters),
    },
  };
}

const kimiAcceptedImageMimes = (): ReadonlySet<string> => providerImagePolicy('kimi').acceptedMimes;

export function kimiUnsetCompletionTokens(input: {
  readonly model: LlmModel;
  readonly usedContextTokens?: number;
}): number | undefined {
  const window = input.model.maxContextSize;
  if (window === undefined || window <= 0 || input.usedContextTokens === undefined)
    return undefined;
  const remaining = window - input.usedContextTokens;
  return remaining > 0 ? remaining : undefined;
}

export const kimiResponsesTrait: OpenAIResponsesTrait = {
  completionTokensWhenUnset: kimiUnsetCompletionTokens,
};

export const kimiOpenAITrait: OpenAITrait = {
  strictThinkingValidation: true,

  toolMessageConversion: 'keep_parts',

  encodeCacheKey: (key) => ({ prompt_cache_key: key }),

  thinking: (thinking) => {
    const config: KimiThinkingConfig =
      thinking.effort === 'off'
        ? { type: 'disabled' }
        : thinking.effort === 'on'
          ? { type: 'enabled' }
          : { type: 'enabled', effort: thinking.effort };
    if (thinking.keep !== undefined) {
      config.keep = thinking.keep;
    }
    return {
      kwargs: { thinking: config },
      preserveThinking: thinking.keep === 'all' && thinking.effort !== 'off' ? true : undefined,
    };
  },

  encodeMaxCompletionTokens: (maxCompletionTokens) => ({
    max_completion_tokens: Math.min(maxCompletionTokens, 128 * 1024),
  }),

  completionTokensWhenUnset: kimiUnsetCompletionTokens,

  buildParams: (params) => {
    const { extra_body: extraBody, ...rest } = params;
    if (extraBody === undefined || extraBody === null) {
      return params;
    }
    return { ...rest, ...(extraBody as Record<string, unknown>) };
  },

  convertTool: (tool) => convertKimiTool(tool),

  convertMessage: (message, converted) => {
    const record = converted as Partial<OpenAIWireMessage> & Record<string, unknown>;
    if (message.role === 'assistant' && message.toolCalls.length > 0) {
      const nonThinkParts = message.content.filter((part) => part.type !== 'think');
      if (isEffectivelyEmptyContent(nonThinkParts)) {
        delete record['content'];
      }
    }

    if (message.role === 'system' && message.tools !== undefined && message.tools.length > 0) {
      record['tools'] = message.tools.map((tool) => convertKimiTool(tool));
      if (record['content'] === '') {
        delete record['content'];
      }
    }

    const convertedToolCalls = record['tool_calls'];
    if (message.role === 'assistant' && Array.isArray(convertedToolCalls)) {
      message.toolCalls.forEach((toolCall, index) => {
        if (toolCall.extras === undefined) {
          return;
        }
        const out: (OpenAIWireToolCall & { extras?: unknown }) | undefined =
          convertedToolCalls[index];
        if (out !== undefined) {
          out.extras = toolCall.extras;
        }
      });
    }

    return converted;
  },
};

export const kimiAnthropicTrait: AnthropicTrait = {
  acceptedImageMimes: kimiAcceptedImageMimes,

  thinking: (thinking) => {
    if (thinking.effort === 'off') {
      return {
        kwargs: { thinking: { type: 'disabled' }, betaFeatures: [CONTEXT_MANAGEMENT_BETA] },
      };
    }
    return {
      kwargs: {
        thinking: { type: 'enabled' },
        output_config: thinking.effort === 'on' ? undefined : { effort: thinking.effort },
        betaFeatures: [CONTEXT_MANAGEMENT_BETA],
      },
    };
  },
};

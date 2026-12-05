import {
  estimateMessageTokens,
  estimateRequestInputTokens,
  resolveRequestEstimatorProfile,
  type EstimatorProfile,
} from '#/llm/context-usage';
import type { AssistantMessage } from '#/llm/message';
import type { LlmRequest } from '#/llm/request';
import {
  inputTotal,
  type TokenUsage,
  type TokenUsageSource,
} from '#/llm/usage';

const INPUT_TOKEN_KEYS = ['prompt_tokens', 'input_tokens', 'promptTokenCount'] as const;
const OUTPUT_TOKEN_KEYS = ['completion_tokens', 'output_tokens', 'candidatesTokenCount'] as const;

export function completeTokenUsage(
  request: LlmRequest,
  output: AssistantMessage,
  streamed: TokenUsage | undefined,
): TokenUsage {
  const profile = resolveRequestEstimatorProfile(request);
  return completeTokenUsageWithProfile(request, output, streamed, profile);
}

export function completeTokenUsageWithProfile(
  request: LlmRequest,
  output: AssistantMessage,
  streamed: TokenUsage | undefined,
  profile: EstimatorProfile,
): TokenUsage {
  if (streamed !== undefined && hasCompleteRemoteUsage(streamed)) {
    return {
      inputOther: streamed.inputOther,
      output: streamed.output,
      ...(streamed.inputCacheRead === undefined ? {} : { inputCacheRead: streamed.inputCacheRead }),
      inputCacheCreation: streamed.inputCacheCreation ?? 0,
    };
  }

  const estimatedInput = estimateRequestInputTokens(request, profile);
  const estimatedOutput = estimateMessageTokens(output, profile, { keepThinking: true });
  const source = resolvePartialSource(streamed);
  if (streamed === undefined || source === 'estimated') {
    return {
      inputOther: estimatedInput,
      output: estimatedOutput,
      inputCacheCreation: 0,
      source: 'estimated',
    };
  }

  const cacheRead = streamed.inputCacheRead ?? 0;
  const cacheCreation = streamed.inputCacheCreation ?? 0;
  const hasInput = hasRemoteInput(streamed);
  const hasOutput = hasRemoteOutput(streamed);
  return {
    inputOther: hasInput ? streamed.inputOther : Math.max(0, estimatedInput - cacheRead - cacheCreation),
    output: hasOutput ? streamed.output : estimatedOutput,
    ...(streamed.inputCacheRead === undefined ? {} : { inputCacheRead: streamed.inputCacheRead }),
    inputCacheCreation: cacheCreation,
    source: 'partial',
  };
}

function hasCompleteRemoteUsage(usage: TokenUsage): boolean {
  if (!hasRemoteInput(usage) || !hasRemoteOutput(usage)) return false;
  if (inputTotal(usage) > 0 || usage.output > 0) return true;
  return hasNumericKey(usage.raw, INPUT_TOKEN_KEYS) && hasNumericKey(usage.raw, OUTPUT_TOKEN_KEYS);
}

function hasRemoteInput(usage: TokenUsage): boolean {
  if (inputTotal(usage) > 0) return true;
  return hasNumericKey(usage.raw, INPUT_TOKEN_KEYS);
}

function hasRemoteOutput(usage: TokenUsage): boolean {
  if (usage.output > 0) return true;
  return hasNumericKey(usage.raw, OUTPUT_TOKEN_KEYS);
}

function resolvePartialSource(usage: TokenUsage | undefined): Extract<TokenUsageSource, 'partial' | 'estimated'> {
  if (usage === undefined) return 'estimated';
  if (usage.raw !== undefined || hasRemoteInput(usage) || hasRemoteOutput(usage)) return 'partial';
  return 'estimated';
}

function hasNumericKey(raw: Record<string, unknown> | undefined, keys: readonly string[]): boolean {
  if (raw === undefined) return false;
  return keys.some((key) => typeof raw[key] === 'number');
}

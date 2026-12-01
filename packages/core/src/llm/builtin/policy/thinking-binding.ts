import type { LlmRecovery } from '#/llm/policy/recovery';
import { isThinkingPrefixMismatchMessage } from '#/llm/protocol/rules/status';
import type { LlmRequest } from '#/llm/request';

import { anthropicProtocol, type AnthropicOptions } from '../protocol/anthropic/index';
import { resolveThinkingProfile } from '../protocol/anthropic/legalize';

export const THINKING_BINDING_STRATEGY = 'thinking-binding';

function supportsDropBlock(request: LlmRequest): boolean {
  if (request.protocol.name !== 'anthropic' && request.protocol.base !== anthropicProtocol) return false;
  const thinking = request.model.thinking;
  if (thinking === undefined || thinking.effort === 'off') return false;
  return resolveThinkingProfile(request.model.spec).mode === 'adaptive';
}

export function withThinkingDropBlock(request: LlmRequest): LlmRequest {
  if (!supportsDropBlock(request)) return request;
  const options = request.protocol.options as AnthropicOptions | undefined;
  if (options?.thinkingPrefixMismatch === 'drop_block') return request;
  return {
    ...request,
    protocol: {
      ...request.protocol,
      options: { ...options, thinkingPrefixMismatch: 'drop_block' },
    },
  };
}

export function createThinkingBindingRecovery(): LlmRecovery {
  return {
    propose: ({ error, request, appliedRecoveries }) => {
      if (appliedRecoveries.some((entry) => entry.strategy === THINKING_BINDING_STRATEGY)) {
        return undefined;
      }
      if (error.kind !== 'status' && error.kind !== 'provider' && error.kind !== 'syntax') {
        return undefined;
      }
      if (
        'statusCode' in error &&
        error.statusCode !== undefined &&
        error.statusCode !== 400 &&
        error.statusCode !== 422
      ) {
        return undefined;
      }
      if (!isThinkingPrefixMismatchMessage(error.message)) return undefined;
      if (!supportsDropBlock(request)) return undefined;
      return {
        strategy: THINKING_BINDING_STRATEGY,
        action: 'drop_block',
        reuse: { key: THINKING_BINDING_STRATEGY },
        rewrite: withThinkingDropBlock,
      };
    },
  };
}

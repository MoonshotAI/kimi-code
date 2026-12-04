import { calculateContextTokens, estimateUsedContextTokens } from '@moonshot-ai/core/llm/context-usage';
import type { LlmRequest } from '@moonshot-ai/core/llm/request';

export function withCompactionUsageBudget(request: LlmRequest): LlmRequest {
  if (request.attributes?.kind !== 'compaction' || request.attributes.logFields?.['droppedCount'] !== 0) {
    return request;
  }
  const usedTokens = request.content.usedTokens;
  const window = request.model.spec.maxInputSize ?? request.model.spec.maxContextSize;
  if (usedTokens === undefined || !Number.isFinite(usedTokens) ||
    window === undefined || !Number.isFinite(window) || window <= 0) return request;

  const anchor = request.content.messages.findLast((message) =>
    message.role === 'assistant' && message.attributes?.usage !== undefined &&
    (calculateContextTokens(message.attributes.usage) ?? 0) > 0);
  if (anchor === undefined) return request;

  const corrected = estimateUsedContextTokens(request.content.messages, request.profile) + Math.ceil(window * 0.02);
  if (!Number.isFinite(corrected) || corrected >= usedTokens) return request;
  return { ...request, content: { ...request.content, usedTokens: corrected } };
}

import {
  MEDIA_DEGRADE_KEEP_RECENT,
  MEDIA_RECOVERY_ID,
  captureMediaKeys,
  countMediaParts,
  degradeOlderMediaParts,
  stripMediaParts,
  type MediaReplacement,
} from '@moonshot-ai/core/llm/builtin/policy/media-degrade';
import { omitMediaPart } from '@moonshot-ai/core/llm/message';
import type { LlmResolver, LlmResolveControl } from '@moonshot-ai/core/llm/policy/resolver';
import type { LlmRequest } from '@moonshot-ai/core/llm/request';

import { estimateLlmRequestBytes } from '#/agent/contextProjector/requestSize';
import { resolveRequestByteBudget } from '#/agent/llmRequester/configSection';
import type { ILogService } from '#/_base/log/log';
import type { IConfigService } from '#/app/config/config';

export const REQUEST_BUDGET_RESOLVER_ID = 'agent-request-budget';

export interface RequestBudgetResolverDeps {
  readonly config: IConfigService;
  readonly logger: ILogService;
}

const markBudgetOmitted: MediaReplacement = (part) => omitMediaPart(part, 'budget');

function applyRequestBudget(
  request: LlmRequest,
  control: LlmResolveControl,
  config: IConfigService,
  logger: ILogService,
): LlmRequest {
  if (control.appliedRecoveries.some((recovery) => recovery.strategy === MEDIA_RECOVERY_ID)) {
    return request;
  }
  const budgetBytes = resolveRequestByteBudget(config);
  const messages = request.content.messages;
  const estimatedBytes = estimateLlmRequestBytes(messages);
  if (estimatedBytes <= budgetBytes) return request;

  const degraded = degradeOlderMediaParts(messages, MEDIA_DEGRADE_KEEP_RECENT, markBudgetOmitted);
  const degradedBytes = estimateLlmRequestBytes(degraded);
  const degradedFits = degradedBytes <= budgetBytes;
  const evicted = degradedFits
    ? degraded
    : stripMediaParts(messages, captureMediaKeys(messages), markBudgetOmitted);
  if (evicted === messages) {
    logger.warn('estimated request size exceeds the budget; no media left to evict', {
      model: request.model.spec.name,
      budgetBytes,
      estimatedBytes,
    });
    return request;
  }
  logger.warn('estimated request size exceeds the budget; evicting older media before send', {
    model: request.model.spec.name,
    budgetBytes,
    estimatedBytesBefore: estimatedBytes,
    estimatedBytesAfter: estimateLlmRequestBytes(evicted),
    evictedMediaCount: countMediaParts(messages) - countMediaParts(evicted),
    projection: degradedFits ? 'media-degraded' : 'media-stripped',
  });
  return { ...request, content: { ...request.content, messages: evicted } };
}

export function createRequestBudgetResolver({
  config,
  logger,
}: RequestBudgetResolverDeps): LlmResolver {
  return {
    id: REQUEST_BUDGET_RESOLVER_ID,
    resolve: (request, control) =>
      Promise.resolve(applyRequestBudget(request, control, config, logger)),
  };
}

import { createDecorator } from '#/_base/di/instantiation';
import type { Event } from '#/_base/event';
import type { AgentContext } from '#/agent/agentContext/agentContext';
import type { AgentLLMRequestSource, UsageRecordedContext, UsageStatus } from '#/features/usage/agent/usage';
import type { TokenUsage } from '@moonshot-ai/core/llm/usage';

export interface ISessionUsageService {
  readonly _serviceBrand: undefined;

  record(
    agent: AgentContext,
    model: string,
    usage: TokenUsage | undefined,
    source?: AgentLLMRequestSource,
    requestStartedAt?: number,
  ): Promise<void>;
  status(agent: AgentContext): UsageStatus;

  readonly onDidRecord: Event<UsageRecordedContext>;
}

export const ISessionUsageService = createDecorator<ISessionUsageService>('sessionUsageService');

import type { ContentPart } from '@moonshot-ai/core/llm/message';

import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import type { LLMRequestTrace } from '#/agent/loop/requestObservation';
import type { AgentToolResultData } from '#/agent/toolExecutor/toolResult';

export type ToolDedupeOutput = string | ContentPart[];

export type ToolDedupeResult = AgentToolResultData & {
  readonly message?: string | undefined;
};

export const REPEAT_BREAKER_STOP_REASON = 'repeat_breaker';

export interface IAgentToolDedupeService {
  readonly _serviceBrand: undefined;

  settleResult(
    toolCallId: string,
    toolName: string,
    args: unknown,
    result: ToolDedupeResult,
    trace: LLMRequestTrace | undefined,
  ): Promise<ToolDedupeResult>;
}

export const IAgentToolDedupeService: ServiceIdentifier<IAgentToolDedupeService> =
  createDecorator<IAgentToolDedupeService>('agentToolDedupeService');

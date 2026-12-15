import type { ContentPart } from '@moonshot-ai/core/llm/message';

import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import type { LLMRequestTrace } from '#/agent/loop/requestObservation';
import type { ExecutableToolErrorResult, ExecutableToolSuccessResult } from '#/tool/toolContract';

export type ToolDedupeOutput = string | ContentPart[];

export interface ToolDedupeSuccessResult extends ExecutableToolSuccessResult {
  readonly message?: string | undefined;
}

export interface ToolDedupeErrorResult extends ExecutableToolErrorResult {
  readonly message?: string | undefined;
}

export type ToolDedupeResult = ToolDedupeSuccessResult | ToolDedupeErrorResult;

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

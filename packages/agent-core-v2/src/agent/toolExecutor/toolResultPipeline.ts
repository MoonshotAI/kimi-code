import type { AfterExecuteHookContext, ToolResult } from '@moonshot-ai/core/tool/types';
import { createDecorator } from '#/_base/di/instantiation';
import type { IDisposable } from '#/_base/di/lifecycle';
import type { AgentToolContext, AgentToolPreparation } from './toolExecutor';

export type AgentToolResultReplacement = (
  context: AfterExecuteHookContext<unknown, AgentToolContext, AgentToolPreparation>,
  result: ToolResult,
) => ToolResult | undefined;

export interface IAgentToolResultPipelineService extends IDisposable {
  readonly _serviceBrand: undefined;
  registerResultReplacement(replace: AgentToolResultReplacement): IDisposable;
}

export const IAgentToolResultPipelineService =
  createDecorator<IAgentToolResultPipelineService>('agentToolResultPipelineService');

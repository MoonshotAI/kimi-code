import { createDecorator } from '#/_base/di/instantiation';
import type { AgentContext } from '#/agent/agentContext/agentContext';
import type {
  ContextSize,
  TokenCountingRequest,
  TokenCountingStrategy,
} from '../agent/tokenCounting';
import type { MessageTokenEstimateOptions } from '@moonshot-ai/core/llm/context-usage';
import type { Message, ToolDescription as Tool } from '@moonshot-ai/core/llm/message';

export interface ISessionTokenCountingService {
  readonly _serviceBrand: undefined;

  readonly strategy: TokenCountingStrategy;

  get(agent: AgentContext, start?: number, end?: number): ContextSize;
  latestMeasured(agent: AgentContext): number;
  statusSize(agent: AgentContext): number;
  requestSize(request: TokenCountingRequest): number;

  estimateText(text: string): number;
  estimateMessage(message: Message, options?: MessageTokenEstimateOptions): number;
  estimateMessages(messages: readonly Message[], options?: MessageTokenEstimateOptions): number;
  estimateTools(tools: readonly Tool[]): number;
}

export const ISessionTokenCountingService =
  createDecorator<ISessionTokenCountingService>('sessionTokenCountingService');

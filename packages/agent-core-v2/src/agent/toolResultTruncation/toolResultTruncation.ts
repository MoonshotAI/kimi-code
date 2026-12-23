import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import type { AgentToolResultData } from '#/agent/toolExecutor/toolResult';

export interface ToolResultTruncationInput<
  T extends AgentToolResultData = AgentToolResultData,
> {
  readonly toolName: string;
  readonly toolCallId: string;
  readonly result: T;
}

export interface IAgentToolResultTruncationService {
  readonly _serviceBrand: undefined;

  truncateForModel<T extends AgentToolResultData>(
    input: ToolResultTruncationInput<T>,
  ): Promise<T>;

  isSpillFilePath(path: string): boolean;

  isWireJournalPath(path: string): boolean;
}

export const IAgentToolResultTruncationService: ServiceIdentifier<
  IAgentToolResultTruncationService
> = createDecorator<IAgentToolResultTruncationService>('agentToolResultTruncationService');

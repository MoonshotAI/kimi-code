import { createDecorator } from '#/_base/di/instantiation';
import type { ToolDescription as Tool } from '@moonshot-ai/core/llm/message';

export interface IAgentToolActivationService {
  readonly _serviceBrand: undefined;

  activate(): Promise<void>;

  activeToolDescriptions(): readonly Tool[];
}

export const IAgentToolActivationService =
  createDecorator<IAgentToolActivationService>('agentToolActivationService');

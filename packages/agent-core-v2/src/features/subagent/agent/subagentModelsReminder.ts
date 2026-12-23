import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import type { NormalizedSubagentModelEntry } from '#/features/subagent/session/configSection';

export interface SubagentModelsDisclosure {
  readonly rule?: string;
  readonly unavailable?: boolean;
  readonly models: Readonly<Record<string, NormalizedSubagentModelEntry>>;
}

export interface IAgentSubagentModelsReminderService {
  readonly _serviceBrand: undefined;
}

export const IAgentSubagentModelsReminderService: ServiceIdentifier<IAgentSubagentModelsReminderService> =
  createDecorator<IAgentSubagentModelsReminderService>('agentSubagentModelsReminderService');

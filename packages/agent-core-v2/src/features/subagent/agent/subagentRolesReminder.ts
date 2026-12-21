import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';

export interface SubagentRolesDisclosure {
  readonly hash: string;
}

export interface IAgentSubagentRolesReminderService {
  readonly _serviceBrand: undefined;
}

export const IAgentSubagentRolesReminderService: ServiceIdentifier<IAgentSubagentRolesReminderService> =
  createDecorator<IAgentSubagentRolesReminderService>('agentSubagentRolesReminderService');

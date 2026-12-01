import { createDecorator } from '#/_base/di/instantiation';

export interface IAgentInterruptionReminderService {
  readonly _serviceBrand: undefined;
  notifyUserCancellation(turnId: number, reason?: unknown): void;
}

export const IAgentInterruptionReminderService = createDecorator<IAgentInterruptionReminderService>(
  'agentInterruptionReminderService',
);

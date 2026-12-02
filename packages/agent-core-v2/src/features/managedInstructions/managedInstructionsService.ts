import { createDecorator } from '#/_base/di/instantiation';
import { Disposable } from '#/_base/di/lifecycle';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IManagedPolicyService } from '#/app/managedPolicy/managedPolicy';
import { IAgentReminderService } from '#/features/reminder/reminderService';

import { pendingManagedInstructionsReminder } from './managedInstructionsReminder';

const MANAGED_INSTRUCTIONS_CHANGE_VARIANT = 'managed_instructions_change';

export interface IAgentManagedInstructionsService {
  readonly _serviceBrand: undefined;
}

export const IAgentManagedInstructionsService = createDecorator<IAgentManagedInstructionsService>(
  'agentManagedInstructionsService',
);

export class AgentManagedInstructionsService extends Disposable implements IAgentManagedInstructionsService {
  declare readonly _serviceBrand: undefined;

  constructor(
    @IAgentReminderService reminder: IAgentReminderService,
    @IAgentLoopService private readonly loop: IAgentLoopService,
    @IManagedPolicyService private readonly managedPolicy: IManagedPolicyService,
  ) {
    super();
    this._register(
      reminder.register(MANAGED_INSTRUCTIONS_CHANGE_VARIANT, () =>
        pendingManagedInstructionsReminder(
          this.managedPolicy?.instructions ?? '',
          this.loop.data().managedInstructions ?? '',
          this.loop.history(),
        ),
      ),
    );
  }
}

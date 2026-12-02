import { createDecorator } from '#/_base/di/instantiation';
import { Disposable } from '#/_base/di/lifecycle';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IManagedPolicyService } from '#/app/managedPolicy/managedPolicy';
import { IAgentReminderService } from '#/features/reminder/reminderService';
import { systemReminderContent } from '#/features/reminder/systemReminder';
import type { ContextInjectionContext } from '#/features/reminder/types';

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
      reminder.register(MANAGED_INSTRUCTIONS_CHANGE_VARIANT, (context) => this.reconcile(context)),
    );
  }

  private reconcile({ lastInjection }: ContextInjectionContext): string | undefined {
    const current = this.managedPolicy?.instructions ?? '';
    const reminder = managedInstructionsChangeText(current);
    const delivered =
      lastInjection === undefined
        ? (this.loop.data().managedInstructions ?? '') === current
        : systemReminderContent(lastInjection) === reminder.trim();
    return delivered ? undefined : reminder;
  }
}

function managedInstructionsChangeText(instructions: string): string {
  if (instructions.length === 0) {
    return 'The organization-managed policy instructions were withdrawn. Disregard any earlier organization-managed policy instructions, including those in your system prompt.';
  }
  return `The organization-managed policy instructions changed. The instructions below are now in effect and replace any earlier organization-managed policy instructions, including those in your system prompt.\n\n${instructions}`;
}

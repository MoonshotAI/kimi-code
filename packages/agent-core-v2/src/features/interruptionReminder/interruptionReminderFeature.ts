import { Feature } from '#/features/feature';
import { registerFeature } from '#/features/featureRegistry';

import { IAgentInterruptionReminderService } from './interruptionReminder';
import { AgentInterruptionReminderService } from './interruptionReminderService';

export class InterruptionReminderFeature extends Feature {
  static override readonly name = 'interruptionReminder';

  constructor() {
    super();
    this.contributeAgentService(
      IAgentInterruptionReminderService,
      AgentInterruptionReminderService,
    );
  }
}

registerFeature(InterruptionReminderFeature);

import { Feature } from '#/features/feature';
import { registerFeature } from '#/features/featureRegistry';
import {
  AgentManagedInstructionsService,
  IAgentManagedInstructionsService,
} from '#/features/managedInstructions/managedInstructionsService';

export class ManagedInstructionsFeature extends Feature {
  static override readonly name = 'managedInstructions';

  constructor() {
    super();
    this.contributeAgentService(IAgentManagedInstructionsService, AgentManagedInstructionsService);
  }
}

registerFeature(ManagedInstructionsFeature);

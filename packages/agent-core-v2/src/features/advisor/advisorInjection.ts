import { Service } from '#/_base/di/service';
import { IAgentContextMemoryService } from '#/agent/contextMemory/contextMemory';
import type { ContextMessage } from '#/agent/contextMemory/types';
import { IAgentReminderService } from '#/features/reminder/reminderService';

import {
  ADVISOR_INJECTION_VARIANT,
  ADVISOR_SYSTEM_PROMPT_GUIDANCE,
  IAdvisorService,
  type IAdvisorInjection,
} from './advisor';

export class AdvisorInjection extends Service implements IAdvisorInjection {
  declare readonly _serviceBrand: undefined;

  constructor(
    @IAgentReminderService injector: IAgentReminderService,
    @IAdvisorService private readonly advisorService: IAdvisorService,
    @IAgentContextMemoryService private readonly context: IAgentContextMemoryService,
  ) {
    super();
    this._register(
      injector.register(ADVISOR_INJECTION_VARIANT, ({ injectedPositions }) => {
        if (!this.advisorService.isActive()) return;
        if (hasInjectedInActiveSegment(injectedPositions, this.context.get())) return;
        return ADVISOR_SYSTEM_PROMPT_GUIDANCE;
      }),
    );
  }
}

function hasInjectedInActiveSegment(
  injectedPositions: readonly number[],
  history: readonly ContextMessage[],
): boolean {
  const last = injectedPositions.at(-1);
  if (last === undefined) return false;
  return last >= 0 && last < history.length;
}

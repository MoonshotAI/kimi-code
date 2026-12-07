import { Service } from '#/_base/di/service';
import { IAgentContextMemoryService } from '#/agent/contextMemory/contextMemory';
import type { ContextMessage } from '#/agent/contextMemory/types';
import { IAgentStateService } from '#/agent/state/agentState';
import type { IAgentReminderService } from '#/features/reminder/reminderService';
import { IAgentSpecService } from '#/features/spec/spec';

import { specRunKey } from './specRunOps';
import RUN_FULL_REMINDER from './spec-run-full-reminder.md?raw';
import RUN_SPARSE_REMINDER from './spec-run-sparse-reminder.md?raw';

const RUN_DEDUP_MIN_TURNS = 2;
const RUN_FULL_REFRESH_TURNS = 5;
const RUN_INJECTION_VARIANT = 'spec_run';

export class SpecRunInjection extends Service {
  constructor(
    injector: IAgentReminderService,
    @IAgentSpecService private readonly spec: IAgentSpecService,
    @IAgentContextMemoryService private readonly context: IAgentContextMemoryService,
    @IAgentStateService private readonly states: IAgentStateService,
  ) {
    super();
    this._register(
      injector.register(RUN_INJECTION_VARIANT, async ({ lastInjectedAt: injectedAt }) => {
        const run = this.states.get(specRunKey);
        if (run.phase !== 'implementing' && run.phase !== 'verifying') return undefined;
        const data = await this.spec.status();
        if (data === null) return undefined;
        const variant = runReminderVariant(injectedAt, this.context.get());
        const body = variant === 'full' ? RUN_FULL_REMINDER : RUN_SPARSE_REMINDER;
        return `${body}\n\nSpec directory: ${data.dir}`;
      }),
    );
  }
}

function runReminderVariant(
  injectedAt: number | null,
  history: readonly ContextMessage[],
): 'full' | 'sparse' {
  if (injectedAt === null) return 'full';
  let assistantTurnsSince = 0;
  for (let i = injectedAt + 1; i < history.length; i++) {
    const message = history[i];
    if (message === undefined) continue;
    if (message.role === 'assistant') {
      assistantTurnsSince += 1;
      continue;
    }
    if (message.role === 'user' && message.origin?.kind !== 'injection') return 'full';
  }
  if (assistantTurnsSince >= RUN_FULL_REFRESH_TURNS) return 'full';
  if (assistantTurnsSince >= RUN_DEDUP_MIN_TURNS) return 'sparse';
  return 'sparse';
}
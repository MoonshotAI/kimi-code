import { Service } from '#/_base/di/service';
import { IAgentLoopService } from '#/agent/loop/loop';
import type { ContextMessage } from '#/agent/contextMemory/types';
import { IAgentStateService } from '#/agent/state/agentState';
import { IAgentPlanService } from '#/features/plan/plan';
import type { PlanFilePath } from '#/features/plan/plan';
import type { IAgentReminderService } from '#/features/reminder/reminderService';
import { systemReminderContent } from '#/features/reminder/systemReminder';
import { defineState } from '#/state/state';

import PLAN_MODE_EXIT_REMINDER from './plan-mode-exit-reminder.md?raw';
import PLAN_MODE_FULL_REMINDER from './plan-mode-full-reminder.md?raw';
import PLAN_MODE_INLINE_FULL_REMINDER from './plan-mode-inline-full-reminder.md?raw';
import PLAN_MODE_INLINE_REENTRY_REMINDER from './plan-mode-inline-reentry-reminder.md?raw';
import PLAN_MODE_INLINE_SPARSE_REMINDER from './plan-mode-inline-sparse-reminder.md?raw';
import PLAN_MODE_REENTRY_REMINDER from './plan-mode-reentry-reminder.md?raw';
import PLAN_MODE_SPARSE_REMINDER from './plan-mode-sparse-reminder.md?raw';

const PLAN_MODE_DEDUP_MIN_TURNS = 2;
const PLAN_MODE_FULL_REFRESH_TURNS = 5;
const PLAN_MODE_INJECTION_VARIANT = 'plan_mode';
const PLAN_MODE_EXIT = 'exit';

export const planWasActiveKey = defineState<boolean>('plan.wasActive', () => false);

export class PlanModeInjection extends Service {
  constructor(
    injector: IAgentReminderService,
    @IAgentPlanService private readonly plan: IAgentPlanService,
    @IAgentLoopService private readonly context: IAgentLoopService,
    @IAgentStateService private readonly states: IAgentStateService,
  ) {
    super();
    this.states.contributeState(planWasActiveKey);

    this._register(
      injector.register<typeof PLAN_MODE_EXIT>(PLAN_MODE_INJECTION_VARIANT, async ({ lastInjectedAt: injectedAt, lastInjection, lastDisclosure }) => {
        const data = await this.plan.status();
        if (data === null) {
          // A fork or restart keeps the model's instructions but resets the live reentry flag.
          const wasActive = this.states.get(planWasActiveKey);
          if (wasActive) this.states.set(planWasActiveKey, false);
          if (!lastInjection && !wasActive) return undefined;
          if (lastDisclosure === PLAN_MODE_EXIT) return undefined;
          // Older sessions recorded both kinds of reminder without a disclosure.
          if (lastInjection && systemReminderContent(lastInjection)?.startsWith('Plan mode is no longer active.')) return undefined;
          return { content: PLAN_MODE_EXIT_REMINDER, disclosure: PLAN_MODE_EXIT };
        }
        const planFilePath = data.path;
        if (!this.states.get(planWasActiveKey)) {
          this.states.set(planWasActiveKey, true);
          if (data.content.trim().length > 0) {
            return reentryReminder(planFilePath);
          }
          return fullReminder(planFilePath);
        }
        const variant = planModeReminderVariant(injectedAt, this.context.history());
        if (variant === 'full') return fullReminder(planFilePath);
        if (variant === 'sparse') return sparseReminder(planFilePath);
        return undefined;
      }, 'prompt'),
    );
  }
}

type PlanModeReminderVariant = 'full' | 'sparse';

function planModeReminderVariant(
  injectedAt: number | null,
  history: readonly ContextMessage[],
): PlanModeReminderVariant | null {
  if (injectedAt === null) return 'full';
  let assistantTurnsSince = 0;
  for (let i = injectedAt + 1; i < history.length; i++) {
    const message = history[i];
    if (message === undefined) continue;
    if (message.role === 'assistant') {
      assistantTurnsSince += 1;
      continue;
    }
    if (message.role === 'user' && message.origin?.kind !== 'injection') {
      return 'full';
    }
  }
  if (assistantTurnsSince >= PLAN_MODE_FULL_REFRESH_TURNS) return 'full';
  if (assistantTurnsSince >= PLAN_MODE_DEDUP_MIN_TURNS) return 'sparse';
  return null;
}

function withPlanFileFooter(body: string, planFilePath: PlanFilePath): string {
  if (planFilePath === null || planFilePath.length === 0) return body;
  return `${body}\n\nPlan file: ${planFilePath}`;
}

function fullReminder(planFilePath: PlanFilePath): string {
  if (planFilePath === null || planFilePath.length === 0) {
    return PLAN_MODE_INLINE_FULL_REMINDER;
  }
  return withPlanFileFooter(PLAN_MODE_FULL_REMINDER, planFilePath);
}

function sparseReminder(planFilePath: PlanFilePath): string {
  if (planFilePath === null || planFilePath.length === 0) {
    return PLAN_MODE_INLINE_SPARSE_REMINDER;
  }
  return withPlanFileFooter(PLAN_MODE_SPARSE_REMINDER, planFilePath);
}

function reentryReminder(planFilePath: PlanFilePath): string {
  if (planFilePath === null || planFilePath.length === 0) {
    return PLAN_MODE_INLINE_REENTRY_REMINDER;
  }
  return withPlanFileFooter(PLAN_MODE_REENTRY_REMINDER, planFilePath);
}

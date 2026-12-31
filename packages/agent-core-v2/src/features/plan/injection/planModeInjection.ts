import { Service } from '#/_base/di/service';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentStateService } from '#/agent/state/agentState';
import { IAgentPlanService } from '#/features/plan/plan';
import type { PlanFilePath } from '#/features/plan/plan';
import { stateReminderVariant } from '#/features/reminder/folds';
import type { IAgentReminderService } from '#/features/reminder/reminderService';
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
      injector.register(PLAN_MODE_INJECTION_VARIANT, async ({ lastInjectedAt: injectedAt }) => {
        const data = await this.plan.status();
        if (data === null) {
          if (!this.states.get(planWasActiveKey)) return undefined;
          this.states.set(planWasActiveKey, false);
          return PLAN_MODE_EXIT_REMINDER;
        }
        const planFilePath = data.path;
        if (!this.states.get(planWasActiveKey)) {
          this.states.set(planWasActiveKey, true);
          if (data.content.trim().length > 0) {
            return reentryReminder(planFilePath);
          }
          return fullReminder(planFilePath);
        }
        const variant = stateReminderVariant(injectedAt, this.context.messages(), {
          fullRefreshTurns: PLAN_MODE_FULL_REFRESH_TURNS,
          dedupMinTurns: PLAN_MODE_DEDUP_MIN_TURNS,
          refreshOnEarlyUser: true,
        });
        if (variant === 'full') return fullReminder(planFilePath);
        if (variant === 'sparse') return sparseReminder(planFilePath);
        return undefined;
      }),
    );
  }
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

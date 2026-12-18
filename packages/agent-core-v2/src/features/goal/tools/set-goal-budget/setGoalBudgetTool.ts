import type { ToolExecuteContext, ToolPrepareContext, ToolPreparation, ToolReturn } from '@moonshot-ai/core/tool/types';
import type { AgentToolContext, AgentToolFields } from '#/agent/toolExecutor/toolExecutor';
import { textToolReturn, type AgentToolPrepared } from '#/agent/toolExecutor/toolPrepared';
import { toInputJsonSchema } from '#/tool/input-schema';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { GOAL_MAIN_AGENT_ONLY, mainAgentOnlyPreparation } from '#/agent/tools/mainAgentOnly';

import { IAgentGoalService } from '#/features/goal/goalService';
import type { GoalBudgetLimits } from '#/features/goal/types';

import DESCRIPTION from './set-goal-budget.md?raw';
import {
  SetGoalBudgetToolInputSchema,
  ISetGoalBudgetTool,
  type SetGoalBudgetToolInput,
} from './set-goal-budget';

const MIN_REASONABLE_TIME_BUDGET_MS = 1_000;

export interface SetGoalBudgetPrepared extends AgentToolPrepared {
  readonly normalizedArgs: SetGoalBudgetToolInput;
  readonly budget: GoalBudgetLimits | null;
  readonly goalId: string | undefined;
}

export class SetGoalBudgetTool implements ISetGoalBudgetTool {
  declare readonly _serviceBrand: undefined;
  readonly name = 'SetGoalBudget' as const;
  readonly description: string = DESCRIPTION;
  readonly parameters: Record<string, unknown> = toInputJsonSchema(SetGoalBudgetToolInputSchema);

  constructor(
    @IAgentGoalService private readonly goal: IAgentGoalService,
    @IAgentScopeContext private readonly scopeContext: IAgentScopeContext,
  ) {}

  prepare({ args }: ToolPrepareContext<SetGoalBudgetToolInput>): ToolPreparation<SetGoalBudgetPrepared> {
    const normalizedArgs = normalizeBudgetInput(args);
    const budget = budgetLimitsFromInput(normalizedArgs);
    const goalId = this.goal.getGoal().goal?.goalId;
    const denied = mainAgentOnlyPreparation(this.scopeContext, GOAL_MAIN_AGENT_ONLY, {
      approvalRule: this.name,
      normalizedArgs,
      budget,
      goalId,
    });
    if (denied !== undefined) return denied;
    return {
      type: 'execute',
      prepared: {
        description: `Setting goal budget: ${formatBudget(
          normalizedArgs.value,
          normalizedArgs.unit,
        )}`,
        approvalRule: this.name,
        normalizedArgs,
        budget,
        goalId,
      },
    };
  }

  async execute({
    prepared,
    context,
  }: ToolExecuteContext<SetGoalBudgetToolInput, AgentToolContext, AgentToolFields, SetGoalBudgetPrepared>): Promise<ToolReturn> {
    const { normalizedArgs, budget, goalId } = prepared;
    const formatted = formatBudget(normalizedArgs.value, normalizedArgs.unit);
    const currentGoal = this.goal.getGoal().goal;
    if (currentGoal === null) {
      return textToolReturn('Goal budget not set: no current goal.');
    }
    if (
      currentGoal.goalId !== goalId &&
      !this.goal.isGoalToolTarget(context.turnId, currentGoal.goalId)
    ) {
      return textToolReturn('Goal budget not set: the current goal changed.');
    }
    if (budget === null) {
      return textToolReturn(
        `Goal budget not set: ${formatted} is not a reasonable goal budget.`,
      );
    }
    const snapshot = await this.goal.setBudgetLimits({ budgetLimits: budget }, 'model');
    if (snapshot.budget.overBudget) {
      return textToolReturn(
        `Goal budget set: ${formatted}. The goal has already reached this budget and will stop now.`,
      );
    }
    return textToolReturn(`Goal budget set: ${formatted}.`);
  }
}

function normalizeBudgetInput(input: SetGoalBudgetToolInput): SetGoalBudgetToolInput {
  switch (input.unit) {
    case 'turns':
    case 'tokens':
      return { ...input, value: Math.max(1, Math.round(input.value)) };
    case 'milliseconds':
    case 'seconds':
    case 'minutes':
    case 'hours':
      return input;
  }
}

function budgetLimitsFromInput(input: SetGoalBudgetToolInput): GoalBudgetLimits | null {
  switch (input.unit) {
    case 'turns':
      return { turnBudget: input.value };
    case 'tokens':
      return { tokenBudget: input.value };
    case 'milliseconds':
    case 'seconds':
    case 'minutes':
    case 'hours': {
      const wallClockBudgetMs = Math.round(toMilliseconds(input.value, input.unit));
      if (
        wallClockBudgetMs < MIN_REASONABLE_TIME_BUDGET_MS ||
        !Number.isFinite(wallClockBudgetMs)
      ) {
        return null;
      }
      return { wallClockBudgetMs };
    }
  }
}

function toMilliseconds(
  value: number,
  unit: Extract<SetGoalBudgetToolInput['unit'], 'milliseconds' | 'seconds' | 'minutes' | 'hours'>,
): number {
  switch (unit) {
    case 'milliseconds':
      return value;
    case 'seconds':
      return value * 1000;
    case 'minutes':
      return value * 60 * 1000;
    case 'hours':
      return value * 60 * 60 * 1000;
  }
}

function formatBudget(value: number, unit: SetGoalBudgetToolInput['unit']): string {
  const singular = unit.endsWith('s') ? unit.slice(0, -1) : unit;
  return `${String(value)} ${value === 1 ? singular : unit}`;
}

import type { ToolExecuteContext, ToolPrepareContext, ToolPreparation, ToolReturn } from '@moonshot-ai/core/tool/types';
import { BugIndicatingError } from '#/errors';
import type { AgentToolContext, AgentToolFields } from '#/agent/toolExecutor/toolExecutor';
import {
  failedToolReturn,
  syntheticToolFailure,
  textToolReturn,
  type AgentToolPrepared,
} from '#/agent/toolExecutor/toolPrepared';
import { toInputJsonSchema } from '#/tool/input-schema';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { GOAL_MAIN_AGENT_ONLY, mainAgentOnlyPreparation } from '#/agent/tools/mainAgentOnly';

import { GOAL_OBJECTIVE_EDITED_TOOL_RESULT, IAgentGoalService } from '#/features/goal/goalService';
import {
  buildGoalBlockedReasonPrompt,
  buildGoalCompletionSummaryPrompt,
} from '#/features/goal/tools/outcome-prompts';

import DESCRIPTION from './update-goal.md?raw';
import {
  UpdateGoalToolInputSchema,
  IUpdateGoalTool,
  type UpdateGoalToolInput,
} from './update-goal';

const INVALID_STATUS_MESSAGE = 'Invalid goal status. Use `active`, `complete`, or `blocked`.';

export interface UpdateGoalPrepared extends AgentToolPrepared {
  readonly status: UpdateGoalToolInput['status'] | null;
  readonly goalId: string | undefined;
}

export class UpdateGoalTool implements IUpdateGoalTool {
  declare readonly _serviceBrand: undefined;
  readonly name = 'UpdateGoal' as const;
  readonly description: string = DESCRIPTION;
  readonly parameters: Record<string, unknown> = toInputJsonSchema(UpdateGoalToolInputSchema);

  constructor(
    @IAgentGoalService private readonly goal: IAgentGoalService,
    @IAgentScopeContext private readonly scopeContext: IAgentScopeContext,
  ) {}

  prepare({ args }: ToolPrepareContext<UpdateGoalToolInput>): ToolPreparation<UpdateGoalPrepared> {
    const base: UpdateGoalPrepared = {
      approvalRule: this.name,
      status: null,
      goalId: this.goal.getGoal().goal?.goalId,
    };
    const denied = mainAgentOnlyPreparation(this.scopeContext, GOAL_MAIN_AGENT_ONLY, base);
    if (denied !== undefined) return denied;
    if (!isUpdateGoalStatus(args.status)) {
      return syntheticToolFailure(INVALID_STATUS_MESSAGE, base);
    }

    const status = args.status;
    return {
      type: 'execute',
      prepared: {
        ...base,
        description: `Setting goal status: ${status}`,
        status,
      },
    };
  }

  async execute({
    prepared,
    context,
  }: ToolExecuteContext<UpdateGoalToolInput, AgentToolContext, AgentToolFields, UpdateGoalPrepared>): Promise<ToolReturn> {
    const { status, goalId } = prepared;
    if (status === null) throw new BugIndicatingError('UpdateGoal execution requires a validated status');
    const { turnId } = context;
    const goalAtExecution = this.goal.getGoal().goal;
    if (goalAtExecution === null || (goalId === undefined && status === 'active')) {
      return textToolReturn(missingGoalOutput(status));
    }
    if (
      goalAtExecution.goalId !== goalId &&
      !this.goal.isGoalToolTarget(turnId, goalAtExecution.goalId)
    ) {
      return textToolReturn(changedGoalOutput(status));
    }
    if (status === 'active') {
      await this.goal.resumeGoal({}, 'model');
      return textToolReturn('Goal resumed.');
    }
    if (this.goal.isObjectiveEditedSinceTurnStart(turnId)) {
      return textToolReturn(GOAL_OBJECTIVE_EDITED_TOOL_RESULT);
    }
    if (status === 'complete') {
      const completed = await this.goal.markComplete({}, 'model');
      if (completed === null) {
        return textToolReturn('Goal not completed: no active goal.');
      }
      return textToolReturn(buildGoalCompletionSummaryPrompt(completed), { stopTurn: true });
    }
    if (status === 'blocked') {
      const blocked = await this.goal.markBlocked({}, 'model');
      if (blocked === null) {
        return textToolReturn('Goal not blocked: no active goal.');
      }
      return textToolReturn(buildGoalBlockedReasonPrompt(blocked), { stopTurn: true });
    }
    return failedToolReturn(INVALID_STATUS_MESSAGE);
  }
}

function isUpdateGoalStatus(status: unknown): status is UpdateGoalToolInput['status'] {
  return status === 'active' || status === 'complete' || status === 'blocked';
}

function missingGoalOutput(status: UpdateGoalToolInput['status']): string {
  if (status === 'active') return 'Goal not resumed: no current goal.';
  if (status === 'complete') return 'Goal not completed: no active goal.';
  return 'Goal not blocked: no active goal.';
}

function changedGoalOutput(status: UpdateGoalToolInput['status']): string {
  if (status === 'active') return 'Goal not resumed: the current goal changed.';
  if (status === 'complete') return 'Goal not completed: the current goal changed.';
  return 'Goal not blocked: the current goal changed.';
}

import type { ToolExecuteContext, ToolPrepareContext, ToolPreparation, ToolReturn } from '@moonshot-ai/core/tool/types';
import type { AgentToolContext, AgentToolFields } from '#/agent/toolExecutor/toolExecutor';
import { textToolReturn, type AgentToolPrepared } from '#/agent/toolExecutor/toolPrepared';
import type { ToolInputDisplay } from '#/tool/toolInputDisplay';

import { toInputJsonSchema } from '#/tool/input-schema';
import { IAgentPermissionModeService } from '#/features/permission/agent/permissionMode/permissionMode';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { GOAL_MAIN_AGENT_ONLY, mainAgentOnlyPreparation } from '#/agent/tools/mainAgentOnly';

import { IAgentGoalService } from '#/features/goal/goalService';
import { goalForModel } from '#/features/goal/tools/serialize';

import DESCRIPTION from './create-goal.md?raw';
import {
  CreateGoalToolInputSchema,
  ICreateGoalTool,
  type CreateGoalToolInput,
} from './create-goal';

export interface CreateGoalPrepared extends AgentToolPrepared {
  readonly goalId: string | undefined;
}

export class CreateGoalTool implements ICreateGoalTool {
  declare readonly _serviceBrand: undefined;
  readonly name = 'CreateGoal' as const;
  readonly description: string = DESCRIPTION;
  readonly parameters: Record<string, unknown> = toInputJsonSchema(CreateGoalToolInputSchema);

  constructor(
    @IAgentGoalService private readonly goal: IAgentGoalService,
    @IAgentScopeContext private readonly scopeContext: IAgentScopeContext,
    @IAgentPermissionModeService private readonly permissionMode: IAgentPermissionModeService,
  ) {}

  prepare({ args }: ToolPrepareContext<CreateGoalToolInput>): ToolPreparation<CreateGoalPrepared> {
    const goalId = this.goal.getGoal().goal?.goalId;
    const denied = mainAgentOnlyPreparation(this.scopeContext, GOAL_MAIN_AGENT_ONLY, {
      approvalRule: this.name,
      goalId,
    });
    if (denied !== undefined) return denied;
    return {
      type: 'execute',
      prepared: {
        description: 'Creating a goal',
        display: this.resolveGoalStartDisplay(args),
        approvalRule: this.name,
        goalId,
      },
    };
  }

  async execute({
    args,
    prepared,
    context,
  }: ToolExecuteContext<CreateGoalToolInput, AgentToolContext, AgentToolFields, CreateGoalPrepared>): Promise<ToolReturn> {
    const currentGoal = this.goal.getGoal().goal;
    if (
      currentGoal?.goalId !== prepared.goalId &&
      (currentGoal === null || !this.goal.isGoalToolTarget(context.turnId, currentGoal.goalId))
    ) {
      return textToolReturn('Goal not created: the current goal changed.');
    }
    const snapshot = await this.goal.createGoal(
      {
        objective: args.objective,
        completionCriterion: args.completionCriterion,
        replace: args.replace,
      },
      'model',
    );
    return textToolReturn(JSON.stringify({ goal: goalForModel(snapshot) }, null, 2));
  }

  private resolveGoalStartDisplay(args: CreateGoalToolInput): ToolInputDisplay | undefined {
    const mode = this.permissionMode.mode;
    if (mode === 'auto') return undefined;
    return {
      kind: 'goal_start',
      objective: args.objective,
      completionCriterion: args.completionCriterion,
      mode,
    };
  }
}

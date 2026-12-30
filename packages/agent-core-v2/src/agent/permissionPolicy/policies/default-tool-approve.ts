import type {
  PermissionPolicy,
  PermissionPolicyContext,
  PermissionPolicyResult,
} from '#/agent/permissionPolicy/types';

export const DEFAULT_APPROVE_TOOLS: ReadonlySet<string> = new Set([
  'Read',
  'Grep',
  'Glob',
  'ReadMediaFile',
  'SetTodoList',
  'TodoList',
  'TaskList',
  'TaskOutput',
  'WaitFor',
  'CronList',
  'WebSearch',
  'FetchURL',
  'Agent',
  'AgentSwarm',
  'AskUserQuestion',
  'NotifyUser',
  'Skill',
  'ExitPlanMode',
  'CreateGoal',
  'GetGoal',
  'SetGoalBudget',
  'UpdateGoal',
  'ListModels',
  'ThreadCreate',
  'ThreadConfigure',
  'ThreadList',
  'ThreadStop',
  'ThreadCompact',
  'ThreadMove',
  'RoleWrite',
  'RoleDelete',
  'ResolveThreadInteraction',
  'ForwardMessage',
  'MergeThreads',
  'SendMessage',
  'TurnProgress',
  'WrapUp',
  'AddToOutcome',
  'select_tools',
]);

export class DefaultToolApprovePermissionPolicyService implements PermissionPolicy {
  readonly name = 'default-tool-approve';

  evaluate(context: PermissionPolicyContext): PermissionPolicyResult | undefined {
    return DEFAULT_APPROVE_TOOLS.has(context.toolCall.name)
      ? { kind: 'approve' }
      : undefined;
  }
}

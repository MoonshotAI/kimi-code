import { type FlagDefinitionInput, registerFlagDefinition } from '#/app/flag/flagRegistry';

export const WORKSPACE_TASK_CENTER_FLAG = 'workspace_task_center';

const workspaceTaskCenterFlag: FlagDefinitionInput = {
  id: WORKSPACE_TASK_CENTER_FLAG,
  title: 'Workspace task center',
  description: 'View and run scheduled tasks in the workspace.',
  env: 'KIMI_CODE_EXPERIMENTAL_WORKSPACE_TASK_CENTER',
  stages: { tui: 'experimental', desktop: 'experimental', web: 'experimental' },
  effectTiming: 'restart',
};

registerFlagDefinition(workspaceTaskCenterFlag);

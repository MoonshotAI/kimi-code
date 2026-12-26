export const PROJECT_COORDINATOR_TOOL_NAMES = [
  'ListModels',
  'ThreadCreate',
  'ThreadConfigure',
  'ThreadList',
  'ThreadStop',
  'ThreadCompact',
  'ThreadMove',
  'ResolveThreadInteraction',
  'ForwardMessage',
  'MergeThreads',
  'RoleWrite',
  'RoleDelete',
] as const;

export const PROJECT_SHARED_TOOL_NAMES = ['SendMessage', 'WrapUp', 'AddToOutcome'] as const;

/** Everything the coordinator may use. Where it may write is up to the guard. */
export const COORDINATOR_TOOLS: ReadonlySet<string> = new Set([
  ...PROJECT_COORDINATOR_TOOL_NAMES,
  ...PROJECT_SHARED_TOOL_NAMES,
  'Read',
  'Grep',
  'Glob',
  'ReadMediaFile',
  'Write',
  'Edit',
  'AskUserQuestion',
  'NotifyUser',
  'Skill',
]);

export function coordinatorToolRefusal(toolName: string): string {
  return `The coordinator of a project may not use ${toolName}. Give this work to a thread: start one with ThreadCreate, or write to one that knows the subject with SendMessage.`;
}

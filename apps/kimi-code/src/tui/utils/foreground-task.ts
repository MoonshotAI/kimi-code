import type { BackgroundTaskInfo } from '@moonshot-ai/kimi-code-sdk';

interface ForegroundToolCallCandidate {
  readonly name: string;
  readonly args: Readonly<Record<string, unknown>>;
  readonly truncated?: boolean | undefined;
}

function isDetachableForegroundTask(t: BackgroundTaskInfo): boolean {
  return (
    t.detached === false &&
    t.status === 'running' &&
    (t.kind === 'process' || t.kind === 'agent')
  );
}

export function isDetachableForegroundToolCall(toolCall: ForegroundToolCallCandidate): boolean {
  return (
    (toolCall.name === 'Bash' || toolCall.name === 'Agent') &&
    toolCall.args['run_in_background'] !== true &&
    toolCall.truncated !== true
  );
}

export function hasDetachableForegroundTaskFields(
  fields: Readonly<Record<string, unknown>>,
): boolean {
  const task = fields['task'];
  if (typeof task !== 'object' || task === null) return false;
  const kind = (task as { readonly kind?: unknown }).kind;
  return kind === 'process' || kind === 'agent';
}

export function pickForegroundTasks(
  tasks: readonly BackgroundTaskInfo[],
): BackgroundTaskInfo[] {
  return tasks
    .filter(isDetachableForegroundTask)
    .sort((a, b) => b.startedAt - a.startedAt);
}

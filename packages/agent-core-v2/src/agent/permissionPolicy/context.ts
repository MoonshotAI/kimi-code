import { BugIndicatingError } from '#/errors';
import type { AgentToolDecisionContext } from '#/agent/toolExecutor/toolExecutor';
import { toolExecutionMetadata } from '#/agent/toolExecutor/toolPrepared';

import type { PermissionPolicyContext } from './types';

export function toPermissionPolicyContext(
  context: AgentToolDecisionContext,
): PermissionPolicyContext {
  const execution = toolExecutionMetadata(context.prepared, context.call.name);
  if (execution === undefined) {
    throw new BugIndicatingError('Permission policy requires an executable tool preparation');
  }
  return {
    origin: context.context.origin,
    turnId: context.context.turnId,
    signal: context.signal,
    trace: context.context.trace,
    toolCall: { ...context.call, arguments: JSON.stringify(context.args) },
    args: context.args,
    execution,
  };
}

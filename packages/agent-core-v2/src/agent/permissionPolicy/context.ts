import { BugIndicatingError } from '#/errors';
import type { LegacyDecisionContext } from '#/agent/toolExecutor/legacyHooks';

import type { PermissionPolicyContext } from './types';

export function toPermissionPolicyContext(
  context: LegacyDecisionContext,
): PermissionPolicyContext {
  if (context.prepared.kind !== 'execute') {
    throw new BugIndicatingError('Permission policy requires an executable tool preparation');
  }
  return {
    origin: context.context.origin,
    turnId: context.context.turnId,
    signal: context.signal,
    trace: context.context.trace,
    toolCall: { ...context.call, arguments: JSON.stringify(context.args) },
    args: context.args,
    execution: context.prepared.execution,
  };
}

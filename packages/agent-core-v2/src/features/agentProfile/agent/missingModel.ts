import type { IAgentScopeHandle } from '#/_base/di/scope';
import { isError2 } from '#/_base/errors/errors';
import { IAgentLoopService } from '#/agent/loop/loop';
import { ManagedPolicyErrors } from '#/features/managedPolicy/errors';
import { isMissingConfiguredModelError } from '#/features/agentProfile/agent/errors';

export function missingConfiguredModelAlias(agent: IAgentScopeHandle): string | undefined {
  const profile = agent.accessor.get(IAgentLoopService);
  const previous = profile.getModel();
  if (previous === '' || typeof profile.resolveModelContext !== 'function') return undefined;
  try {
    profile.resolveModelContext();
    return undefined;
  } catch (error) {
    if (isError2(error) && error.code === ManagedPolicyErrors.codes.MANAGED_POLICY_BLOCKED) {
      return undefined;
    }
    if (!isMissingConfiguredModelError(error, previous)) throw error;
    return previous;
  }
}

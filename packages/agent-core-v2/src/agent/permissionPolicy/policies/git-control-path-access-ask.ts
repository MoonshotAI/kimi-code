import type { ResolvedToolExecutionHookContext } from '#/agent/toolExecutor/toolHooks';
import type { IConfigService } from '#/app/config/config';
import { findGitWorkTree } from '#/app/git/workTree';
import type { IAgentEnvironmentService } from '#/agent/environmentBinding/agentEnvironment';
import { isDangerousCommandGuardEnabled } from '#/agent/permissionRules/configSection';
import type { ISessionWorkspaceContext } from '#/session/workspaceContext/workspaceContext';
import type { PermissionPolicyAskObligation } from '#/agent/permissionPolicy/types';
import { acquireEnvironmentLease } from './environment-lease';
import { makeAskObligation } from './obligation';
import {
  fileAccesses,
  hasGitPathComponent,
  isGitControlPath,
} from './path-utils';

const GIT_CONTROL_PATH_POLICY_NAME = 'git-control-path-access-ask';

export async function evaluateGitControlPathGuard(
  context: ResolvedToolExecutionHookContext,
  environment: IAgentEnvironmentService,
  workspace: ISessionWorkspaceContext,
  config: IConfigService,
): Promise<PermissionPolicyAskObligation | undefined> {
  if (!isDangerousCommandGuardEnabled(config)) return undefined;
  const accesses = fileAccesses(context);
  if (accesses.length === 0) return undefined;
  const cwd = workspace.workDir;
  if (cwd.length === 0) return undefined;
  const lease = acquireEnvironmentLease(environment);
  if (lease === undefined) return undefined;
  try {
    const pathClass = lease.environment.host?.pathClass;
    if (pathClass === undefined) return undefined;
    const fs = lease.environment.fs;

    const directGitAccess = accesses.find((fileAccess) =>
      hasGitPathComponent(fileAccess.path, cwd, pathClass),
    );
    if (directGitAccess !== undefined) {
      return makeAskObligation(GIT_CONTROL_PATH_POLICY_NAME, 'guard');
    }

    if (fs === undefined) return undefined;
    const marker = await findGitWorkTree(fs, cwd);
    if (marker === null) return undefined;
    const access = accesses.find((fileAccess) =>
      isGitControlPath(fileAccess.path, marker, pathClass),
    );
    return access === undefined
      ? undefined
      : makeAskObligation(GIT_CONTROL_PATH_POLICY_NAME, 'guard');
  } finally {
    lease.dispose();
  }
}

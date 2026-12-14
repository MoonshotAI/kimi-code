import type { ResolvedToolExecutionHookContext } from '#/agent/toolExecutor/toolHooks';
import { isWithinWorkspace } from '#/tool/path-access';
import { findGitWorkTree } from '#/app/git/workTree';
import type { IAgentEnvironmentService } from '#/agent/environmentBinding/agentEnvironment';
import type { PermissionPolicyEvaluation } from '#/agent/permissionPolicy/permissionPolicy';
import type { ISessionWorkspaceContext } from '#/session/workspaceContext/workspaceContext';
import { acquireEnvironmentLease } from './environment-lease';
import { writeFileAccesses } from './path-utils';

export async function evaluateGitCwdWriteApprove(
  context: ResolvedToolExecutionHookContext,
  environment: IAgentEnvironmentService,
  workspace: ISessionWorkspaceContext,
): Promise<PermissionPolicyEvaluation | undefined> {
  const toolName = context.toolCall.name;
  if (toolName !== 'Write' && toolName !== 'Edit') return undefined;
  const writeAccesses = writeFileAccesses(context);
  if (writeAccesses.length === 0) return undefined;
  const cwd = workspace.workDir;
  if (cwd.length === 0) return undefined;
  const lease = acquireEnvironmentLease(environment);
  if (lease === undefined) return undefined;
  try {
    const pathClass = lease.environment.host?.pathClass;
    if (pathClass !== 'posix') return undefined;
    const fs = lease.environment.fs;
    if (fs === undefined) return undefined;
    if (
      !writeAccesses.every((access) =>
        isWithinWorkspace(
          access.path,
          { workspaceDir: cwd, additionalDirs: workspace.additionalDirs },
          'posix',
        ),
      )
    ) {
      return undefined;
    }

    return (await findGitWorkTree(fs, cwd)) === null
      ? undefined
      : { policyName: 'git-cwd-write-approve', result: { kind: 'approve' } };
  } finally {
    lease.dispose();
  }
}

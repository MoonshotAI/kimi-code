import { pathRuleArgs, realPathContext } from '#/features/permission/agent/permissionRules/deniedPaths';
import type { IAgentPermissionRulesService } from '#/features/permission/agent/permissionRules/permissionRules';
import type { AgentToolPrepared } from '#/agent/toolExecutor/toolPrepared';
import type { Environment } from '#/environment/environment';
import type { EnvironmentWorkspaceView } from '#/environment/environmentWorkspaceView';
import { resolvePathAccessPath } from '#/tool/path-access';
import { literalRulePattern, matchesPathRuleSubject } from '#/tool/rule-match';

import { toolWorkspaceConfig } from './toolWorkspace';

export interface RuledPath {
  readonly path: string;
  readonly permission: Pick<AgentToolPrepared, 'matchesRule' | 'pathUnresolved'> & { readonly approvalRule: string };
}

export async function resolveRuledPath(
  toolName: string,
  rawPath: string,
  operation: 'read' | 'write',
  environment: Environment,
  view: EnvironmentWorkspaceView,
  permissionRules?: Pick<IAgentPermissionRulesService, 'rules'>,
): Promise<RuledPath> {
  const env = view.host;
  const workspace = toolWorkspaceConfig(view);
  const path = resolvePathAccessPath(rawPath, { env, shellPathBridge: view.shellPathBridge, workspace, operation });
  const { homeDir, pathClass } = env;
  const real = await realPathContext(
    environment, path, { workspaceDir: workspace.workspaceDir, homeDir, pathClass },
    pathRuleArgs(permissionRules?.rules, [toolName], ['deny', 'ask']),
  );
  return {
    path,
    permission: {
      approvalRule: literalRulePattern(toolName, path),
      matchesRule: (ruleArgs, decision) =>
        matchesPathRuleSubject(ruleArgs, path, { cwd: workspace.workspaceDir, pathClass, homeDir, real }, decision),
      pathUnresolved: real?.unresolved,
    },
  };
}

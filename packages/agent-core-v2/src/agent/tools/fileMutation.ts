import type { ToolPreparation, ToolReturn } from '@moonshot-ai/core/tool/types';
import {
  type IAgentEnvironmentService,
  withPinnedGenerationFs,
} from '#/agent/environmentBinding/agentEnvironment';
import { failedToolReturn, type AgentToolPrepared } from '#/agent/toolExecutor/toolPrepared';
import type { IAgentPlanService } from '#/features/plan/plan';
import type { ISessionSkillCatalog } from '#/features/skill/session/skillCatalog';
import type { IHostFileSystem } from '#/os/interface/hostFileSystem';
import type { ISessionWorkspaceContext } from '#/session/workspaceContext/workspaceContext';
import { resolvePathAccessPath } from '#/tool/path-access';
import { literalRulePattern, matchesPathRuleSubject } from '#/tool/rule-match';
import type { ToolAccesses } from '#/tool/toolContract';
import type { ToolInputDisplay } from '#/tool/toolInputDisplay';

import { withToolWorkspace } from './toolWorkspace';

export const FILE_MUTATION_NOTE =
  '<system>The change is applied; there is no need to Read the file back to check it.</system>';

export interface FileMutationPrepared extends AgentToolPrepared {
  readonly path: string;
  readonly planFile: boolean;
  readonly expectedGeneration?: string | undefined;
}

interface FileMutationMetadata {
  readonly accesses: (path: string) => ToolAccesses;
  readonly description: string;
  readonly display: (path: string) => ToolInputDisplay;
}

export async function prepareFileMutation(
  toolName: string,
  rawPath: string,
  metadata: FileMutationMetadata,
  environment: IAgentEnvironmentService,
  workspaceCtx: ISessionWorkspaceContext,
  skillCatalog?: ISessionSkillCatalog,
  planService?: IAgentPlanService,
): Promise<ToolPreparation<FileMutationPrepared>> {
  const planTarget = await planService?.resolveFile(rawPath);
  if (planTarget !== undefined) {
    const { path } = planTarget;
    return {
      type: 'execute',
      prepared: {
        accesses: metadata.accesses(path),
        description: metadata.description,
        display: metadata.display(path),
        approvalRule: literalRulePattern(toolName, path),
        matchesRule: (ruleArgs) => matchesPathRuleSubject(ruleArgs, path, {
          cwd: planTarget.environmentPath.dirname(path),
          pathClass: planTarget.pathClass,
        }),
        path,
        planFile: true,
      },
    };
  }
  return withToolWorkspace(environment, workspaceCtx, skillCatalog, ({ expectedGeneration, view, env, workspace }) => {
    const path = resolvePathAccessPath(rawPath, {
      env,
      shellPathBridge: view.shellPathBridge,
      workspace,
      operation: 'write',
    });
    return {
      type: 'execute',
      prepared: {
        accesses: metadata.accesses(path),
        description: metadata.description,
        display: metadata.display(path),
        approvalRule: literalRulePattern(toolName, path),
        matchesRule: (ruleArgs) =>
          matchesPathRuleSubject(ruleArgs, path, {
            cwd: workspace.workspaceDir,
            pathClass: env.pathClass,
            homeDir: env.homeDir,
          }),
        path,
        planFile: false,
        expectedGeneration,
      },
    };
  });
}

export async function runFileMutation(
  prepared: FileMutationPrepared,
  environment: IAgentEnvironmentService,
  planService: IAgentPlanService | undefined,
  runPlan: (fs: IHostFileSystem, parentDir: string) => Promise<ToolReturn>,
  runFs: (fs: IHostFileSystem) => Promise<ToolReturn>,
): Promise<ToolReturn> {
  const { path } = prepared;
  if (prepared.planFile) {
    const current = await planService?.resolveFile(path);
    if (current === undefined || current.path !== path) {
      return failedToolReturn('The active plan changed before execution. Retry the tool call.');
    }
    return runPlan(current.fs, current.environmentPath.dirname(path));
  }
  const result = await withPinnedGenerationFs(environment, prepared.expectedGeneration, runFs);
  return 'isError' in result ? failedToolReturn(result.output) : result;
}

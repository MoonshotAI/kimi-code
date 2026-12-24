import type { ToolPreparation, ToolReturn } from '@moonshot-ai/core/tool/types';
import {
  type IAgentEnvironmentService,
  withPinnedGenerationFs,
} from '#/agent/environmentBinding/agentEnvironment';
import { failedToolReturn, type AgentToolPrepared } from '#/agent/toolExecutor/toolPrepared';
import { abortable } from '#/_base/utils/abort';
import { type Environment, realpathExistingPrefix } from '#/environment/environment';
import type { IAgentPlanService } from '#/features/plan/plan';
import type { ISessionSkillCatalog } from '#/features/skill/session/skillCatalog';
import type { IHostFileSystem } from '#/os/interface/hostFileSystem';
import { isHostFsNotFound } from '#/os/interface/hostFsErrors';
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

const mutationTails = new Map<string, Promise<void>>();

async function serializeFileMutation<T>(
  fs: IHostFileSystem,
  environment: Environment,
  path: string,
  signal: AbortSignal,
  run: () => Promise<T>,
): Promise<T> {
  const key = `${environment.identity.environmentId}\0${await resolveMutationTarget(fs, environment, path)}`;
  const previous = mutationTails.get(key) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = previous.then(() => current);
  mutationTails.set(key, tail);
  void tail.then(() => {
    if (mutationTails.get(key) === tail) mutationTails.delete(key);
  });
  try {
    await abortable(previous, signal);
    return await run();
  } finally {
    release();
  }
}

async function resolveMutationTarget(fs: IHostFileSystem, environment: Environment, path: string): Promise<string> {
  if (environment.path === undefined) return path;
  try {
    return await realpathExistingPrefix(fs, environment.path, path, isHostFsNotFound);
  } catch {
    return path;
  }
}

export async function runFileMutation(
  prepared: FileMutationPrepared,
  signal: AbortSignal,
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
  const result = await withPinnedGenerationFs(
    environment,
    prepared.expectedGeneration,
    (fs, lease) => serializeFileMutation(fs, lease, path, signal, () => runFs(fs)),
  );
  return 'isError' in result ? failedToolReturn(result.output) : result;
}

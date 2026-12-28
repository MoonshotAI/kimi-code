import {
  acquireOrWhenReady,
  type IAgentEnvironmentService,
  pinnedGeneration,
} from '#/agent/environmentBinding/agentEnvironment';
import type { Environment } from '#/environment/environment';
import { EnvironmentWorkspaceView } from '#/environment/environmentWorkspaceView';
import type { ISessionSkillCatalog } from '#/features/skill/session/skillCatalog';
import type { IHostEnvironment } from '#/os/interface/hostEnvironment';
import type { ISessionWorkspaceContext } from '#/session/workspaceContext/workspaceContext';
import type { WorkspaceConfig } from '#/tool/path-access';

export function toolWorkspaceView(
  environment: Environment,
  workspaceCtx: ISessionWorkspaceContext,
  skillCatalog?: ISessionSkillCatalog,
): EnvironmentWorkspaceView {
  return new EnvironmentWorkspaceView(environment, {
    workDir: workspaceCtx.workDir,
    additionalDirs: [
      ...workspaceCtx.additionalDirs,
      ...(skillCatalog?.catalog.getSkillRoots() ?? []),
    ],
  });
}

export function toolWorkspaceConfig(view: EnvironmentWorkspaceView): WorkspaceConfig {
  return { workspaceDir: view.workDir, additionalDirs: view.additionalDirs };
}

export function toolWorkspaceEnv(view: EnvironmentWorkspaceView): IHostEnvironment {
  return { _serviceBrand: undefined, ...view.host, ready: Promise.resolve() };
}

export async function withToolWorkspace<T>(
  environment: IAgentEnvironmentService,
  workspaceCtx: ISessionWorkspaceContext,
  skillCatalog: ISessionSkillCatalog | undefined,
  run: (context: {
    readonly expectedGeneration: string | undefined;
    readonly view: EnvironmentWorkspaceView;
    readonly env: IHostEnvironment;
    readonly workspace: WorkspaceConfig;
    readonly environment: Environment;
  }) => T | Promise<T>,
): Promise<T> {
  const lease = await acquireOrWhenReady(environment, ['fs']);
  try {
    const inspected = lease.environment;
    const view = toolWorkspaceView(inspected, workspaceCtx, skillCatalog);
    return await run({
      environment: inspected,
      expectedGeneration: pinnedGeneration(inspected),
      view,
      env: toolWorkspaceEnv(view),
      workspace: toolWorkspaceConfig(view),
    });
  } finally {
    lease.dispose();
  }
}

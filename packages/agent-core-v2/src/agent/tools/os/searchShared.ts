import { normalize } from 'pathe';

import type { ToolReturn } from '@moonshot-ai/core/tool/types';
import {
  acquireOrWhenReady,
  type IAgentEnvironmentService,
} from '#/agent/environmentBinding/agentEnvironment';
import { failedToolReturn } from '#/agent/toolExecutor/toolPrepared';
import { withToolWorkspace } from '#/agent/tools/toolWorkspace';
import type { Environment } from '#/environment/environment';
import type { ISessionSkillCatalog } from '#/features/skill/session/skillCatalog';
import type { RgProbe } from '#/os/backends/node-local/tools/rgLocator';
import type { IHostEnvironment } from '#/os/interface/hostEnvironment';
import type { IHostFileSystem } from '#/os/interface/hostFileSystem';
import type { IHostProcessService } from '#/os/interface/hostProcess';
import type { ISessionWorkspaceContext } from '#/session/workspaceContext/workspaceContext';
import { resolvePathAccessPath, type PathClass, type WorkspaceConfig } from '#/tool/path-access';

export interface SearchToolContext {
  readonly env: IHostEnvironment;
  readonly workspace: WorkspaceConfig;
  readonly expectedGeneration: string | undefined;
  readonly root: string;
}

export async function prepareSearchToolContext(
  environment: IAgentEnvironmentService,
  workspaceCtx: ISessionWorkspaceContext,
  skillCatalog: ISessionSkillCatalog | undefined,
  rawPath: string | undefined,
): Promise<SearchToolContext> {
  return withToolWorkspace(environment, workspaceCtx, skillCatalog, ({ expectedGeneration, view, env, workspace }) => {
    const path = rawPath === undefined
      ? undefined
      : resolvePathAccessPath(rawPath, {
          env,
          shellPathBridge: view.shellPathBridge,
          workspace,
          operation: 'search',
          policy: { guardMode: 'absolute-outside-allowed', checkSensitive: false },
        });
    return { env, workspace, expectedGeneration, root: path ?? workspace.workspaceDir };
  });
}

export async function withPinnedSearchEnvironment<T>(
  service: IAgentEnvironmentService,
  expectedGeneration: string | undefined,
  run: (environment: Environment, fs: IHostFileSystem, processService: IHostProcessService) => Promise<T>,
): Promise<T | ToolReturn> {
  const lease = await acquireOrWhenReady(service, ['fs', 'process']);
  try {
    if (
      expectedGeneration !== undefined &&
      lease.environment.identity.generation !== expectedGeneration
    ) {
      return failedToolReturn('Environment changed before execution. Retry the tool call.');
    }
    return await run(lease.environment, lease.environment.fs!, lease.environment.process!);
  } finally {
    lease.dispose();
  }
}

export function createRgProbe(processService: IHostProcessService, cwd: string): RgProbe {
  return {
    exec: async (args) => {
      const [command, ...rest] = args;
      if (command === undefined) return { exitCode: -1 };
      const proc = await processService.spawn(command, rest, { cwd });
      try {
        proc.stdin.end();
      } catch {
      }
      proc.stdout.resume();
      proc.stderr.resume();
      const exitCode = await proc.wait();
      try {
        void proc.dispose();
      } catch {
      }
      return { exitCode };
    },
  };
}

export function relativizeIfUnder(candidate: string, base: string, pathClass: PathClass): string {
  const normCandidate = normalize(candidate);
  const normBase = normalize(base);
  const comparableCandidate = pathClass === 'win32' ? normCandidate.toLowerCase() : normCandidate;
  const comparableBase = pathClass === 'win32' ? normBase.toLowerCase() : normBase;
  if (comparableCandidate === comparableBase) return '.';
  const prefix = comparableBase.endsWith('/') ? comparableBase : comparableBase + '/';
  if (comparableCandidate.startsWith(prefix)) {
    return normCandidate.slice(prefix.length);
  }
  return normCandidate;
}

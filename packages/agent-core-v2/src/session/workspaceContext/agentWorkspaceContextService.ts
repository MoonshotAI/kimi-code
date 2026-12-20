import { ref, type LiveRef } from '#/_base/di/instantiation';
import { IAgentEnvironmentService } from '#/agent/environmentBinding/agentEnvironment';
import type { EnvironmentWorkspaceRoots } from '#/environment/environment';
import { ISessionStateService } from '#/session/state/sessionState';

import { ISessionWorkspaceContext, type PathAccessOperation } from './workspaceContext';
import {
  mergeWorkspaceDirs,
  mergeWorkspaceEnv,
  workspaceContextAdditionalDirsKey,
  workspaceContextExtraDirsKey,
  workspaceContextExtraEnvKey,
  workspaceContextWorkDirKey,
} from './workspaceContextService';
import {
  assertWorkspaceAllowed,
  hostWorkspacePathSemantics,
  isWithinWorkspace,
  resolveWorkspacePath,
  type WorkspacePathSemantics,
} from './workspacePaths';

export class AgentWorkspaceContextService implements ISessionWorkspaceContext {
  declare readonly _serviceBrand: undefined;

  constructor(
    @ISessionStateService private readonly states: ISessionStateService,
    @ref(IAgentEnvironmentService) private readonly environment: LiveRef<IAgentEnvironmentService>,
  ) {}

  private roots(): EnvironmentWorkspaceRoots {
    const environment = this.environment.current;
    if (environment === undefined) {
      return {
        workDir: this.states.get(workspaceContextWorkDirKey),
        additionalDirs: this.states.get(workspaceContextAdditionalDirsKey),
      };
    }
    return environment.workspaceRoots();
  }

  private pathSemantics(): WorkspacePathSemantics {
    const environment = this.environment.current;
    if (environment !== undefined) {
      try {
        return environment.inspect().path ?? hostWorkspacePathSemantics;
      } catch {
        return hostWorkspacePathSemantics;
      }
    }
    return hostWorkspacePathSemantics;
  }

  get workDir(): string {
    return this.roots().workDir;
  }

  get additionalDirs(): readonly string[] {
    const base = this.roots().additionalDirs ?? [];
    if (!this.states.has(workspaceContextExtraDirsKey)) return base;
    return mergeWorkspaceDirs(base, this.states.get(workspaceContextExtraDirsKey));
  }

  get envOverrides(): Readonly<Record<string, string>> {
    if (!this.states.has(workspaceContextExtraEnvKey)) return {};
    return mergeWorkspaceEnv(this.states.get(workspaceContextExtraEnvKey));
  }

  setWorkDir(workDir: string): void {
    this.states.set(workspaceContextWorkDirKey, workDir);
  }

  setExtraDirs(source: string, dirs: readonly string[], env?: Readonly<Record<string, string>>): void {
    if (!this.states.has(workspaceContextExtraDirsKey)) {
      this.states.contributeState(workspaceContextExtraDirsKey);
    }
    if (!this.states.has(workspaceContextExtraEnvKey)) {
      this.states.contributeState(workspaceContextExtraEnvKey);
    }
    const nextDirs = { ...this.states.get(workspaceContextExtraDirsKey) };
    if (dirs.length === 0) {
      delete nextDirs[source];
    } else {
      nextDirs[source] = [...dirs];
    }
    this.states.set(workspaceContextExtraDirsKey, nextDirs);

    const nextEnv = { ...this.states.get(workspaceContextExtraEnvKey) };
    if (env === undefined || Object.keys(env).length === 0) {
      delete nextEnv[source];
    } else {
      nextEnv[source] = { ...env };
    }
    this.states.set(workspaceContextExtraEnvKey, nextEnv);
  }

  resolve(rel: string): string {
    return resolveWorkspacePath(this.pathSemantics(), this.workDir, rel);
  }

  isWithin(absPath: string): boolean {
    return isWithinWorkspace(this.pathSemantics(), this.workDir, this.additionalDirs, absPath);
  }

  assertAllowed(absPath: string, op: PathAccessOperation): string {
    return assertWorkspaceAllowed(this.pathSemantics(), this.workDir, this.additionalDirs, absPath, op);
  }
}

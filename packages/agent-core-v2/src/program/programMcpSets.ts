import { Event } from '#/_base/event';
import { workspaceRootKey } from '#/_base/utils/workdir-slug';
import type { IEnvironmentService } from '#/app/environment/environment';
import type { McpServerConfig } from '#/mcpCore/config-schema';
import type { IHostFileSystem } from '#/os/interface/hostFileSystem';
import { isHostFsNotDirectory, isHostFsNotFound } from '#/os/interface/hostFsErrors';
import type { IProjectContext } from '#/project/projectContext/projectContext';
import type { McpDirs } from '#/project/projectMcpConfig/projectMcpConfig';
import type { IProjectTrust, ProjectTrustChange } from '#/project/projectTrust/projectTrust';
import type { IProjectMcpService } from '#/project/projectMcp/projectMcp';

import type { ProgramDependencies } from './programDependencies';
import { ProgramMcp, type ProgramMcpLease } from './programMcp';

type OwnDir =
  | { readonly kind: 'primary' }
  | { readonly kind: 'checkout'; readonly dir: string }
  | { readonly kind: 'missing'; readonly dir: string };

const PRIMARY: OwnDir = { kind: 'primary' };

const MISSING_DIR_TRUST: IProjectTrust = {
  _serviceBrand: undefined,
  ready: Promise.resolve(),
  get: () => Promise.resolve(false),
  isTrusted: () => false,
  trust: () => Promise.reject(new Error('a working directory that no longer exists cannot be trusted')),
  untrust: () => Promise.reject(new Error('a working directory that no longer exists cannot be untrusted')),
  onDidChange: Event.None as Event<ProjectTrustChange>,
};

export class ProgramMcpSets {
  private readonly primary: ProgramMcp;
  private readonly others = new Map<string, ProgramMcp>();
  private readonly missing = new Map<string, ProgramMcp>();
  private disposed = false;

  constructor(
    private readonly environments: IEnvironmentService,
    private readonly context: IProjectContext,
    private readonly dependencies: ProgramDependencies,
    private readonly hostFs: IHostFileSystem,
    private readonly dirs: McpDirs,
    private readonly trust: IProjectTrust,
  ) {
    this.primary = this.setFor(dirs, trust);
  }

  async acquire(workDir?: string): Promise<ProgramMcpLease> {
    const own = await this.ownDirOf(workDir);
    if (this.disposed) throw new Error('program MCP is disposed');
    switch (own.kind) {
      case 'primary':
        return this.primary.acquire();
      case 'checkout':
        return this.setAt(this.others, own.dir, this.trust).acquire();
      case 'missing':
        return this.setAt(this.missing, own.dir, MISSING_DIR_TRUST).acquire();
    }
  }

  async effectiveWorkDir(workDir?: string): Promise<string> {
    const own = await this.ownDirOf(workDir);
    return own.kind === 'primary' ? this.dirs.primary : own.dir;
  }

  /** Live MCP service if a session has already acquired one; never starts new connections. */
  async peek(workDir?: string): Promise<IProjectMcpService | undefined> {
    if (this.disposed) return undefined;
    const own = await this.ownDirOf(workDir);
    switch (own.kind) {
      case 'primary':
        return this.primary.peek();
      case 'checkout':
        return this.others.get(workspaceRootKey(own.dir))?.peek();
      case 'missing':
        return this.missing.get(workspaceRootKey(own.dir))?.peek();
    }
  }

  servers(): Readonly<Record<string, McpServerConfig>> {
    return this.primary.servers();
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    await Promise.all(
      [this.primary, ...this.others.values(), ...this.missing.values()].map((set) => set.dispose()),
    );
  }

  private async ownDirOf(workDir: string | undefined): Promise<OwnDir> {
    if (workDir === undefined) return PRIMARY;
    let dir: string;
    try {
      dir = await this.hostFs.realpath(workDir);
    } catch (error) {
      return isHostFsNotFound(error) || isHostFsNotDirectory(error) ? { kind: 'missing', dir: workDir } : PRIMARY;
    }
    const root = this.dirs.primary;
    const projectDir = await this.dependencies.workspaces.projectDirAt({ root }, dir);
    return projectDir === undefined || projectDir === root ? PRIMARY : { kind: 'checkout', dir: projectDir };
  }

  private setAt(sets: Map<string, ProgramMcp>, dir: string, trust: IProjectTrust): ProgramMcp {
    const key = workspaceRootKey(dir);
    let set = sets.get(key);
    if (set === undefined) {
      set = this.setFor({ ready: Promise.resolve(), primary: dir, onDidChange: Event.None as Event<void> }, trust);
      sets.set(key, set);
    }
    return set;
  }

  private setFor(dirs: McpDirs, trust: IProjectTrust): ProgramMcp {
    return new ProgramMcp(this.environments, this.context, this.dependencies, this.hostFs, dirs, trust);
  }
}

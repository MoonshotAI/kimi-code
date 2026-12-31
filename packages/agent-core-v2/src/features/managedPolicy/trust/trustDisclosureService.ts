import { isAbsolute, relative } from 'pathe';

import type { ILogService } from '#/_base/log/log';
import {
  isVisibleAgentProfileSource,
  type AgentProfileRegistration,
  type AgentProfileViewer,
  type IAgentProfileRegistry,
} from '#/features/agentProfile/catalog/agentProfileRegistry';
import { BUILTIN_AGENT_PROFILE_SOURCE_ID } from '#/features/agentProfile/catalog/builtinAgentProfileLoader';
import type { IBootstrapService } from '#/app/bootstrap/bootstrap';
import type { IConfigService } from '#/app/config/config';
import type { IManagedPolicyService } from '#/features/managedPolicy/managedPolicy';
import { findGitWorkTree } from '#/app/git/workTree';
import { loadMcpServersDetailed, resolveMcpJsonPaths } from '#/features/mcp/app/mcpConfig/configLoader';
import type { IProjectLocalConfigService } from '#/app/projectLocalConfig/projectLocalConfig';
import {
  MERGE_ALL_AVAILABLE_SKILLS_SECTION,
  type MergeAllAvailableSkillsConfig,
} from '#/features/skill/catalog/configSection';
import { projectRootsForDirs } from '#/features/skill/catalog/skillRoots';
import type { IProjectSkillCatalog } from '#/features/skill/project/projectSkillCatalog';
import type { McpServerConfig } from '#/mcpCore/config-schema';
import type { IHostFileSystem } from '#/os/interface/hostFileSystem';
import type { IProjectAgentProfileLoader } from '#/features/agentProfile/project/projectAgentProfileLoader';
import type { IProjectDirs } from '#/project/projectDirs/projectDirs';
import type { IProjectInstructionsService } from '#/project/projectInstructions/projectInstructions';

import type {
  IProjectTrustDisclosure,
  TrustGatedActivation,
  TrustGatedInstructionSources,
  TrustGatedMcpServer,
} from './trustDisclosure';
import type { IProjectTrust } from './projectTrust';

const EMPTY_INSTRUCTION_SOURCES: TrustGatedInstructionSources = {
  agentsMdPaths: [],
  skills: [],
  agentProfiles: [],
  paths: [],
};

const EMPTY_ACTIVATION: TrustGatedActivation = {
  mcpServers: [],
  additionalDirs: [],
  additionalDirSources: [],
  warnings: [],
  instructionSources: EMPTY_INSTRUCTION_SOURCES,
};

const SKILL_DISCLOSURE_TIMEOUT_MS = 1000;

export class ProjectTrustDisclosureService implements IProjectTrustDisclosure {
  declare readonly _serviceBrand: undefined;

  constructor(
    private readonly profileViewer: AgentProfileViewer,
    private readonly fs: IHostFileSystem,
    private readonly bootstrap: IBootstrapService,
    private readonly config: IConfigService,
    private readonly localConfig: IProjectLocalConfigService,
    private readonly projectDirs: IProjectDirs,
    private readonly trust: IProjectTrust,
    private readonly skills: IProjectSkillCatalog,
    private readonly agentProfilesLoader: IProjectAgentProfileLoader,
    private readonly agentProfilesRegistry: IAgentProfileRegistry,
    private readonly instructions: IProjectInstructionsService,
    private readonly log: ILogService,
    private readonly managedPolicy?: IManagedPolicyService,
  ) {}

  async describeGatedActivation(
    pendingAdditionalDirs: readonly string[] = [],
    baseDir = this.projectDirs.primary,
    pendingAdditionalDirsResolved = false,
    mcpWorkDir = this.projectDirs.primary,
  ): Promise<TrustGatedActivation> {
    if (await this.trust.get()) return EMPTY_ACTIVATION;
    await this.projectDirs.ready;
    const resolvedPendingAdditionalDirs = pendingAdditionalDirsResolved
      ? pendingAdditionalDirs
      : await this.localConfig.resolveAdditionalDirs(baseDir, pendingAdditionalDirs);
    const warnings: string[] = [];
    await this.skills.reloadSources(['workspace']).catch(() => undefined);
    const [mcpServers, configuredDirs, skillRoots, instructionSources] = await Promise.all([
      this.describeGatedMcpServers(mcpWorkDir).catch((error: unknown) => {
        this.log.warn(`trust disclosure: MCP scan failed: ${String(error)}`);
        warnings.push('Could not inspect MCP configuration.');
        return [];
      }),
      this.readGatedAdditionalDirs(resolvedPendingAdditionalDirs).catch((error: unknown) => {
        this.log.warn(`trust disclosure: additional dirs scan failed: ${String(error)}`);
        warnings.push('Could not inspect additional directory configuration.');
        return { dirs: [], sources: [] };
      }),
      this.readGatedSkillRoots().catch((error: unknown) => {
        this.log.warn(`trust disclosure: skill roots scan failed: ${String(error)}`);
        warnings.push('Could not inspect project skill directories.');
        return [];
      }),
      this.describeInstructionSources(warnings).catch((error: unknown) => {
        this.log.warn(`trust disclosure: instruction sources scan failed: ${String(error)}`);
        warnings.push('Could not inspect project instructions.');
        return EMPTY_INSTRUCTION_SOURCES;
      }),
    ]);
    const additionalDirs = [...configuredDirs.dirs, ...skillRoots].filter(
      (dir, index, all) => all.indexOf(dir) === index,
    );
    const additionalDirSources = [...new Set([...configuredDirs.sources, ...skillRoots])];
    return { mcpServers, additionalDirs, additionalDirSources, instructionSources, warnings };
  }

  private async describeGatedMcpServers(cwd: string): Promise<readonly TrustGatedMcpServer[]> {
    const homeDir = this.bootstrap.homeDir;
    const [paths, loaded] = await Promise.all([
      resolveMcpJsonPaths({ fs: this.fs, cwd, homeDir }),
      loadMcpServersDetailed({
        fs: this.fs,
        cwd,
        homeDir,
        includeProject: true,
        managed:
          this.managedPolicy?.mcpPath === undefined
            ? undefined
            : { path: this.managedPolicy.mcpPath, servers: this.managedPolicy.mcpServers },
        policy: this.managedPolicy?.policy.mcp,
      }),
    ]);
    const projectPaths = new Set([paths.projectRoot, paths.project]);
    const servers = Object.entries(loaded.servers)
      .filter(([name]) => projectPaths.has(loaded.origins[name] ?? ''))
      .filter(([, config]) => config.enabled !== false)
      .map(([name, config]) => describeMcpServer(name, config, loaded.origins[name] ?? ''))
      .toSorted((a, b) => a.name.localeCompare(b.name));
    return Promise.all(
      servers.map(async (server) => ({
        ...server,
        origin: await realpathOrSelf(this.fs, server.origin),
      })),
    );
  }

  private async readGatedAdditionalDirs(
    pendingAdditionalDirs: readonly string[],
  ): Promise<{
    dirs: readonly string[];
    sources: readonly string[];
  }> {
    const result = await this.localConfig.readAdditionalDirs(this.projectDirs.primary, 'skipUnavailable');
    const realRoot = await realpathOrSelf(this.fs, result.projectRoot);
    const dirs: string[] = [];
    for (const dir of result.additionalDirs) {
      const realPath = await realpathOrSelf(this.fs, dir);
      if (isInsideOrEqualDir(realPath, realRoot)) continue;
      dirs.push(realPath);
    }
    const sources =
      dirs.length > 0 ? [await realpathOrSelf(this.fs, result.configPath)] : [];
    for (const dir of pendingAdditionalDirs) {
      const realPath = await realpathOrSelf(this.fs, dir);
      if (isInsideOrEqualDir(realPath, realRoot)) continue;
      dirs.push(realPath);
      sources.push(realPath);
    }
    return { dirs, sources };
  }

  private async readGatedSkillRoots(): Promise<readonly string[]> {
    if ((this.bootstrap.args.skillDirs?.length ?? 0) > 0) return [];
    const mergeAllAvailableSkills =
      this.config.get<MergeAllAvailableSkillsConfig>(MERGE_ALL_AVAILABLE_SKILLS_SECTION) ?? true;
    const projectRoot =
      (await findGitWorkTree(this.fs, this.projectDirs.primary))?.root ?? this.projectDirs.primary;
    const [roots, realRoot] = await Promise.all([
      projectRootsForDirs(
        [this.projectDirs.primary, ...this.projectDirs.additionalDirs],
        { mergeAllAvailableSkills },
        this.fs,
      ),
      realpathOrSelf(this.fs, projectRoot),
    ]);
    return roots
      .filter((root) => !isInsideOrEqualDir(root.path, realRoot))
      .map((root) => root.path);
  }

  private async describeInstructionSources(
    warnings: string[],
  ): Promise<TrustGatedInstructionSources> {
    const [skillsReady] = await Promise.all([
      waitForReady(this.skills.ready, SKILL_DISCLOSURE_TIMEOUT_MS),
      this.agentProfilesLoader.ready,
      this.instructions.ready,
    ]);
    if (!skillsReady) {
      warnings.push('Project skills are still loading; inspect the project skill directories.');
    }
    const projectRoot =
      (await findGitWorkTree(this.fs, this.projectDirs.primary))?.root ?? this.projectDirs.primary;
    if (this.instructions.snapshot.agentsMdWarning !== undefined) {
      warnings.push(this.instructions.snapshot.agentsMdWarning);
    }
    const skills = this.skills.catalog
      .listSkills()
      .filter((skill) => skill.source === 'project');
    const skillRoots = this.skills.catalog.getSkillRoots();
    const profiles = this.effectiveWorkspaceProfiles();
    const agentsMdPaths: string[] = [];
    for (const path of this.instructions.snapshot.agentsMdPaths ?? []) {
      if (!isInsideOrEqualDir(path, projectRoot)) continue;
      agentsMdPaths.push(await realpathOrSelf(this.fs, path));
    }
    agentsMdPaths.sort();
    const workspaceProfiles = this.profileEntries().find((entry) => entry.sourceId === 'workspace');
    const [skillPaths, profilePaths] = await Promise.all([
      skillsReady
        ? this.sourceLocations(skills.map((skill) => skill.path), skillRoots)
        : this.projectSkillRootPaths(),
      Promise.all(
        (profiles.length > 0 ? workspaceProfiles?.contribution.scannedRoots ?? [] : [])
          .map(async (root) => `${await realpathOrSelf(this.fs, root)}/`),
      ),
    ]);
    return {
      agentsMdPaths,
      skills: skills.map((skill) => skill.name).toSorted(),
      agentProfiles: profiles,
      paths: [...new Set([...agentsMdPaths, ...skillPaths, ...profilePaths])],
    };
  }

  private async sourceLocations(
    paths: readonly string[],
    roots: readonly string[],
  ): Promise<string[]> {
    const realRoots = await Promise.all(roots.map((root) => realpathOrSelf(this.fs, root)));
    realRoots.sort((a, b) => b.length - a.length);
    const locations = await Promise.all(
      paths.map(async (path) => {
        const realPath = await realpathOrSelf(this.fs, path);
        const root = realRoots.find((root) => isInsideOrEqualDir(realPath, root));
        return root === undefined ? realPath : `${root}/`;
      }),
    );
    return [...new Set(locations)].toSorted();
  }

  private async projectSkillRootPaths(): Promise<readonly string[]> {
    const mergeAllAvailableSkills =
      this.config.get<MergeAllAvailableSkillsConfig>(MERGE_ALL_AVAILABLE_SKILLS_SECTION) ?? true;
    return (
      await projectRootsForDirs(
        [this.projectDirs.primary, ...this.projectDirs.additionalDirs],
        { mergeAllAvailableSkills },
        this.fs,
      )
    )
      .map((root) => root.path)
      .toSorted();
  }

  private profileEntries(): readonly AgentProfileRegistration[] {
    return this.agentProfilesRegistry.entries().filter((entry) => isVisibleAgentProfileSource(entry, this.profileViewer));
  }

  private effectiveWorkspaceProfiles(): readonly string[] {
    const entries = this.profileEntries();
    const builtinNames = new Set(
      entries
        .find((entry) => entry.sourceId === BUILTIN_AGENT_PROFILE_SOURCE_ID)
        ?.contribution.profiles.map((profile) => profile.name) ?? [],
    );
    const winners = new Map<string, string>();
    const ordered = entries
      .filter((entry) => entry.sourceId !== BUILTIN_AGENT_PROFILE_SOURCE_ID)
      .toSorted((a, b) => b.priority - a.priority);
    for (const entry of ordered) {
      const seen = new Set<string>();
      for (const profile of entry.contribution.profiles) {
        if (seen.has(profile.name)) continue;
        seen.add(profile.name);
        if (winners.has(profile.name)) continue;
        if (builtinNames.has(profile.name) && profile.override !== true) continue;
        winners.set(profile.name, entry.sourceId);
      }
    }
    return [...winners]
      .filter(([, sourceId]) => sourceId === 'workspace')
      .map(([name]) => name)
      .toSorted();
  }
}

function describeMcpServer(
  name: string,
  config: McpServerConfig,
  origin: string,
): TrustGatedMcpServer {
  if (config.transport === 'stdio') {
    return {
      name,
      transport: config.transport,
      command: config.command,
      args: config.args,
      cwd: config.cwd,
      origin,
    };
  }
  return {
    name,
    transport: config.transport,
    url: config.url,
    origin,
  };
}

async function realpathOrSelf(fs: IHostFileSystem, dir: string): Promise<string> {
  try {
    return await fs.realpath(dir);
  } catch {
    return dir;
  }
}

function isInsideOrEqualDir(child: string, parent: string): boolean {
  const rel = relative(parent, child);
  return rel === '' || (rel !== '..' && !rel.startsWith('../') && !isAbsolute(rel));
}

async function waitForReady(ready: Promise<void>, timeoutMs: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      ready.then(
        () => true,
        () => false,
      ),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => {
          resolve(false);
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

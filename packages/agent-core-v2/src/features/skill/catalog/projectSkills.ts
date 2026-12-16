import type { ServicesAccessor } from '#/_base/di/instantiation';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IConfigService } from '#/app/config/config';
import { IFlagService } from '#/app/flag/flag';
import { IPluginService } from '#/features/plugin/app/plugin';
import { IHostFileSystem } from '#/os/interface/hostFileSystem';

import { visibleBuiltinSkills } from './builtin/builtin';
import {
  builtinProductSkillsEnabled,
  EXTRA_SKILL_DIRS_SECTION,
  MERGE_ALL_AVAILABLE_SKILLS_SECTION,
  SKILLS_SECTION,
  type ExtraSkillDirsConfig,
  type MergeAllAvailableSkillsConfig,
  type SkillsConfig,
} from './configSection';
import { InMemorySkillCatalog } from './registry';
import { SkillDisablePolicy } from './skillDisablePolicy';
import { ISkillDiscovery, type SkillDiscoveryResult } from './skillDiscovery';
import { configuredRoots, projectRootsForDirs, realpathOrSelf, userRoots } from './skillRoots';
import { SKILL_SOURCE_PRIORITY, type SkillContribution } from './skillSource';
import type { SkillDefinition } from './types';

export interface PrioritizedSkillContribution extends SkillContribution {
  readonly priority: number;
}

export interface DiscoveredSkillSources {
  readonly builtin: readonly SkillDefinition[];
  readonly plugin: SkillDiscoveryResult;
  readonly extra: SkillDiscoveryResult;
  readonly user: SkillDiscoveryResult;
  readonly explicit: SkillDiscoveryResult;
  readonly projects: readonly SkillDiscoveryResult[];
}

export async function discoverSkillSources(
  accessor: ServicesAccessor,
  projectDirs: readonly (readonly string[])[],
  configuredBaseDirs: readonly (readonly string[])[] = projectDirs,
): Promise<DiscoveredSkillSources> {
  const discovery = accessor.get(ISkillDiscovery);
  const bootstrap = accessor.get(IBootstrapService);
  const plugins = accessor.get(IPluginService);
  const config = accessor.get(IConfigService);
  const flags = accessor.get(IFlagService);
  await config.ready;
  const extraSkillDirs = config.get<ExtraSkillDirsConfig>(EXTRA_SKILL_DIRS_SECTION) ?? [];
  const mergeAllAvailableSkills =
    config.get<MergeAllAvailableSkillsConfig>(MERGE_ALL_AVAILABLE_SKILLS_SECTION) ?? true;
  const explicitDirs = bootstrap.args.skillDirs ?? [];
  const useExplicitDirs = explicitDirs.length > 0;
  const rootOptions = { mergeAllAvailableSkills };
  const baseDirs = configuredBaseDirs.length === 0 ? [[bootstrap.osHomeDir]] : configuredBaseDirs;

  const [userRootList, projectRootLists, explicitRootList, extraRootList, pluginRootList] = await Promise.all([
    useExplicitDirs ? Promise.resolve([]) : userRoots(bootstrap.homeDir, bootstrap.osHomeDir, rootOptions),
    Promise.all(
      projectDirs.map((dirs) =>
        useExplicitDirs ? Promise.resolve([]) : projectRootsForDirs(dirs, rootOptions),
      ),
    ),
    useExplicitDirs
      ? configuredRoots(explicitDirs, baseDirs.map((dirs) => dirs[0] ?? bootstrap.osHomeDir), bootstrap.osHomeDir, 'user')
      : Promise.resolve([]),
    configuredRoots(extraSkillDirs, baseDirs.flat(), bootstrap.osHomeDir, 'extra'),
    plugins.pluginSkillRoots(),
  ]);
  const [user, projects, explicit, extra, plugin] = await Promise.all([
    discovery.discover(userRootList),
    Promise.all(projectRootLists.map((roots) => discovery.discover(roots))),
    discovery.discover(explicitRootList),
    discovery.discover(extraRootList),
    discovery.discover(pluginRootList),
  ]);

  return {
    builtin: visibleBuiltinSkills(builtinProductSkillsEnabled(config), flags),
    plugin,
    extra,
    user,
    explicit,
    projects,
  };
}

export async function collectSkillContributions(
  accessor: ServicesAccessor,
  workDir: string,
  additionalDirs: readonly string[],
): Promise<readonly PrioritizedSkillContribution[]> {
  const { builtin, plugin, extra, user, explicit, projects } = await discoverSkillSources(accessor, [
    [workDir, ...additionalDirs],
  ]);
  const project = projects[0] ?? { skills: [], variants: [] };
  return [
    { skills: builtin, variants: builtin, priority: SKILL_SOURCE_PRIORITY.builtin },
    { skills: plugin.skills, variants: plugin.variants, priority: SKILL_SOURCE_PRIORITY.plugin },
    { skills: extra.skills, variants: extra.variants, priority: SKILL_SOURCE_PRIORITY.extra },
    { skills: user.skills, variants: user.variants, priority: SKILL_SOURCE_PRIORITY.user },
    { skills: explicit.skills, variants: explicit.variants, priority: SKILL_SOURCE_PRIORITY.user },
    { skills: project.skills, variants: project.variants, priority: SKILL_SOURCE_PRIORITY.workspace },
  ].toSorted((a, b) => a.priority - b.priority);
}

export function createSkillDisablePolicy(
  accessor: ServicesAccessor,
  contributions: readonly SkillContribution[],
): Promise<SkillDisablePolicy> {
  const knownPaths = contributions.flatMap((group) => [
    ...group.skills.map((skill) => skill.path),
    ...(group.variants ?? []).map((skill) => skill.path),
  ]);
  const hostFs = accessor.get(IHostFileSystem);
  return SkillDisablePolicy.create(
    accessor.get(IConfigService).get<SkillsConfig>(SKILLS_SECTION),
    (path) => realpathOrSelf(hostFs, path),
    knownPaths,
  );
}

export async function listProjectSkills(
  accessor: ServicesAccessor,
  workDir: string,
  additionalDirs: readonly string[],
): Promise<readonly SkillDefinition[]> {
  const contributions = await collectSkillContributions(accessor, workDir, additionalDirs);
  const catalog = new InMemorySkillCatalog(await createSkillDisablePolicy(accessor, contributions));
  for (const group of contributions) catalog.applyContribution(group);
  return catalog.listSkills();
}

import { createDecorator, IInstantiationService, type ServiceIdentifier } from '#/_base/di/instantiation';
import { ScopeActivation, registerScopedService } from '#/_base/di/scope';
import { IConfigService, ConfigTarget } from '#/app/config/config';
import { IPluginService } from '#/app/plugin/plugin';
import { LifecycleScope } from '#/app/scopes';
import { ErrorCodes, Error2 } from '#/errors';
import { SKILLS_SECTION, type SkillConfigEntry, type SkillsConfig } from '#/features/skill/catalog/configSection';
import {
  createSkillDisablePolicy,
  discoverSkillSources,
} from '#/features/skill/catalog/projectSkills';
import { normalizeSkillConfigPath, SkillDisablePolicy } from '#/features/skill/catalog/skillDisablePolicy';
import { ISkillDiscovery, type SkillDiscoveryResult } from '#/features/skill/catalog/skillDiscovery';
import { realpathOrSelf } from '#/features/skill/catalog/skillRoots';
import type { SkillDefinition } from '#/features/skill/catalog/types';
import { IHostFileSystem } from '#/os/interface/hostFileSystem';

export type SkillEntryScope = 'global' | 'project' | 'plugin' | 'builtin';

export interface SkillManagerProject {
  readonly id: string;
  readonly root: string;
  readonly additionalDirs: readonly string[];
}

export interface SkillEntry {
  readonly name: string;
  readonly description: string;
  readonly scope: SkillEntryScope;
  readonly path?: string;
  readonly projectIds: readonly string[];
  readonly projectDir?: string;
  readonly plugin?: { readonly id: string; readonly name: string };
  readonly enabled: boolean;
  readonly toggleable: boolean;
  readonly type?: string;
}

export interface ISkillManager {
  readonly _serviceBrand: undefined;
  list(projects: readonly SkillManagerProject[]): Promise<readonly SkillEntry[]>;
  setEnabled(
    path: string,
    enabled: boolean,
    projects: readonly SkillManagerProject[],
  ): Promise<SkillEntry>;
}

export const ISkillManager: ServiceIdentifier<ISkillManager> =
  createDecorator<ISkillManager>('skillManager');

const SCOPE_ORDER: readonly SkillEntryScope[] = ['global', 'project', 'plugin', 'builtin'];

interface ScopedSkill {
  readonly skill: SkillDefinition;
  readonly scope: SkillEntryScope;
  readonly projectIds: readonly string[];
}

export class SkillManager implements ISkillManager {
  declare readonly _serviceBrand: undefined;

  private mutationTail: Promise<void> = Promise.resolve();

  constructor(
    @IInstantiationService private readonly instantiation: IInstantiationService,
    @ISkillDiscovery private readonly discovery: ISkillDiscovery,
    @IPluginService private readonly plugins: IPluginService,
    @IConfigService private readonly config: IConfigService,
    @IHostFileSystem private readonly hostFs: IHostFileSystem,
  ) {}

  async list(projects: readonly SkillManagerProject[]): Promise<readonly SkillEntry[]> {
    const [sources, managed, pluginSummaries] = await Promise.all([
      this.instantiation.invokeFunction((accessor) =>
        discoverSkillSources(
          accessor,
          projects.map((project) => [project.root, ...project.additionalDirs]),
        ),
      ),
      this.plugins.managedPluginSkillRoots().then((roots) => this.discovery.discover(roots)),
      this.plugins.listPlugins(),
    ]);
    const contributions = [
      { skills: sources.builtin, variants: sources.builtin },
      sources.plugin,
      managed,
      sources.extra,
      sources.user,
      sources.explicit,
      ...sources.projects,
    ];
    const policy = await this.instantiation.invokeFunction((accessor) =>
      createSkillDisablePolicy(accessor, contributions),
    );
    const pluginNames = new Map(pluginSummaries.map((plugin) => [plugin.id, plugin.displayName]));

    const scoped: ScopedSkill[] = [
      ...sources.builtin.map((skill) => ({ skill, scope: 'builtin' as const, projectIds: [] })),
      ...[sources.plugin, managed].flatMap((result) =>
        allSkills(result).map((skill) => ({ skill, scope: 'plugin' as const, projectIds: [] })),
      ),
      ...[sources.user, sources.explicit, sources.extra].flatMap((result) =>
        allSkills(result).map((skill) => ({ skill, scope: 'global' as const, projectIds: [] })),
      ),
      ...mergeProjectSkills(projects, sources.projects),
    ];

    const seen = new Set<string>();
    const entries: SkillEntry[] = [];
    for (const item of scoped) {
      const key = `${item.scope}\0${item.skill.path}`;
      if (seen.has(key)) continue;
      seen.add(key);
      entries.push(toEntry(item, policy, pluginNames));
    }
    return entries.toSorted(
      (a, b) =>
        SCOPE_ORDER.indexOf(a.scope) - SCOPE_ORDER.indexOf(b.scope) || a.name.localeCompare(b.name),
    );
  }

  setEnabled(
    path: string,
    enabled: boolean,
    projects: readonly SkillManagerProject[],
  ): Promise<SkillEntry> {
    const run = this.mutationTail.catch(() => undefined).then(async () => {
      const target = await this.findEntry(path, projects);
      if (!target.toggleable || target.path === undefined) {
        throw new Error2(
          ErrorCodes.REQUEST_INVALID,
          `Skill "${target.name}" is provided by ${target.scope === 'plugin' ? 'a plugin' : 'Kimi Code'} and cannot be enabled or disabled on its own`,
        );
      }
      await this.writeRule({ name: target.name, path: target.path }, enabled);
      return this.findEntry(target.path, projects);
    });
    this.mutationTail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async findEntry(path: string, projects: readonly SkillManagerProject[]): Promise<SkillEntry> {
    const key = await this.pathKey(path);
    for (const entry of await this.list(projects)) {
      if (entry.path !== undefined && (await this.pathKey(entry.path)) === key) return entry;
    }
    throw new Error2(ErrorCodes.SKILL_NOT_FOUND, `Skill "${path}" was not found`);
  }

  private async writeRule(
    skill: { readonly name: string; readonly path: string },
    enabled: boolean,
  ): Promise<void> {
    await this.config.ready;
    const userValue = this.config.inspect<SkillsConfig>(SKILLS_SECTION).userValue;
    const key = await this.pathKey(skill.path);
    const kept: SkillConfigEntry[] = [];
    for (const rule of userValue?.config ?? []) {
      if (rule.path !== undefined && (await this.pathKey(rule.path)) === key) continue;
      kept.push(rule);
    }
    const disabledByRemainingRules = new SkillDisablePolicy({ config: kept }).isDisabled(skill);
    const rules =
      enabled === disabledByRemainingRules ? [...kept, { path: skill.path, enabled }] : kept;
    await this.config.replaceSections(
      { [SKILLS_SECTION]: rules.length === 0 ? {} : { config: rules } },
      ConfigTarget.User,
      {
        preserveUnknown: false,
        exactKeys: { [SKILLS_SECTION]: ['config'] },
        expectedValues: { [SKILLS_SECTION]: userValue ?? {} },
      },
    );
  }

  private async pathKey(path: string): Promise<string> {
    return normalizeSkillConfigPath(await realpathOrSelf(this.hostFs, path));
  }
}

function allSkills(result: SkillDiscoveryResult): readonly SkillDefinition[] {
  const byPath = new Map<string, SkillDefinition>();
  for (const skill of [...result.skills, ...result.variants]) {
    if (!byPath.has(skill.path)) byPath.set(skill.path, skill);
  }
  return [...byPath.values()];
}

function mergeProjectSkills(
  projects: readonly SkillManagerProject[],
  results: readonly SkillDiscoveryResult[],
): readonly ScopedSkill[] {
  const byPath = new Map<string, { skill: SkillDefinition; projectIds: string[] }>();
  results.forEach((result, index) => {
    const projectId = projects[index]?.id;
    if (projectId === undefined) return;
    for (const skill of allSkills(result)) {
      const existing = byPath.get(skill.path);
      if (existing === undefined) {
        byPath.set(skill.path, { skill, projectIds: [projectId] });
      } else if (!existing.projectIds.includes(projectId)) {
        existing.projectIds.push(projectId);
      }
    }
  });
  return [...byPath.values()].map(({ skill, projectIds }) => ({
    skill,
    scope: 'project' as const,
    projectIds,
  }));
}

function toEntry(
  item: ScopedSkill,
  policy: SkillDisablePolicy,
  pluginNames: ReadonlyMap<string, string>,
): SkillEntry {
  const { skill, scope, projectIds } = item;
  const type = skill.metadata.type;
  return {
    name: skill.name,
    description: skill.description,
    scope,
    ...(scope === 'builtin' ? {} : { path: skill.path }),
    projectIds,
    ...(scope === 'project' && skill.workspaceDir !== undefined
      ? { projectDir: skill.workspaceDir }
      : {}),
    ...(skill.plugin === undefined
      ? {}
      : { plugin: { id: skill.plugin.id, name: pluginNames.get(skill.plugin.id) ?? skill.plugin.id } }),
    enabled: !policy.isDisabled(skill),
    toggleable: scope === 'global' || scope === 'project',
    ...(type === undefined ? {} : { type }),
  };
}

registerScopedService(
  LifecycleScope.App,
  ISkillManager,
  SkillManager,
  ScopeActivation.OnDemand,
  'skill',
);

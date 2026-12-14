import { basename, dirname, join } from 'pathe';

import { createDecorator, IInstantiationService, type ServiceIdentifier } from '#/_base/di/instantiation';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IConfigService, ConfigTarget } from '#/app/config/config';
import { IPluginService } from '#/app/plugin/plugin';
import { IProjectService } from '#/app/project/project';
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

export type SkillEntrySource = 'custom' | 'plugin' | 'builtin';
export type SkillEntryScope = 'global' | 'project';

export interface SkillEntry {
  readonly name: string;
  readonly description: string;
  readonly source: SkillEntrySource;
  readonly scope: SkillEntryScope;
  readonly path?: string;
  readonly projectId?: string;
  readonly projectDir?: string;
  readonly plugin?: { readonly id: string; readonly name: string };
  readonly enabled: boolean;
  readonly toggleable: boolean;
  readonly type?: string;
}

export interface SkillListQuery {
  readonly sources?: readonly SkillEntrySource[];
  readonly scopes?: readonly SkillEntryScope[];
  readonly projectId?: string;
}

export interface ISkillManager {
  readonly _serviceBrand: undefined;
  list(query?: SkillListQuery): Promise<readonly SkillEntry[]>;
  setEnabled(path: string, enabled: boolean): Promise<SkillEntry>;
  delete(path: string): Promise<void>;
}

export const ISkillManager: ServiceIdentifier<ISkillManager> =
  createDecorator<ISkillManager>('skillManager');

const SOURCE_ORDER: readonly SkillEntrySource[] = ['custom', 'plugin', 'builtin'];
const SCOPE_ORDER: readonly SkillEntryScope[] = ['global', 'project'];

interface ScannedProject {
  readonly id: string;
  readonly root: string;
  readonly additionalDirs: readonly string[];
}

interface ClassifiedSkill {
  readonly skill: SkillDefinition;
  readonly source: SkillEntrySource;
  readonly scope: SkillEntryScope;
  readonly projectId?: string;
}

export class SkillManager implements ISkillManager {
  declare readonly _serviceBrand: undefined;

  private mutationTail: Promise<void> = Promise.resolve();

  constructor(
    @IInstantiationService private readonly instantiation: IInstantiationService,
    @ISkillDiscovery private readonly discovery: ISkillDiscovery,
    @IPluginService private readonly plugins: IPluginService,
    @IProjectService private readonly projects: IProjectService,
    @IConfigService private readonly config: IConfigService,
    @IHostFileSystem private readonly hostFs: IHostFileSystem,
    @IBootstrapService private readonly bootstrap: IBootstrapService,
  ) {}

  async list(query: SkillListQuery = {}): Promise<readonly SkillEntry[]> {
    const wantsCustom = includes(query.sources, 'custom');
    const scanned = wantsCustom && includes(query.scopes, 'project') ? await this.projectsFor(query.projectId) : [];
    const configuredBase = wantsCustom && includes(query.scopes, 'global') ? await this.projects.list() : scanned;
    const [sources, managed, pluginSummaries] = await Promise.all([
      this.instantiation.invokeFunction((accessor) =>
        discoverSkillSources(accessor, scanned.map(projectDirs), configuredBase.map(projectDirs)),
      ),
      this.plugins.managedPluginSkillRoots().then((roots) => this.discovery.discover(roots)),
      this.plugins.listPlugins(),
    ]);
    const policy = await this.instantiation.invokeFunction((accessor) =>
      createSkillDisablePolicy(accessor, [
        { skills: sources.builtin, variants: sources.builtin },
        sources.plugin,
        managed,
        sources.extra,
        sources.user,
        sources.explicit,
        ...sources.projects,
      ]),
    );
    const pluginNames = new Map(pluginSummaries.map((plugin) => [plugin.id, plugin.displayName]));

    const classified: ClassifiedSkill[] = [
      ...dedupe([sources.user, sources.explicit, sources.extra]).map((skill) => ({
        skill,
        source: 'custom' as const,
        scope: 'global' as const,
      })),
      ...scanned.flatMap((project, index) =>
        dedupe([sources.projects[index]!]).map((skill) => ({
          skill,
          source: 'custom' as const,
          scope: 'project' as const,
          projectId: project.id,
        })),
      ),
      ...dedupe([sources.plugin, managed]).map((skill) => ({
        skill,
        source: 'plugin' as const,
        scope: 'global' as const,
      })),
      ...sources.builtin.map((skill) => ({
        skill,
        source: 'builtin' as const,
        scope: 'global' as const,
      })),
    ];

    return classified
      .filter((item) => includes(query.sources, item.source) && includes(query.scopes, item.scope))
      .map((item) => toEntry(item, policy, pluginNames))
      .toSorted(
        (a, b) =>
          SOURCE_ORDER.indexOf(a.source) - SOURCE_ORDER.indexOf(b.source) ||
          SCOPE_ORDER.indexOf(a.scope) - SCOPE_ORDER.indexOf(b.scope) ||
          a.name.localeCompare(b.name) ||
          (a.projectId ?? '').localeCompare(b.projectId ?? ''),
      );
  }

  setEnabled(path: string, enabled: boolean): Promise<SkillEntry> {
    const run = this.mutationTail.catch(() => undefined).then(async () => {
      const target = await this.findEntry(path);
      if (!target.toggleable || target.path === undefined) {
        throw new Error2(
          ErrorCodes.REQUEST_INVALID,
          `Skill "${target.name}" is provided by ${target.source === 'plugin' ? 'a plugin' : 'Kimi Code'} and cannot be enabled or disabled on its own`,
        );
      }
      await this.writeRule({ name: target.name, path: target.path }, enabled);
      return this.findEntry(target.path);
    });
    this.mutationTail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  delete(path: string): Promise<void> {
    const run = this.mutationTail.catch(() => undefined).then(async () => {
      const target = await this.findEntry(path);
      if (target.source !== 'custom' || target.path === undefined) {
        throw new Error2(
          ErrorCodes.REQUEST_INVALID,
          `Skill "${target.name}" is provided by ${target.source === 'plugin' ? 'a plugin' : 'Kimi Code'} and cannot be deleted`,
        );
      }
      const skillDir = dirname(target.path);
      if (basename(target.path).toLowerCase() !== 'skill.md' || (await this.isProtectedDir(skillDir))) {
        throw new Error2(ErrorCodes.REQUEST_INVALID, `Skill path "${target.path}" cannot be deleted`);
      }
      const keys = new Set([
        await this.pathKey(target.path),
        normalizeSkillConfigPath(target.path),
        normalizeSkillConfigPath(path),
      ]);
      await this.hostFs.remove(skillDir);
      await this.clearRulesForPath(keys);
    });
    this.mutationTail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async isProtectedDir(skillDir: string): Promise<boolean> {
    const resolved = await this.pathKey(skillDir);
    const candidates = [
      this.bootstrap.homeDir,
      this.bootstrap.osHomeDir,
      join(this.bootstrap.homeDir, 'skills'),
      join(this.bootstrap.osHomeDir, '.agents', 'skills'),
      ...(await this.projects.list()).flatMap((project) => [
        project.root,
        ...project.additionalDirs,
        join(project.root, '.kimi-code', 'skills'),
        join(project.root, '.agents', 'skills'),
      ]),
    ];
    for (const candidate of candidates) {
      if ((await this.pathKey(candidate)) === resolved) return true;
    }
    return false;
  }

  private async clearRulesForPath(keys: ReadonlySet<string>): Promise<void> {
    await this.config.ready;
    const userValue = this.config.inspect<SkillsConfig>(SKILLS_SECTION).userValue;
    const kept: SkillConfigEntry[] = [];
    let removed = false;
    for (const rule of userValue?.config ?? []) {
      if (
        rule.path !== undefined &&
        (keys.has(await this.pathKey(rule.path)) || keys.has(normalizeSkillConfigPath(rule.path)))
      ) {
        removed = true;
        continue;
      }
      kept.push(rule);
    }
    if (!removed) return;
    await this.config.replaceSections(
      { [SKILLS_SECTION]: kept.length === 0 ? {} : { config: kept } },
      ConfigTarget.User,
      {
        preserveUnknown: false,
        exactKeys: { [SKILLS_SECTION]: ['config'] },
        expectedValues: { [SKILLS_SECTION]: userValue ?? {} },
      },
    );
  }

  private async projectsFor(projectId: string | undefined): Promise<readonly ScannedProject[]> {
    if (projectId === undefined) return this.projects.list();
    const project = await this.projects.get(projectId);
    if (project === undefined) {
      throw new Error2(ErrorCodes.WORKSPACE_NOT_FOUND, `project ${projectId} does not exist`);
    }
    return [project];
  }

  private async findEntry(path: string): Promise<SkillEntry> {
    const key = await this.pathKey(path);
    for (const entry of await this.list()) {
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

function projectDirs(project: ScannedProject): readonly string[] {
  return [project.root, ...project.additionalDirs];
}

function includes<T>(wanted: readonly T[] | undefined, value: T): boolean {
  return wanted === undefined || wanted.length === 0 || wanted.includes(value);
}

function dedupe(results: readonly SkillDiscoveryResult[]): readonly SkillDefinition[] {
  const byPath = new Map<string, SkillDefinition>();
  for (const result of results) {
    for (const skill of [...result.skills, ...result.variants]) {
      if (!byPath.has(skill.path)) byPath.set(skill.path, skill);
    }
  }
  return [...byPath.values()];
}

function toEntry(
  item: ClassifiedSkill,
  policy: SkillDisablePolicy,
  pluginNames: ReadonlyMap<string, string>,
): SkillEntry {
  const { skill, source, scope, projectId } = item;
  const type = skill.metadata.type;
  return {
    name: skill.name,
    description: skill.description,
    source,
    scope,
    ...(source === 'builtin' ? {} : { path: skill.path }),
    ...(projectId === undefined ? {} : { projectId }),
    ...(scope === 'project' && skill.workspaceDir !== undefined
      ? { projectDir: skill.workspaceDir }
      : {}),
    ...(skill.plugin === undefined
      ? {}
      : { plugin: { id: skill.plugin.id, name: pluginNames.get(skill.plugin.id) ?? skill.plugin.id } }),
    enabled: !policy.isDisabled(skill),
    toggleable: source === 'custom',
    ...(type === undefined ? {} : { type }),
  };
}


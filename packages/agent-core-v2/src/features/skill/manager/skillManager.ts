import { basename, dirname, isAbsolute, join, relative } from 'pathe';

import { createDecorator, IInstantiationService, type ServiceIdentifier } from '#/_base/di/instantiation';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IConfigService, ConfigTarget } from '#/app/config/config';
import { IFlagService } from '#/app/flag/flag';
import { IPluginService } from '#/features/plugin/app/plugin';
import { IProjectService } from '#/app/project/project';
import { ErrorCodes, Error2 } from '#/errors';
import { visibleBuiltinSkills } from '#/features/skill/catalog/builtin/builtin';
import { classifyTextSample } from '#/_base/text/encoding';
import {
  builtinProductSkillsEnabled,
  SKILLS_SECTION,
  type SkillConfigEntry,
  type SkillsConfig,
} from '#/features/skill/catalog/configSection';
import {
  createSkillDisablePolicy,
  discoverSkillSources,
} from '#/features/skill/catalog/projectSkills';
import { skillCatalogKey } from '#/features/skill/catalog/registry';
import { normalizeSkillConfigPath, SkillDisablePolicy } from '#/features/skill/catalog/skillDisablePolicy';
import { ISkillDiscovery, type SkillDiscoveryResult } from '#/features/skill/catalog/skillDiscovery';
import { realpathOrSelf } from '#/features/skill/catalog/skillRoots';
import { SKILL_SOURCE_PRIORITY } from '#/features/skill/catalog/skillSource';
import { normalizeSkillName, type SkillDefinition } from '#/features/skill/catalog/types';
import { IHostFileSystem } from '#/os/interface/hostFileSystem';

export type SkillEntrySource = 'custom' | 'plugin' | 'builtin';
export type SkillEntryScope = 'global' | 'project';

export interface SkillOverride {
  readonly source: SkillEntrySource;
  readonly scope?: SkillEntryScope;
  readonly projectId?: string;
  readonly plugin?: { readonly id: string; readonly name: string };
}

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
  readonly overriddenBy?: SkillOverride;
}

export interface SkillListQuery {
  readonly sources?: readonly SkillEntrySource[];
  readonly scopes?: readonly SkillEntryScope[];
  readonly projectId?: string;
}

export type SkillFileTarget =
  | { readonly path: string; readonly builtin?: undefined }
  | { readonly builtin: string; readonly path?: undefined };

export interface SkillFileEntry {
  readonly path: string;
  readonly kind: 'file' | 'directory';
}

export interface SkillFileContent {
  readonly path: string;
  readonly content: string;
  readonly encoding: 'utf-8' | 'base64';
  readonly isBinary: boolean;
  readonly size: number;
}

export interface ISkillManager {
  readonly _serviceBrand: undefined;
  list(query?: SkillListQuery): Promise<readonly SkillEntry[]>;
  listFiles(target: SkillFileTarget): Promise<readonly SkillFileEntry[]>;
  readFile(target: SkillFileTarget, file: string): Promise<SkillFileContent>;
  setEnabled(path: string, enabled: boolean): Promise<SkillEntry>;
  delete(path: string): Promise<void>;
}

export const ISkillManager: ServiceIdentifier<ISkillManager> =
  createDecorator<ISkillManager>('skillManager');

const SOURCE_ORDER: readonly SkillEntrySource[] = ['custom', 'plugin', 'builtin'];
const SCOPE_ORDER: readonly SkillEntryScope[] = ['global', 'project'];
const SKILL_FILE_IGNORE: readonly string[] = ['.git/', 'node_modules/', '__pycache__/', '.DS_Store'];
const SKILL_FILE_MAX_ENTRIES = 1000;
const SKILL_FILE_MAX_BYTES = 2 * 1024 * 1024;
const SKILL_FILE_TEXT_SAMPLE_BYTES = 8_000;
const SKILL_FILE_WALK_BUDGET_MS = 3_000;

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
  readonly priority: number;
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
    const scanned = wantsCustom && includes(query.scopes, 'project')
      ? await this.projectsFor(query.projectId)
      : query.projectId === undefined
        ? []
        : await this.projectsFor(query.projectId);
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

    const userSkills = dedupe([sources.user, sources.explicit]);
    const userPaths = new Set(userSkills.map((skill) => skill.path));
    const managedSkills = dedupe([managed]);
    const managedPaths = new Set(managedSkills.map((skill) => skill.path));
    const classified: ClassifiedSkill[] = [
      ...userSkills.map((skill) => ({
        skill,
        source: 'custom' as const,
        scope: 'global' as const,
        priority: SKILL_SOURCE_PRIORITY.user,
      })),
      ...dedupe([sources.extra])
        .filter((skill) => !userPaths.has(skill.path))
        .map((skill) => ({
          skill,
          source: 'custom' as const,
          scope: 'global' as const,
          priority: SKILL_SOURCE_PRIORITY.extra,
        })),
      ...scanned.flatMap((project, index) =>
        dedupe([sources.projects[index]!]).map((skill) => ({
          skill,
          source: 'custom' as const,
          scope: 'project' as const,
          projectId: project.id,
          priority: SKILL_SOURCE_PRIORITY.workspace,
        })),
      ),
      ...dedupe([sources.plugin])
        .filter((skill) => !managedPaths.has(skill.path))
        .map((skill) => ({
          skill,
          source: 'plugin' as const,
          scope: 'global' as const,
          priority: SKILL_SOURCE_PRIORITY.plugin,
        })),
      ...managedSkills.map((skill) => ({
        skill,
        source: 'plugin' as const,
        scope: 'global' as const,
        priority: SKILL_SOURCE_PRIORITY.managedPlugin,
      })),
      ...sources.builtin.map((skill) => ({
        skill,
        source: 'builtin' as const,
        scope: 'global' as const,
        priority: SKILL_SOURCE_PRIORITY.builtin,
      })),
    ];

    const winners = new Map<string, ClassifiedSkill>();
    for (const item of classified) {
      if (policy.isDisabled(item.skill)) continue;
      const key = skillCatalogKey(item.skill);
      const current = winners.get(key);
      if (current === undefined || item.priority > current.priority) winners.set(key, item);
    }

    return classified
      .filter((item) => includes(query.sources, item.source) && includes(query.scopes, item.scope))
      .map((item) => {
        const winner = winners.get(skillCatalogKey(item.skill));
        const override = winner !== undefined && winner.priority > item.priority
          ? toOverride(toEntry(winner, policy, pluginNames))
          : undefined;
        return toEntry(item, policy, pluginNames, override);
      })
      .toSorted(
        (a, b) =>
          SOURCE_ORDER.indexOf(a.source) - SOURCE_ORDER.indexOf(b.source) ||
          SCOPE_ORDER.indexOf(a.scope) - SCOPE_ORDER.indexOf(b.scope) ||
          a.name.localeCompare(b.name) ||
          (a.projectId ?? '').localeCompare(b.projectId ?? ''),
      );
  }

  async listFiles(target: SkillFileTarget): Promise<readonly SkillFileEntry[]> {
    if (target.builtin !== undefined) {
      await this.requireBuiltinSkill(target.builtin);
      return [{ path: 'SKILL.md', kind: 'file' }];
    }
    const root = await this.resolveSkillRoot(target.path);
    const entries: SkillFileEntry[] = [];
    await this.hostFs.walk(
      root,
      { ignore: SKILL_FILE_IGNORE, deadlineMs: Date.now() + SKILL_FILE_WALK_BUDGET_MS },
      (entry) => {
        if (entry.kind === 'symlink') return;
        entries.push({ path: entry.path, kind: entry.kind });
        if (entries.length >= SKILL_FILE_MAX_ENTRIES) return false;
      },
    );
    return entries.toSorted(compareSkillFiles);
  }

  async readFile(target: SkillFileTarget, file: string): Promise<SkillFileContent> {
    if (target.builtin !== undefined) {
      const skill = await this.requireBuiltinSkill(target.builtin);
      if (file !== 'SKILL.md') {
        throw new Error2(ErrorCodes.SKILL_NOT_FOUND, `Built-in skill "${skill.name}" has no file "${file}"`);
      }
      const text = `---\nname: ${skill.name}\ndescription: ${JSON.stringify(skill.description)}\n---\n\n${skill.content}\n`;
      return {
        path: 'SKILL.md',
        content: text,
        encoding: 'utf-8',
        isBinary: false,
        size: Buffer.byteLength(text, 'utf8'),
      };
    }
    const root = await this.resolveSkillRoot(target.path);
    const targetPath = await this.resolveSkillFile(root, file);
    let stat;
    try {
      stat = await this.hostFs.stat(targetPath);
    } catch {
      throw new Error2(ErrorCodes.SKILL_NOT_FOUND, `Skill file "${file}" was not found`);
    }
    if (!stat.isFile) {
      throw new Error2(ErrorCodes.REQUEST_INVALID, `Skill file "${file}" is not a regular file`);
    }
    if (stat.size > SKILL_FILE_MAX_BYTES) {
      throw new Error2(ErrorCodes.REQUEST_INVALID, `Skill file "${file}" is too large to preview`);
    }
    let bytes: Uint8Array;
    try {
      bytes = await this.hostFs.readBytes(targetPath);
    } catch {
      throw new Error2(ErrorCodes.SKILL_NOT_FOUND, `Skill file "${file}" cannot be read`);
    }
    const classification = classifyTextSample(bytes.subarray(0, SKILL_FILE_TEXT_SAMPLE_BYTES));
    const text = classification.isBinary || classification.encoding !== 'utf-8'
      ? undefined
      : decodeStrictUtf8(bytes);
    const isBinary = text === undefined;
    return {
      path: file,
      content: text ?? Buffer.from(bytes).toString('base64'),
      encoding: isBinary ? 'base64' : 'utf-8',
      isBinary,
      size: bytes.byteLength,
    };
  }

  private async requireBuiltinSkill(name: string): Promise<SkillDefinition> {
    await this.config.ready;
    const flags = this.instantiation.invokeFunction((accessor) => accessor.get(IFlagService));
    const key = normalizeSkillName(name);
    const skill = visibleBuiltinSkills(builtinProductSkillsEnabled(this.config), flags)
      .find((candidate) => normalizeSkillName(candidate.name) === key);
    if (skill === undefined) {
      throw new Error2(ErrorCodes.SKILL_NOT_FOUND, `Built-in skill "${name}" was not found`);
    }
    return skill;
  }

  private async resolveSkillRoot(skillMdPath: string): Promise<string> {
    if (!isAbsolute(skillMdPath) || basename(skillMdPath).toLowerCase() !== 'skill.md') {
      throw new Error2(
        ErrorCodes.REQUEST_INVALID,
        `Skill path "${skillMdPath}" must be an absolute SKILL.md path`,
      );
    }
    try {
      const stat = await this.hostFs.stat(skillMdPath);
      if (!stat.isFile) throw new Error('not a file');
      return await this.hostFs.realpath(dirname(skillMdPath));
    } catch {
      throw new Error2(ErrorCodes.SKILL_NOT_FOUND, `Skill "${skillMdPath}" was not found`);
    }
  }

  private async resolveSkillFile(root: string, file: string): Promise<string> {
    if (!isSafeRelativePath(file)) {
      throw new Error2(ErrorCodes.REQUEST_INVALID, `Invalid skill file path "${file}"`);
    }
    let real: string;
    try {
      real = await this.hostFs.realpath(join(root, file));
    } catch {
      throw new Error2(ErrorCodes.SKILL_NOT_FOUND, `Skill file "${file}" was not found`);
    }
    const rel = relative(root, real);
    if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) {
      throw new Error2(ErrorCodes.REQUEST_INVALID, `Skill file "${file}" is outside the skill directory`);
    }
    return real;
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

function isSafeRelativePath(file: string): boolean {
  if (file === '' || isAbsolute(file) || file.includes('\\') || file.includes('\0')) return false;
  return file.split('/').every((segment) => segment !== '' && segment !== '.' && segment !== '..');
}

function compareSkillFiles(a: SkillFileEntry, b: SkillFileEntry): number {
  const aSlash = a.path.lastIndexOf('/');
  const bSlash = b.path.lastIndexOf('/');
  const aParent = aSlash < 0 ? '' : a.path.slice(0, aSlash);
  const bParent = bSlash < 0 ? '' : b.path.slice(0, bSlash);
  if (aParent !== bParent) return aParent.localeCompare(bParent);
  const aName = aSlash < 0 ? a.path : a.path.slice(aSlash + 1);
  const bName = bSlash < 0 ? b.path : b.path.slice(bSlash + 1);
  if (aParent === '' && (aName === 'SKILL.md' || bName === 'SKILL.md')) {
    return aName === bName ? 0 : aName === 'SKILL.md' ? -1 : 1;
  }
  if (a.kind !== b.kind) return a.kind === 'directory' ? -1 : 1;
  return aName.localeCompare(bName);
}

function decodeStrictUtf8(bytes: Uint8Array): string | undefined {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

function toOverride(winner: SkillEntry): SkillOverride {
  return {
    source: winner.source,
    ...(winner.source === 'custom' ? { scope: winner.scope } : {}),
    ...(winner.projectId === undefined ? {} : { projectId: winner.projectId }),
    ...(winner.plugin === undefined ? {} : { plugin: winner.plugin }),
  };
}

function toEntry(
  item: ClassifiedSkill,
  policy: SkillDisablePolicy,
  pluginNames: ReadonlyMap<string, string>,
  overriddenBy?: SkillOverride,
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
    ...(overriddenBy === undefined ? {} : { overriddenBy }),
  };
}


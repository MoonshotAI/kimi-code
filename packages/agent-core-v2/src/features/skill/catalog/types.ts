export type SkillSource = 'project' | 'user' | 'extra' | 'builtin';

export type SkillScope = 'tui' | 'web';

export interface SkillMetadata {
  readonly name?: string | undefined;
  readonly description?: string | undefined;
  readonly type?: string | undefined;
  readonly whenToUse?: string | undefined;
  readonly disableModelInvocation?: boolean | undefined;
  readonly isSubSkill?: boolean | undefined;
  readonly safe?: boolean | undefined;
  readonly arguments?: readonly unknown[] | string | undefined;
  readonly [key: string]: unknown;
}

export interface SkillDefinition {
  readonly name: string;
  readonly description: string;
  readonly path: string;
  readonly dir: string;
  readonly content: string;
  readonly metadata: SkillMetadata;
  readonly source: SkillSource;
  readonly workspaceDir?: string;
  readonly plugin?: SkillPluginContext;
  readonly mermaid?: string | undefined;
  readonly d2?: string;
  readonly productSpecific?: boolean;
  readonly scopes?: readonly SkillScope[];
  readonly experimentalFlag?: string;
}

export interface SkillSummary {
  readonly name: string;
  readonly description: string;
  readonly path: string;
  readonly source: SkillSource;
  readonly workspaceDir?: string;
  readonly type?: string | undefined;
  readonly disableModelInvocation?: boolean | undefined;
  readonly isSubSkill?: boolean | undefined;
  readonly scopes?: readonly SkillScope[];
  /** Set when the skill reads what the user types after its name; empty when it does not name the parts. */
  readonly argumentNames?: readonly string[];
}

export interface SkillRoot {
  readonly path: string;
  readonly source: SkillSource;
  readonly workspaceDir?: string;
  readonly plugin?: SkillPluginContext;
  readonly scanMode?: 'directory' | 'root-skill-only';
}

export interface SkillPluginContext {
  readonly id: string;
  readonly instructions?: string;
}

export interface SkippedSkill {
  readonly path: string;
  readonly type: string;
  readonly reason: string;
}

export interface SkillCatalog {
  getSkill(name: string, path?: string): SkillDefinition | undefined;
  isDisabled(name: string, path?: string): boolean;
  getPluginSkill(pluginId: string, name: string): SkillDefinition | undefined;
  renderSkillPrompt(
    skill: SkillDefinition,
    rawArgs: string,
    context?: { readonly sessionId?: string },
  ): string;
  listDefaultSkills(): readonly SkillDefinition[];
  listSkills(): readonly SkillDefinition[];
  listInvocableSkills(): readonly SkillDefinition[];
  registerVariants(skills: readonly SkillDefinition[], options?: { readonly replace?: boolean }): void;
  getSkillRoots(): readonly string[];
  getSkippedByPolicy(): readonly SkippedSkill[];
  getModelSkillListing(): string;
}

export function normalizeSkillName(name: string): string {
  return name.toLowerCase();
}

export function isInlineSkillType(type: string | undefined): boolean {
  return type === undefined || type === 'prompt' || type === 'inline';
}

export function isUserActivatableSkillType(type: string | undefined): boolean {
  return isInlineSkillType(type) || type === 'flow';
}

export function isSupportedSkillType(type: string | undefined): boolean {
  return isUserActivatableSkillType(type) || type === 'reference';
}

export function skillArgumentNames(metadata: SkillMetadata): readonly string[] {
  const value = metadata.arguments;
  const isValidName = (name: string): boolean =>
    name.trim() !== '' && !/^\d+$/.test(name);
  if (typeof value === 'string') return value.split(/\s+/).filter(isValidName);
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string' && isValidName(item));
}

const ARGUMENT_PLACEHOLDER = /\$(?:ARGUMENTS|\d+(?!\w))/;

function summarizeArguments(skill: SkillDefinition): readonly string[] | undefined {
  const names = skillArgumentNames(skill.metadata);
  return names.length > 0 || ARGUMENT_PLACEHOLDER.test(skill.content) ? names : undefined;
}

export function summarizeSkill(skill: SkillDefinition): SkillSummary {
  return {
    name: skill.name,
    description: skill.description,
    path: skill.path,
    source: skill.source,
    workspaceDir: skill.workspaceDir,
    type: skill.metadata.type,
    disableModelInvocation: skill.metadata.disableModelInvocation,
    isSubSkill: skill.metadata.isSubSkill,
    scopes: skill.scopes,
    argumentNames: summarizeArguments(skill),
  };
}

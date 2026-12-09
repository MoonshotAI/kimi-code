import { escapeXmlAttr, escapeXmlTags } from '#/_base/utils/xml-escape';

import type {
  ModelSkillListingOptions,
  SkillCatalog,
  SkillCatalogUsage,
  SkillDefinition,
  SkillMetadata,
  SkillPluginContext,
  SkillSource,
  SkippedSkill,
} from './types';
import { isInlineSkillType, normalizeSkillName, skillSourceRank } from './types';

const LISTING_DESC_MAX = 250;
const SKILL_CATALOG_BUDGET_RATIO = 0.02;
const SKILL_CATALOG_BUDGET_CAP_TOKENS = 5_000;
const SKILL_USAGE_HALF_LIFE_MS = 30 * 24 * 60 * 60 * 1000;
const NEW_SKILL_PROTECTION_MS = 7 * 24 * 60 * 60 * 1000;
const SKILL_NAME_ONLY_NOTICE =
  'Some skill descriptions were omitted to stay within the context budget; invoke by name or read the skill file when needed.';

export function resolveSkillCatalogBudgetTokens(
  contextWindowTokens: number | undefined,
): number | undefined {
  if (contextWindowTokens === undefined || !Number.isFinite(contextWindowTokens) || contextWindowTokens <= 0) {
    return undefined;
  }
  return Math.min(Math.floor(contextWindowTokens * SKILL_CATALOG_BUDGET_RATIO), SKILL_CATALOG_BUDGET_CAP_TOKENS);
}

export class SkillNotFoundError extends Error {
  readonly skillName: string;

  constructor(skillName: string) {
    super(`Skill "${skillName}" is not registered`);
    this.name = 'SkillNotFoundError';
    this.skillName = skillName;
  }
}

export class InMemorySkillCatalog implements SkillCatalog {
  private readonly byName = new Map<string, SkillDefinition>();
  private readonly variantsByName = new Map<string, SkillDefinition[]>();
  private readonly byPluginAndName = new Map<string, SkillDefinition>();
  private readonly roots: string[] = [];
  private readonly skipped: SkippedSkill[] = [];

  registerBuiltinSkill(skill: SkillDefinition): void {
    this.register(skill.source === 'builtin' ? skill : { ...skill, source: 'builtin' });
  }

  register(skill: SkillDefinition, options: { readonly replace?: boolean } = {}): void {
    const plugin = skill.plugin;
    if (plugin !== undefined) {
      this.registerPluginSkill(skill, plugin, options);
      return;
    }
    const key = normalizeSkillName(skill.name);
    const existing = this.byName.get(key);
    if (
      options.replace === true ||
      existing === undefined ||
      skillSourceRank(skill.source) > skillSourceRank(existing.source)
    ) {
      this.byName.set(key, skill);
      this.variantsByName.set(key, [skill]);
    }
  }

  registerVariants(
    skills: readonly SkillDefinition[],
    options: { readonly replace?: boolean } = {},
  ): void {
    const grouped = new Map<string, SkillDefinition[]>();
    for (const input of skills) {
      const { key, skill } = catalogVariant(input);
      const variants = grouped.get(key) ?? [];
      if (!variants.some((variant) => variant.path === skill.path)) variants.push(skill);
      grouped.set(key, variants);
    }
    for (const [key, variants] of grouped) {
      if (options.replace === true || !this.variantsByName.has(key)) {
        this.variantsByName.set(key, variants);
      }
    }
  }

  recordSkipped(skills: readonly SkippedSkill[]): void {
    this.skipped.push(...skills);
  }

  addRoots(roots: readonly string[]): void {
    for (const root of roots) {
      if (!this.roots.includes(root)) this.roots.push(root);
    }
  }

  getSkill(name: string, path?: string): SkillDefinition | undefined {
    const key = normalizeSkillName(name);
    if (path === undefined) return this.byName.get(key);
    return this.variantsByName.get(key)?.find((skill) => skill.path === path);
  }

  getPluginSkill(pluginId: string, name: string): SkillDefinition | undefined {
    return this.byPluginAndName.get(pluginSkillKey(pluginId, name));
  }

  renderSkillPrompt(
    skill: SkillDefinition,
    rawArgs: string,
    context?: { readonly sessionId?: string },
  ): string {
    const argumentNames = skillArgumentNames(skill.metadata);
    const content = expandSkillParameters(skill.content, rawArgs, {
      skillDir: skill.dir,
      sessionId: context?.sessionId,
      argumentNames,
    });
    const verification = renderVerification(skill);
    const plugin = skill.plugin;
    if (plugin === undefined) return `${content}${verification}`;
    const instructions = plugin.instructions;
    if (instructions === undefined || instructions.trim().length === 0) {
      return `${content}${verification}`;
    }
    return (
      `<plugin-instructions plugin="${escapeXmlAttr(plugin.id)}">\n` +
      `${instructions}\n` +
      `</plugin-instructions>\n\n${content}${verification}`
    );
  }

  listDefaultSkills(): readonly SkillDefinition[] {
    return [...this.byName.values()].toSorted((a, b) => a.name.localeCompare(b.name));
  }

  listSkills(): readonly SkillDefinition[] {
    return [...this.variantsByName.values()]
      .flat()
      .toSorted((a, b) => a.name.localeCompare(b.name));
  }

  listInvocableSkills(): readonly SkillDefinition[] {
    return this.listSkills().filter(
      (skill) =>
        skill.metadata.disableModelInvocation !== true && isInlineSkillType(skill.metadata.type),
    );
  }

  getSkillRoots(): readonly string[] {
    return [...this.roots];
  }

  getSkippedByPolicy(): readonly SkippedSkill[] {
    return [...this.skipped];
  }

  getKimiSkillsDescription(): string {
    const rendered = renderGroupedSkills(this.listSkills(), formatFullSkill);
    return rendered.length === 0 ? 'No skills' : rendered;
  }

  getModelSkillListing(options?: ModelSkillListingOptions): string {
    const invocable = this.listInvocableSkills().filter((skill) => skill.metadata.isSubSkill !== true);
    if (invocable.length === 0) return '';
    const fullOutput = this.formatListing(invocable, undefined, false);
    const budgetTokens = resolveListingBudget(options);
    if (budgetTokens === undefined || estimateListingTokens(fullOutput) <= budgetTokens) {
      return fullOutput;
    }
    const expanded = selectExpandedSkills(invocable, budgetTokens, options, this.roots);
    return this.formatListing(invocable, expanded, expanded.size < invocable.length);
  }

  private formatListing(
    invocable: readonly SkillDefinition[],
    expanded: ReadonlySet<SkillDefinition> | undefined,
    includeNotice: boolean,
  ): string {
    const lines = ['DISREGARD any earlier skill listings. Current available skills:'];
    const listing = renderGroupedSkills(invocable, (skill) =>
      expanded === undefined || expanded.has(skill)
        ? formatModelSkill(skill)
        : formatModelSkillNameOnly(skill),
    );
    if (listing.length > 0) {
      lines.push(listing);
      if (includeNotice) lines.push(SKILL_NAME_ONLY_NOTICE);
      if (this.roots.length > 0) {
        lines.push('### Skill roots', ...this.roots.map((root) => `- \`${root}\``));
      }
    }
    return lines.length === 1 ? '' : lines.join('\n');
  }

  private registerPluginSkill(
    skill: SkillDefinition,
    plugin: SkillPluginContext,
    options: { readonly replace?: boolean },
  ): void {
    const prefix = `${plugin.id}:`;
    const bareName = skill.name.startsWith(prefix) ? skill.name.slice(prefix.length) : skill.name;
    const pluginKey = pluginSkillKey(plugin.id, bareName);
    if (options.replace === true || !this.byPluginAndName.has(pluginKey)) {
      this.byPluginAndName.set(pluginKey, { ...skill, name: bareName });
    }
    const qualifiedName = `${prefix}${bareName}`;
    const qualifiedKey = normalizeSkillName(qualifiedName);
    if (options.replace === true || !this.byName.has(qualifiedKey)) {
      const qualified = { ...skill, name: qualifiedName };
      this.byName.set(qualifiedKey, qualified);
      this.variantsByName.set(qualifiedKey, [qualified]);
    }
  }
}

function catalogVariant(skill: SkillDefinition): { key: string; skill: SkillDefinition } {
  const plugin = skill.plugin;
  if (plugin === undefined) return { key: normalizeSkillName(skill.name), skill };
  const prefix = `${plugin.id}:`;
  const bareName = skill.name.startsWith(prefix) ? skill.name.slice(prefix.length) : skill.name;
  const qualifiedName = `${prefix}${bareName}`;
  return {
    key: normalizeSkillName(qualifiedName),
    skill: { ...skill, name: qualifiedName },
  };
}

interface SkillExpandContext {
  readonly skillDir: string;
  readonly sessionId?: string;
  readonly argumentNames?: readonly string[];
}

function expandSkillParameters(body: string, rawArgs: string, context: SkillExpandContext): string {
  const tokens = tokenizeArgs(rawArgs);
  let content = body;

  for (let index = 0; index < (context.argumentNames?.length ?? 0); index++) {
    const name = context.argumentNames?.[index];
    if (name === undefined) continue;
    const escaped = escapeRegExp(name);
    content = content.replaceAll(
      new RegExp(`\\$${escaped}(?![\\[\\w])`, 'g'),
      escapeXmlTags(tokens[index] ?? ''),
    );
  }

  content = content
    .replaceAll(/\$ARGUMENTS\[(\d+)\]/g, (_match, indexText: string) => {
      const index = Number.parseInt(indexText, 10);
      return escapeXmlTags(tokens[index] ?? '');
    })
    .replaceAll(/\$(\d+)(?!\w)/g, (_match, indexText: string) => {
      const index = Number.parseInt(indexText, 10);
      return escapeXmlTags(tokens[index] ?? '');
    })
    .replaceAll('$ARGUMENTS', escapeXmlTags(rawArgs));

  const hasArgumentPlaceholder = content !== body;
  content = content
    .replaceAll('${KIMI_SKILL_DIR}', context.skillDir)
    .replaceAll('${KIMI_SESSION_ID}', context.sessionId ?? '');

  if (!hasArgumentPlaceholder && rawArgs.length > 0) {
    return `${content}\n\nARGUMENTS: ${escapeXmlTags(rawArgs)}`;
  }
  return content;
}

function skillArgumentNames(metadata: SkillMetadata): readonly string[] {
  const value = metadata.arguments;
  const isValidName = (name: string): boolean => name.trim() !== '' && !/^\d+$/.test(name);
  if (typeof value === 'string') return value.split(/\s+/).filter(isValidName);
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string' && isValidName(item));
}

function pluginSkillKey(pluginId: string, skillName: string): string {
  return `${pluginId}\0${normalizeSkillName(skillName)}`;
}

const SOURCE_GROUPS: ReadonlyArray<{ readonly source: SkillSource; readonly label: string }> = [
  { source: 'project', label: 'Project' },
  { source: 'user', label: 'User' },
  { source: 'extra', label: 'Extra' },
  { source: 'builtin', label: 'Built-in' },
];

function renderGroupedSkills(
  skills: readonly SkillDefinition[],
  format: (skill: SkillDefinition) => readonly string[],
): string {
  const lines: string[] = [];
  for (const group of SOURCE_GROUPS) {
    const groupSkills = skills.filter((skill) => skill.source === group.source);
    if (groupSkills.length === 0) continue;
    lines.push(`### ${group.label}`);
    for (const skill of groupSkills) {
      lines.push(...format(skill));
    }
  }
  return lines.join('\n');
}

function formatFullSkill(skill: SkillDefinition): readonly string[] {
  return [`- ${skill.name}`, `  - Path: ${skill.path}`, `  - Description: ${skill.description}`];
}

function formatModelSkill(skill: SkillDefinition): readonly string[] {
  const lines = [`- ${skill.name}: ${truncate(skill.description, LISTING_DESC_MAX)}`];
  if (typeof skill.metadata.whenToUse === 'string' && skill.metadata.whenToUse.length > 0) {
    lines.push(`  When to use: ${skill.metadata.whenToUse}`);
  }
  if (skill.workspaceDir !== undefined) lines.push(`  Workspace: ${skill.workspaceDir}`);
  return lines;
}

function formatModelSkillNameOnly(skill: SkillDefinition): readonly string[] {
  return [`- ${skill.name}`];
}

function resolveListingBudget(options: ModelSkillListingOptions | undefined): number | undefined {
  if (options === undefined) return undefined;
  if (options.maxBudgetTokens !== undefined) {
    return Number.isFinite(options.maxBudgetTokens) && options.maxBudgetTokens > 0
      ? Math.floor(options.maxBudgetTokens)
      : undefined;
  }
  return resolveSkillCatalogBudgetTokens(options.contextWindowTokens);
}

function estimateListingTokens(text: string): number {
  if (text.length === 0) return 0;
  let ascii = 0;
  let nonAscii = 0;
  for (const ch of text) {
    if ((ch.codePointAt(0) ?? 0) < 128) ascii++;
    else nonAscii++;
  }
  return Math.ceil(ascii / 3.8 + nonAscii / 1.5);
}

function decayedUsageScore(usage: SkillCatalogUsage | undefined, nowMs: number): number {
  if (usage === undefined || usage.useCount <= 0 || usage.lastUsedAtMs === undefined) return 0;
  const ageMs = Math.max(0, nowMs - usage.lastUsedAtMs);
  return usage.useCount * Math.pow(0.5, ageMs / SKILL_USAGE_HALF_LIFE_MS);
}

function isProtectedNewSkill(usage: SkillCatalogUsage | undefined, nowMs: number): boolean {
  if (usage === undefined) return false;
  return Math.max(0, nowMs - usage.firstSeenAtMs) < NEW_SKILL_PROTECTION_MS;
}

function selectExpandedSkills(
  invocable: readonly SkillDefinition[],
  budgetTokens: number,
  options: ModelSkillListingOptions | undefined,
  roots: readonly string[],
): Set<SkillDefinition> {
  const usageMap = options?.usage;
  const nowMs = options?.nowMs ?? Date.now();
  const baseLines = ['DISREGARD any earlier skill listings. Current available skills:'];
  const baseListing = renderGroupedSkills(invocable, formatModelSkillNameOnly);
  if (baseListing.length > 0) {
    baseLines.push(baseListing, SKILL_NAME_ONLY_NOTICE);
    if (roots.length > 0) {
      baseLines.push('### Skill roots', ...roots.map((root) => `- \`${root}\``));
    }
  }
  let usedTokens = estimateListingTokens(baseLines.join('\n'));
  const ranked = invocable.toSorted((a, b) => {
    const aUsage = usageMap?.get(normalizeSkillName(a.name));
    const bUsage = usageMap?.get(normalizeSkillName(b.name));
    const aScore = decayedUsageScore(aUsage, nowMs);
    const bScore = decayedUsageScore(bUsage, nowMs);
    if (aScore !== bScore) return bScore - aScore;
    const aNew = isProtectedNewSkill(aUsage, nowMs);
    const bNew = isProtectedNewSkill(bUsage, nowMs);
    if (aNew !== bNew) return aNew ? -1 : 1;
    const rankDiff = skillSourceRank(b.source) - skillSourceRank(a.source);
    if (rankDiff !== 0) return rankDiff;
    return a.name.localeCompare(b.name);
  });

  const expanded = new Set<SkillDefinition>();
  for (const skill of ranked) {
    const nameOnlyTokens = estimateListingTokens(formatModelSkillNameOnly(skill).join('\n') + '\n');
    const fullTokens = estimateListingTokens(formatModelSkill(skill).join('\n') + '\n');
    const delta = Math.max(0, fullTokens - nameOnlyTokens);
    if (usedTokens + delta <= budgetTokens) {
      expanded.add(skill);
      usedTokens += delta;
    }
  }
  return expanded;
}

const VERIFY_GUIDANCE =
  'Do not report this skill as complete until every command below has passed. ' +
  'Running the commands is the check; reviewing your own output is not a substitute.';

function renderVerification(skill: SkillDefinition): string {
  const commands = skill.metadata.verify;
  if (commands === undefined || commands.length === 0) return '';
  const lines = commands.map((command) => `- \`${command.replaceAll('`', "'")}\``);
  return `\n\n## Verification (required)\n\n${VERIFY_GUIDANCE}\n${lines.join('\n')}`;
}

const graphemeSegmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

function truncate(value: string, max: number): string {
  if (value.length <= max) return value;
  let length = 0;
  let result = '';
  for (const { segment } of graphemeSegmenter.segment(value)) {
    if (length + segment.length > max - 3) break;
    result += segment;
    length += segment.length;
  }
  return `${result}...`;
}

function tokenizeArgs(raw: string): string[] {
  const out: string[] = [];
  let current = '';
  let quote: '"' | "'" | undefined;
  let hasContent = false;

  for (const char of raw) {
    if (quote !== undefined) {
      if (char === quote) {
        quote = undefined;
      } else {
        current += char;
        hasContent = true;
      }
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      hasContent = true;
      continue;
    }
    if (/\s/.test(char)) {
      if (hasContent) {
        out.push(current);
        current = '';
        hasContent = false;
      }
      continue;
    }
    current += char;
    hasContent = true;
  }

  if (hasContent) out.push(current);
  return out;
}

function escapeRegExp(value: string): string {
  return value.replaceAll(/[\\^$.*+?()[\]{}|]/g, '\\$&');
}

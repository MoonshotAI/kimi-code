import { isAbsolute, normalize } from 'pathe';

import { isWindowsAbsolutePath } from '#/_base/utils/paths';

import type { SkillConfigEntry, SkillsConfig } from './configSection';
import { normalizeSkillName, type SkillDefinition } from './types';

interface CompiledSkillRule {
  readonly kind: 'name' | 'path';
  readonly key: string;
  readonly resolvedKey?: string;
  readonly enabled: boolean;
}

export function normalizeSkillConfigPath(value: string): string {
  const normalized = isAbsolute(value) || isWindowsAbsolutePath(value) ? normalize(value) : value;
  return isWindowsAbsolutePath(normalized) ? normalized.toLowerCase() : normalized;
}

export class SkillDisablePolicy {
  static async create(
    config: SkillsConfig,
    realpath: (path: string) => Promise<string>,
    knownPaths: readonly string[] = [],
  ): Promise<SkillDisablePolicy> {
    const entries = config?.config ?? [];
    const resolvedPathKeys = await Promise.all(
      entries.map((entry) =>
        entry.path === undefined
          ? Promise.resolve(undefined)
          : realpath(entry.path).then(normalizeSkillConfigPath),
      ),
    );
    const canonicalPaths = new Map<string, string>();
    const absolutePaths = [...new Set(knownPaths)].filter(
      (skillPath) => isAbsolute(skillPath) || isWindowsAbsolutePath(skillPath),
    );
    await Promise.all(
      absolutePaths.map(async (skillPath) => {
        const lexical = normalizeSkillConfigPath(skillPath);
        const resolved = normalizeSkillConfigPath(await realpath(skillPath));
        if (lexical !== resolved) canonicalPaths.set(lexical, resolved);
      }),
    );
    return new SkillDisablePolicy(config, resolvedPathKeys, canonicalPaths);
  }

  private readonly rules: readonly CompiledSkillRule[];
  private readonly canonicalPaths: ReadonlyMap<string, string>;

  constructor(
    config: SkillsConfig,
    resolvedPathKeys?: readonly (string | undefined)[],
    canonicalPaths: ReadonlyMap<string, string> = new Map(),
  ) {
    this.rules = (config?.config ?? []).map((entry, index) => {
      const rule = compileSkillRule(entry);
      const resolvedKey = resolvedPathKeys?.[index];
      return resolvedKey === undefined ? rule : { ...rule, resolvedKey };
    });
    this.canonicalPaths = canonicalPaths;
  }

  canonicalPath(path: string): string {
    const lexical = normalizeSkillConfigPath(path);
    return this.canonicalPaths.get(lexical) ?? lexical;
  }

  isDisabled(skill: Pick<SkillDefinition, 'name' | 'path' | 'plugin'>): boolean {
    const names = skillLookupNames(skill);
    const lexicalPath = normalizeSkillConfigPath(skill.path);
    const resolvedPath = this.canonicalPaths.get(lexicalPath) ?? lexicalPath;
    let disabled = false;
    for (const rule of this.rules) {
      const matches =
        rule.kind === 'name'
          ? names.has(rule.key)
          : rule.key === lexicalPath ||
            rule.key === resolvedPath ||
            rule.resolvedKey === resolvedPath ||
            rule.resolvedKey === lexicalPath;
      if (matches) disabled = !rule.enabled;
    }
    return disabled;
  }
}

export function skillLookupNames(
  skill: Pick<SkillDefinition, 'name' | 'plugin'>,
): ReadonlySet<string> {
  const names = new Set([normalizeSkillName(skill.name)]);
  if (skill.plugin !== undefined) {
    const prefix = `${skill.plugin.id}:`;
    const bareName = skill.name.startsWith(prefix) ? skill.name.slice(prefix.length) : skill.name;
    names.add(normalizeSkillName(bareName));
    names.add(normalizeSkillName(`${prefix}${bareName}`));
  }
  return names;
}

function compileSkillRule(entry: SkillConfigEntry): CompiledSkillRule {
  if (entry.name !== undefined) {
    return { kind: 'name', key: normalizeSkillName(entry.name), enabled: entry.enabled };
  }
  return {
    kind: 'path',
    key: normalizeSkillConfigPath(entry.path ?? ''),
    enabled: entry.enabled,
  };
}

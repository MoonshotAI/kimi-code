import { Error2, ErrorCodes } from '#/errors';

import type { ProjectRoleAccess, ProjectRoleModel, ProjectToolGroup } from './projectTypes';

export interface RoleAccessChange {
  readonly off?: readonly ProjectToolGroup[];
  /** Takes a limit back. */
  readonly allow?: readonly ProjectToolGroup[];
  readonly servers?: ProjectRoleAccess['servers'];
  readonly newServers?: boolean;
}

export const MAX_ROLE_MODELS = 20;

export const PROJECT_TOOL_GROUPS: readonly ProjectToolGroup[] = [
  'read',
  'edit',
  'commands',
  'browser',
  'web',
  'helpers',
];

/** For a role whose choice of tools cannot be read: a permission that is unclear is no permission. */
export const NO_ACCESS: ProjectRoleAccess = { off: PROJECT_TOOL_GROUPS, servers: {}, newServers: false };

/** The list in a role file; files of earlier versions have one `model` with one `thinking` level. */
export function readRoleModels(fields: Readonly<Record<string, unknown>>): readonly ProjectRoleModel[] {
  const stored = fields['models'];
  if (stored !== undefined && stored !== null) {
    const entries: readonly unknown[] = Array.isArray(stored) ? stored : [stored];
    return withoutRepeats(entries.flatMap(readModel));
  }
  const model = textOf(fields['model']);
  if (model === undefined) return [];
  const thinking = textOf(fields['thinking']);
  return [fixedModel(model, thinking)];
}

export function fixedModel(model: string, thinking: string | undefined): ProjectRoleModel {
  return thinking === undefined ? { model } : { model, from: thinking, to: thinking };
}

/** A list of models; `thinking` is the level of a setting that names no model. */
export interface ModelChoice {
  readonly models: readonly ProjectRoleModel[];
  readonly thinking?: string;
}

export interface ModelChoiceChange {
  readonly models?: readonly ProjectRoleModel[] | null;
  readonly model?: string | null;
  readonly thinking?: string | null;
}

/** `model` and `thinking` are the short form: they replace the list by one entry with one level. */
export function changeModelChoice(present: ModelChoice, change: ModelChoiceChange): ModelChoice {
  if (change.models !== undefined) return { models: requireRoleModels(change.models ?? []) };
  if (change.model === undefined && change.thinking === undefined) return present;
  const model = change.model === undefined ? present.models[0]?.model : textOf(change.model);
  const thinking = change.thinking === undefined ? thinkingOfChoice(present) : textOf(change.thinking);
  if (model !== undefined) return { models: [fixedModel(model, thinking)] };
  return { models: [], ...(thinking === undefined ? {} : { thinking }) };
}

/** What the short form `thinking` says: the highest level of the first entry. */
export function thinkingOfChoice({ models, thinking }: ModelChoice): string | undefined {
  return models.length === 0 ? thinking : (models[0]!.to ?? models[0]!.from);
}

export function requireRoleModels(models: readonly ProjectRoleModel[]): readonly ProjectRoleModel[] {
  const read = models.map((entry) => {
    const [model] = readModel(entry);
    if (model === undefined) throw new Error2(ErrorCodes.REQUEST_INVALID, 'A model of a role needs a model id');
    return model;
  });
  return withoutRepeats(read);
}

/** Absent means everything; whatever cannot be read is not allowed. */
export function readRoleAccess(value: unknown): ProjectRoleAccess | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value) || !Array.isArray(value['off'] ?? []) || !isRecord(value['servers'] ?? {})) return NO_ACCESS;
  const off = ((value['off'] ?? []) as readonly unknown[]).map((group) => String(group).trim().toLowerCase());
  if (off.some((group) => !PROJECT_TOOL_GROUPS.some((known) => known === group))) return NO_ACCESS;
  const servers = Object.entries((value['servers'] ?? {}) as Readonly<Record<string, unknown>>);
  return {
    off: PROJECT_TOOL_GROUPS.filter((group) => off.includes(group)),
    servers: Object.fromEntries(servers.map(([name, choice]) => [name, readServerChoice(choice)])),
    newServers: value['newServers'] === true,
  };
}

/** Changes only what it names. */
export function changeRoleAccess(
  present: ProjectRoleAccess | undefined,
  { off = [], allow = [], servers = {}, newServers }: RoleAccessChange,
): ProjectRoleAccess {
  const both = off.find((group) => allow.includes(group));
  if (both !== undefined) {
    throw new Error2(ErrorCodes.REQUEST_INVALID, `"${both}" cannot be both allowed and not allowed`);
  }
  const old = present ?? { off: [], servers: {}, newServers: true };
  return {
    off: PROJECT_TOOL_GROUPS.filter((group) => off.includes(group) || (old.off.includes(group) && !allow.includes(group))),
    servers: { ...old.servers, ...servers },
    newServers: newServers ?? old.newServers,
  };
}

export function allowsEverything(access: ProjectRoleAccess): boolean {
  return access.off.length === 0 && access.newServers && Object.values(access.servers).every((choice) => choice === 'all');
}

/** One line for each model, for the record of what changed in a role. */
export function describeRoleModels(models: readonly ProjectRoleModel[]): string {
  return models
    .map(({ model, from, to }) => {
      const levels = [...new Set([from, to])].filter((level) => level !== undefined);
      return levels.length === 0 ? model : `${model} · ${levels.join('–')}`;
    })
    .join('\n');
}

export function describeRoleAccess(access: ProjectRoleAccess | undefined): string {
  if (access === undefined) return '';
  const servers = Object.entries(access.servers)
    .toSorted(([a], [b]) => a.localeCompare(b))
    .map(([name, choice]) => `${name}: ${typeof choice === 'string' ? choice : choice.join(', ')}`);
  return [
    ...(access.off.length === 0 ? [] : [`off: ${access.off.join(', ')}`]),
    ...servers,
    `new servers: ${access.newServers ? 'all' : 'none'}`,
  ].join('\n');
}

function readServerChoice(value: unknown): 'all' | 'none' | readonly string[] {
  if (value === 'all') return 'all';
  if (!Array.isArray(value)) return 'none';
  return [...new Set(value.filter((tool): tool is string => typeof tool === 'string' && tool.length > 0))];
}

function readModel(value: unknown): readonly ProjectRoleModel[] {
  if (typeof value === 'string') return readModel({ model: value });
  if (!isRecord(value)) return [];
  const model = textOf(value['model']);
  if (model === undefined) return [];
  const from = textOf(value['from']);
  const to = textOf(value['to']);
  return [{ model, ...(from === undefined ? {} : { from }), ...(to === undefined ? {} : { to }) }];
}

function withoutRepeats(models: readonly ProjectRoleModel[]): readonly ProjectRoleModel[] {
  return models.filter((entry, index) => models.findIndex(({ model }) => model === entry.model) === index);
}

function textOf(value: unknown): string | undefined {
  if (typeof value === 'number') return String(value);
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

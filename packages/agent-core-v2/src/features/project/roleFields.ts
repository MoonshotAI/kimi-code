import { Error2, ErrorCodes } from '#/errors';

import type { ProjectRoleAccess, ProjectRoleModel, ProjectToolGroup } from './projectTypes';
import { THREAD_PROJECT_TOOL_NAMES } from './threadToolNames';

export interface RoleAccessChange {
  /** Group names or tool names. */
  readonly off?: readonly string[];
  /** Takes a limit back: group names or tool names. */
  readonly allow?: readonly string[];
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

export const BUILT_IN_BROWSER_TOOL = 'mcp__desktop_browser__run';

/**
 * The built-in tools of a sub-session and its helper agents that a role has a switch for, in the order they are shown.
 * A tool without a group stands on its own.
 */
export const ROLE_TOOLS: readonly { readonly name: string; readonly group?: ProjectToolGroup }[] = [
  { name: 'Read', group: 'read' },
  { name: 'Grep', group: 'read' },
  { name: 'Glob', group: 'read' },
  { name: 'ReadMediaFile', group: 'read' },
  { name: 'Write', group: 'edit' },
  { name: 'Edit', group: 'edit' },
  { name: 'Bash', group: 'commands' },
  { name: BUILT_IN_BROWSER_TOOL, group: 'browser' },
  { name: 'WebSearch', group: 'web' },
  { name: 'FetchURL', group: 'web' },
  { name: 'Agent', group: 'helpers' },
  { name: 'Skill' },
  { name: 'AskUserQuestion' },
  { name: 'NotifyUser' },
  { name: 'CronCreate' },
  { name: 'CronList' },
  { name: 'CronDelete' },
];

/** Tools that have no switch but belong to a group: a group that is off blocks them too. */
const ALSO_IN_GROUP: readonly (readonly [string, ProjectToolGroup])[] = [
  ['NotebookEdit', 'edit'],
  ['AgentSwarm', 'helpers'],
];

export const GROUP_OF_TOOL: ReadonlyMap<string, ProjectToolGroup> = new Map([
  ...ROLE_TOOLS.flatMap(({ name, group }) => (group === undefined ? [] : [[name, group] as const])),
  ...ALSO_IN_GROUP,
]);

/** Without these a sub-session cannot report, finish a turn, or watch and stop what it started; no role turns them off. */
const ALWAYS_ALLOWED_TOOLS: ReadonlySet<string> = new Set([
  ...THREAD_PROJECT_TOOL_NAMES,
  'TaskList',
  'TaskOutput',
  'TaskStop',
  'WaitFor',
]);

/** For a role whose choice of tools cannot be read: a permission that is unclear is no permission. */
export const NO_ACCESS: ProjectRoleAccess = {
  off: PROJECT_TOOL_GROUPS,
  offTools: ROLE_TOOLS.filter(({ group }) => group === undefined).map(({ name }) => name),
  servers: {},
  newServers: false,
};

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

/** Absent means everything; whatever cannot be read is not allowed. A tool name that is not known stays off. */
export function readRoleAccess(value: unknown): ProjectRoleAccess | undefined {
  if (value === undefined) return undefined;
  if (
    !isRecord(value) ||
    !Array.isArray(value['off'] ?? []) ||
    !Array.isArray(value['offTools'] ?? []) ||
    !isRecord(value['servers'] ?? {})
  ) {
    return NO_ACCESS;
  }
  const off = ((value['off'] ?? []) as readonly unknown[]).map((group) => String(group).trim().toLowerCase());
  if (off.some((group) => !isToolGroup(group))) return NO_ACCESS;
  const offTools = (value['offTools'] ?? []) as readonly unknown[];
  if (offTools.some((tool) => typeof tool !== 'string' || tool.trim() === '')) return NO_ACCESS;
  const servers = Object.entries((value['servers'] ?? {}) as Readonly<Record<string, unknown>>);
  return withToolsOff(
    off as readonly ProjectToolGroup[],
    (offTools as readonly string[]).map((tool) => tool.trim()),
    Object.fromEntries(servers.map(([name, choice]) => [name, readServerChoice(choice)])),
    value['newServers'] === true,
  );
}

/** Changes only what it names. Allowing one tool of a group that is off leaves the other tools of the group off. */
export function changeRoleAccess(
  present: ProjectRoleAccess | undefined,
  { off = [], allow = [], servers = {}, newServers }: RoleAccessChange,
): ProjectRoleAccess {
  const offNames = off.map(requireToolName);
  const allowNames = allow.map(requireToolName);
  const both = offNames.find((name) => allowNames.some((allowed) => allowed === name || GROUP_OF_TOOL.get(name) === allowed));
  if (both !== undefined) {
    throw new Error2(ErrorCodes.REQUEST_INVALID, `"${both}" cannot be both allowed and not allowed`);
  }
  const old = present ?? { off: [], servers: {}, newServers: true };
  const groups = new Set<ProjectToolGroup>(old.off);
  const tools = new Set<string>(old.offTools ?? []);
  for (const name of offNames) {
    if (isToolGroup(name)) groups.add(name);
    else tools.add(name);
  }
  for (const name of allowNames) {
    if (isToolGroup(name)) {
      groups.delete(name);
      for (const tool of switchesOf(name)) tools.delete(tool);
      continue;
    }
    tools.delete(name);
    const group = GROUP_OF_TOOL.get(name);
    if (group === undefined || !groups.has(group)) continue;
    groups.delete(group);
    for (const tool of switchesOf(group)) if (tool !== name) tools.add(tool);
  }
  return withToolsOff([...groups], [...tools], { ...old.servers, ...servers }, newServers ?? old.newServers);
}

export function allowsEverything(access: ProjectRoleAccess): boolean {
  return (
    access.off.length === 0 &&
    (access.offTools ?? []).length === 0 &&
    access.newServers &&
    Object.values(access.servers).every((choice) => choice === 'all')
  );
}

/** A group whose switched tools are all off is stored as the group, so that it also covers what it has no switch for. */
function withToolsOff(
  off: readonly ProjectToolGroup[],
  tools: readonly string[],
  servers: ProjectRoleAccess['servers'],
  newServers: boolean,
): ProjectRoleAccess {
  const named = [...new Set(tools)].filter((tool) => !ALWAYS_ALLOWED_TOOLS.has(tool));
  const groups = PROJECT_TOOL_GROUPS.filter(
    (group) => off.includes(group) || switchesOf(group).every((tool) => named.includes(tool)),
  );
  const covered = (tool: string): boolean => {
    const group = GROUP_OF_TOOL.get(tool);
    return group !== undefined && groups.includes(group);
  };
  const offTools = [
    ...ROLE_TOOLS.map(({ name }) => name).filter((name) => named.includes(name)),
    ...named.filter((tool) => !ROLE_TOOLS.some(({ name }) => name === tool)),
  ].filter((tool) => !covered(tool));
  return { off: groups, ...(offTools.length === 0 ? {} : { offTools }), servers, newServers };
}

function switchesOf(group: ProjectToolGroup): readonly string[] {
  return ROLE_TOOLS.filter((tool) => tool.group === group).map(({ name }) => name);
}

function isToolGroup(name: string): name is ProjectToolGroup {
  return PROJECT_TOOL_GROUPS.some((group) => group === name);
}

/** A group name, or the name of a tool that has a switch; upper or lower case does not matter. */
function requireToolName(value: string): string {
  const name = value.trim();
  const group = name.toLowerCase();
  if (isToolGroup(group)) return group;
  const tool = ROLE_TOOLS.map((entry) => entry.name).find((known) => known.toLowerCase() === group);
  if (tool !== undefined) return tool;
  const always = [...ALWAYS_ALLOWED_TOOLS].find((known) => known.toLowerCase() === group);
  if (always !== undefined) {
    throw new Error2(ErrorCodes.REQUEST_INVALID, `${always} cannot be turned off: sub-sessions need it to work.`);
  }
  throw new Error2(
    ErrorCodes.REQUEST_INVALID,
    `"${name}" is neither a group nor a tool that a role can turn off. Groups: ${PROJECT_TOOL_GROUPS.join(', ')}. Tools: ${ROLE_TOOLS.map((entry) => entry.name).join(', ')}.`,
  );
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
  const offTools = access.offTools ?? [];
  return [
    ...(access.off.length === 0 ? [] : [`off: ${access.off.join(', ')}`]),
    ...(offTools.length === 0 ? [] : [`off tools: ${offTools.join(', ')}`]),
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

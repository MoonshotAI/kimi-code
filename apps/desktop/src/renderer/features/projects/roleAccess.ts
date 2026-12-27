import type { AppProjectRoleAccess, AppProjectToolGroup } from '../../core/api';
import { BROWSER_TOOL_NAME } from '../../core/lib/browserToolName';

export type ServerAccess = AppProjectRoleAccess['servers'][string];
export type ServerMode = 'all' | 'some' | 'none';

export const TOOL_GROUPS: readonly AppProjectToolGroup[] = ['read', 'edit', 'commands', 'browser', 'web', 'helpers'];

export interface RoleTool {
  id: string;
  name: string;
  group?: AppProjectToolGroup;
}

export const ROLE_TOOLS: readonly RoleTool[] = [
  { id: 'read', name: 'Read', group: 'read' },
  { id: 'grep', name: 'Grep', group: 'read' },
  { id: 'glob', name: 'Glob', group: 'read' },
  { id: 'readMediaFile', name: 'ReadMediaFile', group: 'read' },
  { id: 'write', name: 'Write', group: 'edit' },
  { id: 'edit', name: 'Edit', group: 'edit' },
  { id: 'bash', name: 'Bash', group: 'commands' },
  { id: 'browser', name: BROWSER_TOOL_NAME, group: 'browser' },
  { id: 'webSearch', name: 'WebSearch', group: 'web' },
  { id: 'fetchUrl', name: 'FetchURL', group: 'web' },
  { id: 'agent', name: 'Agent', group: 'helpers' },
  { id: 'skill', name: 'Skill' },
  { id: 'askUserQuestion', name: 'AskUserQuestion' },
  { id: 'notifyUser', name: 'NotifyUser' },
  { id: 'cronCreate', name: 'CronCreate' },
  { id: 'cronList', name: 'CronList' },
  { id: 'cronDelete', name: 'CronDelete' },
];

export const SEARCH_FROM = 9;
export const TOOLS_SHOWN = 12;

export function fullAccess(): AppProjectRoleAccess {
  return { off: [], servers: {}, newServers: true };
}

export function isReadOnlyAccess(access: AppProjectRoleAccess | undefined): boolean {
  return access !== undefined && access.off.includes('edit') && access.off.includes('commands');
}

export function commandsCanEdit(access: AppProjectRoleAccess): boolean {
  const edits = ROLE_TOOLS.filter((tool) => tool.group === 'edit');
  return edits.some((tool) => !isToolOn(access, tool)) && ROLE_TOOLS.filter((tool) => tool.group === 'commands').every((tool) => isToolOn(access, tool));
}

export function serverAccess(access: AppProjectRoleAccess, name: string): ServerAccess {
  if (Object.hasOwn(access.servers, name)) return access.servers[name]!;
  return access.newServers ? 'all' : 'none';
}

export function modeOf(value: ServerAccess): ServerMode {
  return typeof value === 'string' ? value : 'some';
}

const toolsOf = (group: AppProjectToolGroup): string[] => ROLE_TOOLS.filter((tool) => tool.group === group).map((tool) => tool.name);

export function isToolOn(access: AppProjectRoleAccess, tool: RoleTool): boolean {
  return !(tool.group !== undefined && access.off.includes(tool.group)) && !(access.offTools ?? []).includes(tool.name);
}

export function withToolsOff(access: AppProjectRoleAccess, groups: readonly AppProjectToolGroup[], tools: readonly string[]): AppProjectRoleAccess {
  const named = [...new Set(tools)];
  const off = TOOL_GROUPS.filter((group) => groups.includes(group) || toolsOf(group).every((name) => named.includes(name)));
  const known = ROLE_TOOLS.map((tool) => tool.name);
  const offTools = [...known.filter((name) => named.includes(name)), ...named.filter((name) => !known.includes(name))].filter(
    (name) => !off.some((group) => toolsOf(group).includes(name)),
  );
  return { off, ...(offTools.length === 0 ? {} : { offTools }), servers: access.servers, newServers: access.newServers };
}

export function withRoleTool(access: AppProjectRoleAccess, tool: RoleTool, on: boolean): AppProjectRoleAccess {
  const groupOff = tool.group !== undefined && access.off.includes(tool.group);
  const groups = access.off.filter((group) => !(on && group === tool.group));
  const spelled = groupOff && on ? toolsOf(tool.group!) : [];
  const tools = [...(access.offTools ?? []), ...spelled].filter((name) => (on ? name !== tool.name : true));
  return withToolsOff(access, groups, on ? tools : [...tools, tool.name]);
}

function spelledOut(access: AppProjectRoleAccess, known: readonly string[]): AppProjectRoleAccess['servers'] {
  return { ...access.servers, ...Object.fromEntries(known.map((name) => [name, serverAccess(access, name)])) };
}

export function withServer(
  access: AppProjectRoleAccess,
  name: string,
  value: ServerAccess,
  known: readonly string[],
  newServersChosen: boolean,
): AppProjectRoleAccess {
  const unlimited = Object.values(access.servers).every((item) => item === 'all');
  const firstLimit = unlimited && value !== 'all' && !newServersChosen;
  return {
    ...access,
    servers: { ...spelledOut(access, known), [name]: value },
    newServers: firstLimit ? false : access.newServers,
  };
}

export function withNewServers(access: AppProjectRoleAccess, newServers: boolean, known: readonly string[]): AppProjectRoleAccess {
  return { ...access, servers: spelledOut(access, known), newServers };
}

export function withTool(chosen: ServerAccess, tool: string, tools: readonly string[]): ServerAccess {
  const before = chosen === 'all' ? tools : chosen === 'none' ? [] : chosen;
  const next = before.includes(tool) ? before.filter((name) => name !== tool) : [...before, tool];
  if (next.length === 0) return 'none';
  if (tools.every((name) => next.includes(name))) return 'all';
  return [...tools.filter((name) => next.includes(name)), ...next.filter((name) => !tools.includes(name))];
}

export function accessKey(access: AppProjectRoleAccess): string {
  const limits = Object.entries(access.servers)
    .filter(([, value]) => value !== (access.newServers ? 'all' : 'none'))
    .map(([name, value]) => [name, typeof value === 'string' ? value : value.toSorted()] as const)
    .toSorted(([a], [b]) => (a < b ? -1 : 1));
  const tools = withToolsOff(access, access.off, access.offTools ?? []);
  return JSON.stringify([tools.off, (tools.offTools ?? []).toSorted(), limits, access.newServers]);
}

export function isFullAccess(access: AppProjectRoleAccess): boolean {
  return accessKey(access) === accessKey(fullAccess());
}

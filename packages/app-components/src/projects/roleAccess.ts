import type { AppProjectRoleAccess, AppProjectToolGroup } from '@moonshot-ai/app-core/api';

export type ServerAccess = AppProjectRoleAccess['servers'][string];
export type ServerMode = 'all' | 'some' | 'none';

export const TOOL_GROUPS: readonly AppProjectToolGroup[] = ['read', 'edit', 'commands', 'browser', 'web', 'helpers'];

export const SEARCH_FROM = 9;
export const TOOLS_SHOWN = 12;

export function fullAccess(): AppProjectRoleAccess {
  return { off: [], servers: {}, newServers: true };
}

export function isReadOnlyAccess(access: AppProjectRoleAccess | undefined): boolean {
  return access !== undefined && access.off.includes('edit') && access.off.includes('commands');
}

export function serverAccess(access: AppProjectRoleAccess, name: string): ServerAccess {
  if (Object.hasOwn(access.servers, name)) return access.servers[name]!;
  return access.newServers ? 'all' : 'none';
}

export function modeOf(value: ServerAccess): ServerMode {
  return typeof value === 'string' ? value : 'some';
}

export function withGroup(access: AppProjectRoleAccess, group: AppProjectToolGroup, on: boolean): AppProjectRoleAccess {
  return { ...access, off: TOOL_GROUPS.filter((item) => (item === group ? !on : access.off.includes(item))) };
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
  return JSON.stringify([TOOL_GROUPS.filter((group) => access.off.includes(group)), limits, access.newServers]);
}

export function isFullAccess(access: AppProjectRoleAccess): boolean {
  return accessKey(access) === accessKey(fullAccess());
}

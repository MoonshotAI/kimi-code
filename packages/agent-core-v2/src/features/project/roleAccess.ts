import { isToolActive } from '#/agent/toolPolicy/evaluate';
import type { McpToolOrigin } from '#/mcpCore/tool-naming';
import { isMcpToolName } from '#/tool/toolContract';

import type { ProjectRoleAccess, ProjectToolGroup, RoleLimits } from './projectTypes';
import { GROUP_OF_TOOL, PROJECT_TOOL_GROUPS } from './roleFields';

export { BUILT_IN_BROWSER_TOOL } from './roleFields';

const GROUP_TEXT: Readonly<Record<ProjectToolGroup, string>> = {
  read: 'read files',
  edit: 'edit files',
  commands: 'run commands',
  browser: 'use the browser',
  web: 'search the web',
  helpers: 'start helper agents',
};

export interface CalledTool {
  readonly name: string;
  /** Where an MCP tool comes from; undefined when that is not known. */
  readonly origin?: McpToolOrigin;
}

/** Without editing and without commands a role may change nothing in the workspace, by no tool at all. */
export function allowsNoChanges(access: ProjectRoleAccess | undefined): boolean {
  return access?.off.includes('edit') === true && access.off.includes('commands');
}

/** The refusal for a template that may change nothing; it names the template. */
export function noChangesRefusal(roleName: string | undefined): string {
  const role = roleName === undefined ? 'The template of this thread' : `The template "${roleName}"`;
  return `${role} can't edit files or run commands. You may read workspace files, write notes to the project's memory folder, and put a finished result into Outcome with AddToOutcome, as a file name and its text.`;
}

/** Says why the template does not allow a call; undefined when it does. */
export function refusedByRole({ access, tools }: RoleLimits, called: CalledTool): string | undefined {
  if (access?.offTools?.includes(called.name) === true) {
    return `The template of this thread does not allow the tool ${called.name}.`;
  }
  const group = GROUP_OF_TOOL.get(called.name);
  const isMcp = group === undefined && isMcpToolName(called.name);
  if (group === undefined && !isMcp) return undefined;
  if (tools !== undefined && !isToolActive({ tools }, called.name, isMcpToolName(called.name) ? 'mcp' : 'builtin')) {
    return `The template of this thread does not allow the tool ${called.name}.`;
  }
  if (access === undefined) return undefined;
  if (group !== undefined) {
    return access.off.includes(group) ? `The template of this thread may not ${GROUP_TEXT[group]}.` : undefined;
  }
  return allowsMcpTool(access, called.origin)
    ? undefined
    : `The template of this thread does not allow ${called.origin === undefined ? called.name : `this tool of the MCP server "${called.origin.server}"`}.`;
}

export function describeRoleLimits(access: ProjectRoleAccess | undefined): readonly string[] {
  if (access === undefined) return [];
  const servers = Object.entries(access.servers).toSorted(([a], [b]) => a.localeCompare(b));
  const listed = servers.map(([name, choice]) =>
    choice === 'all' ? `${name}: all tools` : choice === 'none' || choice.length === 0 ? `${name}: none` : `${name}: only ${choice.join(', ')}`,
  );
  const off = PROJECT_TOOL_GROUPS.filter((group) => access.off.includes(group)).map((group) => GROUP_TEXT[group]);
  const offTools = access.offTools ?? [];
  const limitsServers = !access.newServers || listed.some((line) => !line.endsWith(': all tools'));
  return [
    ...(off.length === 0 ? [] : [`Your role does not allow you to ${off.join(', ')}. Your helper agents may not do it either.`]),
    ...(offTools.length === 0
      ? []
      : [`Your role does not allow the tools ${offTools.join(', ')}. Your helper agents may not use them either.`]),
    ...(limitsServers
      ? [`MCP servers your role allows: ${[...listed, `any other server: ${access.newServers ? 'all tools' : 'none'}`].join('; ')}.`]
      : []),
  ];
}

function allowsMcpTool(access: ProjectRoleAccess, origin: McpToolOrigin | undefined): boolean {
  if (origin === undefined) return access.newServers && Object.keys(access.servers).length === 0;
  const choice = Object.hasOwn(access.servers, origin.server) ? access.servers[origin.server]! : undefined;
  if (choice === undefined) return access.newServers;
  if (typeof choice === 'string') return choice === 'all';
  return origin.tool !== undefined && choice.includes(origin.tool);
}

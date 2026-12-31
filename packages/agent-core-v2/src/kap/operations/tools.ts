import { IAgentToolPolicyService } from '#/agent/toolPolicy/toolPolicy';
import { IAgentToolRegistryService } from '#/agent/toolRegistry/toolRegistry';
import { ISessionIndex } from '#/app/sessionIndex/sessionIndex';
import { getLiveSessionById, resumeSessionById } from '#/app/sessionManager/sessionLookup';
import type { ToolInfo, ToolSource } from '#/tool/toolContract';

import { ensureMainAgent } from '../mainAgent';
import type { ListToolsResponse } from '../protocol/rest-tool';
import type { ToolDescriptor } from '../protocol/tool';
import type { KapOperationContext } from './context';

type ToolContext = Pick<KapOperationContext, 'core'>;
type Core = ToolContext['core'];

const MCP_NAME_PREFIX = 'mcp__';
const MCP_NAME_SEPARATOR = '__';

/**
 * The tools of a session's main agent and whether each is active. Without a
 * `session_id` the most recently created session is used when it is live;
 * with no such session the list is empty.
 */
export async function listTools(
  { core }: ToolContext,
  query: { readonly session_id?: string } = {},
): Promise<ListToolsResponse> {
  const agent = await resolveEffectiveAgent(core, query.session_id);
  if (agent === undefined) return { tools: [] };
  const registry = agent.accessor.get(IAgentToolRegistryService);
  const policy = agent.accessor.get(IAgentToolPolicyService);
  return { tools: registry.list().map((info) => toProtocolTool(info, policy.isToolActive(info.name, info.source))) };
}

async function resolveEffectiveAgent(core: Core, sessionId: string | undefined) {
  const session =
    sessionId !== undefined
      ? await resumeSessionById(core.accessor, sessionId)
      : await mostRecentLiveSession(core);
  return session === undefined ? undefined : ensureMainAgent(session);
}

async function mostRecentLiveSession(core: Core) {
  const page = await core.accessor.get(ISessionIndex).listRecent({});
  const [first, ...rest] = page.items;
  if (first === undefined) return undefined;
  let newest = first;
  for (const item of rest) {
    if (item.createdAt > newest.createdAt) newest = item;
  }
  return getLiveSessionById(core.accessor, newest.id);
}

const PROTOCOL_SOURCES: Readonly<Record<ToolSource, ToolDescriptor['source']>> = {
  builtin: 'builtin',
  user: 'skill',
  mcp: 'mcp',
};

function parseMcpServerId(toolName: string): string | undefined {
  if (!toolName.startsWith(MCP_NAME_PREFIX)) return undefined;
  const rest = toolName.slice(MCP_NAME_PREFIX.length);
  const sep = rest.indexOf(MCP_NAME_SEPARATOR);
  if (sep <= 0) return undefined;
  return rest.slice(0, sep);
}

function toProtocolTool(info: ToolInfo, active: boolean): ToolDescriptor {
  const source = PROTOCOL_SOURCES[info.source];
  const base: ToolDescriptor = {
    name: info.name,
    description: info.description,
    input_schema: null,
    source,
    active,
  };
  if (source === 'mcp') {
    const serverId = parseMcpServerId(info.name);
    if (serverId !== undefined) return { ...base, mcp_server_id: serverId };
  }
  return base;
}

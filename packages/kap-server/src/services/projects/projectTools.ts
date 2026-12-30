import {
  IMcpManagementService,
  ISessionManager,
  type KimiProjectMeta,
  type Scope,
} from '@moonshot-ai/agent-core-v2';
import { ISessionMcpHandle } from '@moonshot-ai/agent-core-v2/features/mcp/session/sessionMcpHandle';
import type { McpConnectionView } from '@moonshot-ai/agent-core-v2/mcpCore/connection-manager';

import type { ProjectToolServer } from '../../protocol/rest-project';

export async function projectToolServers(core: Scope, project: KimiProjectMeta): Promise<ProjectToolServer[]> {
  const connections = openConnections(core, project.coordinatorSessionId);
  const servers = connections === undefined ? await configuredServers(core, project.workspacePath) : connectedServers(connections);
  return servers.toSorted((a, b) => a.name.localeCompare(b.name));
}

function openConnections(core: Scope, sessionId: string | undefined): McpConnectionView | undefined {
  if (sessionId === undefined) return undefined;
  return core.accessor.get(ISessionManager).get(sessionId)?.accessor.get(ISessionMcpHandle).connectionManager;
}

function connectedServers(connections: McpConnectionView): ProjectToolServer[] {
  return connections.list().flatMap(({ name, status }) => {
    if (status === 'removed' || status === 'disabled') return [];
    const resolved = connections.resolved(name);
    const tools = (resolved?.tools ?? []).filter((tool) => resolved?.enabledNames.has(tool.name) === true);
    return [
      {
        name,
        status: status === 'needs-auth' ? 'needs_auth' : status === 'pending' ? 'disconnected' : status,
        tools: tools.map((tool) => ({ name: tool.name, description: tool.description || undefined })),
      },
    ];
  });
}

async function configuredServers(core: Scope, folder: string | undefined): Promise<ProjectToolServer[]> {
  const configured = await core.accessor.get(IMcpManagementService).listServers({ cwd: folder });
  const names = new Set(configured.flatMap(({ name, config }) => (config.enabled === false ? [] : [name])));
  return [...names].map((name) => ({ name, status: 'disconnected', tools: [] }));
}

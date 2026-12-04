import { describe, expect, it } from 'bun:test';

import { arbitrateMcpSources, MCP_SOURCE_PRIORITY, type McpSource } from '#/session/mcp/mcpSource';

function source(
  id: string,
  priority: number,
  entries: Record<string, unknown>,
): McpSource {
  return {
    id,
    priority,
    ready: Promise.resolve(),
    view: {} as McpSource['view'],
    entries: () => entries as McpSource['entries'] extends () => infer T ? T : never,
  };
}

const fullWorkspace = {
  shared: { transport: 'stdio' as const, command: 'workspace-cmd', enabled: true },
};
const partialDisable = { shared: { enabled: false } };

describe('arbitrateMcpSources', () => {
  it('does not let a lower-priority partial disable veto a higher-priority full server', () => {
    const winners = arbitrateMcpSources([
      source('user', MCP_SOURCE_PRIORITY.user, partialDisable),
      source('workspace', MCP_SOURCE_PRIORITY.workspace, fullWorkspace),
    ]);

    expect(winners.get('user')).toBeUndefined();
    expect(winners.get('workspace')).toMatchObject(fullWorkspace);
  });

  it('still lets a higher-priority disable veto a lower-priority full server', () => {
    const winners = arbitrateMcpSources([
      source('user', MCP_SOURCE_PRIORITY.user, fullWorkspace),
      source('workspace', MCP_SOURCE_PRIORITY.workspace, partialDisable),
    ]);

    expect(winners.get('user')?.['shared']).toBeUndefined();
    expect(winners.get('workspace')?.['shared']).toBeUndefined();
  });
});

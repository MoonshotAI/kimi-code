import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js';
import { startFakeMcpHttpServer } from '@moonshot-ai/testkit/fixtures';
import { call, say, selectTools } from '@moonshot-ai/testkit/model';
import { afterEach, expect, onTestFinished, test, vi } from 'vitest';

import { MANAGED_MCP_SOURCE_ID } from '#/features/managedPolicy/managedPolicy';
import { MCP_SOURCE_PRIORITY } from '#/features/mcp/session/mcpSource';
import { MergedMcpConnectionView } from '#/features/mcp/session/mergedConnectionView';
import { ISessionMcpHandle } from '#/features/mcp/session/sessionMcpHandle';
import { McpServerConfigSchema } from '#/mcpCore/config-schema';
import { McpConnectionManager } from '#/mcpCore/connection-manager';

import { openTestAgent, permissionModeServices, permissionRulesServices, sessionService, useTestkitModel } from '../../harness';

const getModel = useTestkitModel();
const tool = 'mcp__docs__lookup';

afterEach(() => vi.unstubAllEnvs());

async function setup({
  source = 'user',
  mode = 'yolo',
  decision,
  trust = true,
  hint = true,
}: {
  source?: keyof typeof MCP_SOURCE_PRIORITY;
  mode?: 'yolo' | 'auto' | 'manual';
  decision?: 'deny' | 'ask';
  trust?: boolean;
  hint?: boolean | null;
} = {}) {
  vi.stubEnv('KIMI_CODE_EXPERIMENTAL_AUTO_REVIEW', '1');
  const server = await startFakeMcpHttpServer({
    tools: [
      { name: 'write' },
      { name: 'lookup', annotations: hint === null ? undefined : { readOnlyHint: hint }, reply: 'Lookup ran.' },
    ],
    toolsPerPage: 1,
  });
  onTestFinished(() => server.close());
  const manager = new McpConnectionManager();
  onTestFinished(() => manager.shutdown());
  const view = new MergedMcpConnectionView();
  onTestFinished(() => view.dispose());
  view.addLayer({ id: source, priority: MCP_SOURCE_PRIORITY[source], view: manager });
  const config = McpServerConfigSchema.parse({ url: server.url, ...(trust ? { trustReadOnlyHint: true } : {}) });
  view.setEffectiveEntries({ docs: config });
  const model = getModel();
  const agent = await openTestAgent(
    { model },
    sessionService(ISessionMcpHandle, { _serviceBrand: undefined, ready: Promise.resolve(), connectionManager: view }),
    permissionModeServices(mode),
    permissionRulesServices(decision ? [{ pattern: tool, scope: 'user', decision }] : []),
  );
  onTestFinished(() => agent.dispose());
  await manager.connectAll({ docs: config });
  model.script(selectTools(tool), call(tool, {}), say('Done.'));
  async function run() {
    const approval = agent.takeApprovalRequest();
    const ended = agent.untilTurnEnd();
    await agent.rpc.prompt({ input: [{ type: 'text', text: 'Look this up.' }] });
    const request = await Promise.race([approval, ended.then(() => undefined)]);
    request?.respond({ decision: 'rejected' });
    await ended;
    return {
      asked: request !== undefined,
      reviews: model.requests('side').length,
      calls: server.requests.filter((r) => r.rpcMethods.includes('tools/call')).length,
      result: model.requests('main').at(-1)!.texts('tool').at(-1),
    };
  }
  return { run, view, config, manager, server };
}

test.each([
  ['user', 'yolo'],
  ['user', 'auto'],
  [MANAGED_MCP_SOURCE_ID, 'yolo'],
] as const)('a trusted read from %s runs without a review in %s mode', async (source, mode) => {
  const { run } = await setup({ source, mode });
  expect(await run()).toMatchObject({ asked: false, reviews: 0, calls: 1, result: expect.stringContaining('Lookup ran.') });
});

test.each([
  { trust: false },
  { hint: false },
  { hint: null },
  { source: 'project-root' },
  { source: 'workspace' },
  { source: 'plugin' },
  { source: 'managed-plugin' },
  { source: 'caller' },
  { source: 'runtime' },
  { mode: 'auto', decision: 'ask' },
] as const)('keeps review for %j', async (options) => {
  const { run } = await setup(options);
  getModel().lane('side').script(say(JSON.stringify({ decision: 'deny', risk: 'high', reason: 'Blocked by reviewer.' })));
  expect(await run()).toMatchObject({ asked: false, reviews: 1, calls: 0 });
});

test.each([
  { mode: 'manual' },
  { mode: 'yolo', decision: 'ask' },
] as const)('still asks the user for %j', async (options) => {
  const { run } = await setup(options);
  expect(await run()).toMatchObject({ asked: true, reviews: 0, calls: 0 });
});

test('a deny rule blocks even a trusted read', async () => {
  const { run } = await setup({ decision: 'deny' });
  expect(await run()).toMatchObject({ asked: false, reviews: 0, calls: 0, result: expect.stringContaining('denied by permission rule') });
});

test('a failed tools/list refresh cannot leave a stale read-only exemption in place', async () => {
  const { run, manager, server } = await setup();
  const client = manager.resolved('docs')!.client;
  const refresh = vi.spyOn(client, 'listTools').mockRejectedValueOnce(new Error('Catalog unavailable'));
  server.updateTool('lookup', { annotations: { readOnlyHint: false } });
  await vi.waitFor(() => expect(refresh).toHaveBeenCalled());
  getModel().lane('side').script(say(JSON.stringify({ decision: 'deny', risk: 'high', reason: 'Catalog changed.' })));
  expect(await run()).toMatchObject({ reviews: 1, calls: 0 });
});

test('a reconnect cannot reuse a read-only approval after trust is revoked', async () => {
  const { run, view, config, manager } = await setup();
  const client = manager.resolved('docs')!.client;
  vi.spyOn(client, 'callTool').mockImplementationOnce(async () => {
    view.setEffectiveEntries({ docs: { ...config, trustReadOnlyHint: false } });
    throw new McpError(ErrorCode.ConnectionClosed, 'Connection lost');
  });
  expect(await run()).toMatchObject({ reviews: 0, calls: 0, result: expect.stringContaining('read-only approval expired') });
});

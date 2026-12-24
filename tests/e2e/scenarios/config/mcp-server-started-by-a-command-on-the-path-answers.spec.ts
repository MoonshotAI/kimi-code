import { TIMEOUTS } from '@moonshot-ai/testkit/fixtures';
import { call, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const PING = { name: 'ping', description: 'Check the local tool server.', inputSchema: { properties: {}, required: [] }, reply: 'pong from the local tool server' };

scenario(
  'starts a stdio MCP server the config names by a bare command on the PATH, like npx, and hands its answer to the model',
  { mcp: { local: { transport: 'stdio', tools: [PING] } }, config: { defaultPermissionMode: 'auto', extra: { mcp: { startup_wait_ms: TIMEOUTS.server / 2 } } } },
  async ({ product, model }) => {
    model.script(call('mcp__local__ping', {}), say('The local tool server answered.'));

    await product.send('Ping the local tool server.');
    await product.waitIdle();
    await product.expectReply('The local tool server answered.');

    const requests = model.requests('main');
    expect(requests, '调用一次 MCP 工具、再回复：两个请求').toHaveLength(2);
    expect(requests[0]?.tools, '配置里用命令名写的 stdio MCP 服务起来了，模型拿到它的工具').toContain('mcp__local__ping');
    expect(requests[1]?.texts('tool').join('\n'), '模型收到这个 MCP 工具的回答').toContain('pong from the local tool server');
  },
);

import { call, held, say, selectTools } from '@moonshot-ai/testkit/model';

import { expect, scenario, TIMEOUTS } from '../../support/scenario';

const OPEN_ISSUES = { name: 'open_issues', description: 'List the open issues.', inputSchema: { properties: {}, required: [] }, reply: '3 issues are open.' };

scenario(
  'kimi -p uses an MCP server that a command starts and leaves no process of it behind',
  {
    onlyOn: ['print'],
    reason: 'Only kimi -p starts the MCP servers anew for each command and has to stop them by itself.',
    mcp: { tracker: { transport: 'stdio', tools: [OPEN_ISSUES] } },
    config: { extra: { mcp: { startup_wait_ms: TIMEOUTS.server / 2 } } },
  },
  async ({ product, model }) => {
    model.script(selectTools('mcp__tracker__open_issues'), call('mcp__tracker__open_issues', {}), held('answer', say('Three issues are open.')));
    await product.typeCommand("kimi -p 'How many issues are open?'");
    await model.hold('answer').reached({ timeoutMs: TIMEOUTS.server });
    await product.expectStartedProcess('fake-mcp-shim');
    model.hold('answer').release();
    await product.expectExitCode(0);
    await product.expectOnTerminal('• Three issues are open.');
    expect(model.requests('main').at(-1)!.texts('tool').at(-1), '模型收到 MCP 工具的结果').toContain('3 issues are open.');
  },
);

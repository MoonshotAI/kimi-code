import { call, say } from '@moonshot-ai/testkit/model';

import { expect, publishPlugin, scenario } from '../../support/scenario';

const PING = { name: 'ping', description: 'Check the issue tracker.', inputSchema: { properties: {}, required: [] }, reply: 'pong from the issue tracker' };
const PING_TOOL = 'mcp__plugin-tracker-kit_tracker__ping';

scenario(
  'opens the authorization page of a newly installed plugin app that needs OAuth, and after a restart offers Connect for it in the plugin details',
  {
    onlyOn: ['desktop', 'web'],
    reason:
      '/plugins in the terminal UI neither starts authorizing a plugin app after the install nor offers Connect for it: the terminal UI authorizes an MCP server only when the model calls its authenticate tool. kimi acp has no way to install a plugin.',
    kimiAccount: true,
    mcp: { tracker: { oauth: true, from: 'plugin', tools: [PING] } },
  },
  async ({ product, model, kimi, mcp }) => {
    kimi.pluginMarketplace({ plugins: [publishPlugin(kimi, { id: 'tracker-kit', displayName: 'Tracker Kit', apps: { tracker: mcp('tracker') } })] });
    model.script(call(PING_TOOL, {}), say('The tracker answered.'));

    await product.signIn();
    await product.installPlugin('Tracker Kit', { asksToAuthorize: 'tracker' });
    await product.closeAuthorizationPage('tracker');
    await product.restart();
    await product.connectPluginApp('Tracker Kit', 'tracker');
    await product.newSession();
    await product.send('Ping the issue tracker.');
    await product.approve();
    await product.waitIdle();
    await product.expectReply('The tracker answered.');

    const requests = model.requests('main');
    expect(requests, '调用插件应用的工具、再回复：两个请求').toHaveLength(2);
    expect(requests[0]?.tools.filter((tool) => tool.includes('tracker')), '连上之后，新会话里模型拿到插件应用真正的工具').toEqual([PING_TOOL]);
    expect(requests[1]?.texts('tool').join('\n'), '模型收到插件应用的回答').toContain('pong from the issue tracker');
  },
);

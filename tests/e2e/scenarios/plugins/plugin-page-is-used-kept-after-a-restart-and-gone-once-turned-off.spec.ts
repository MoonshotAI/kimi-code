import { say } from '@moonshot-ai/testkit/model';

import { expect, publishPlugin, RELEASE_BOARD, RELEASE_BOARD_GRANTS, scenario } from '../../support/scenario';

scenario(
  'installs a plugin with a page of its own in a canary build, works in that page and sends a message from it, finds both after a restart, and loses the page once the plugin is turned off',
  {
    onlyOn: ['web'],
    reason: 'The terminal UI and an editor over ACP have no place for plugin pages. Desktop has one, but a message sent from a plugin page arrives while the plugin is told that it failed, which Desktop reports as an uncaught error; add desktop here once the plugin gets the real result. The web page has the same problem, but the browser does not report it to this test.',
    releaseChannel: 'canary',
    kimiAccount: true,
  },
  async ({ product, model, kimi }) => {
    kimi.pluginMarketplace({ plugins: [publishPlugin(kimi, RELEASE_BOARD)] });
    model.script(say('Shipped: the parser.'), say('Still here without the plugin.'));

    await product.signIn();
    await product.expectPluginPages([]);
    await product.installPlugin(RELEASE_BOARD.displayName, { grants: RELEASE_BOARD_GRANTS });
    await product.expectPluginPages(['Release Board']);

    await product.openPluginPage('Release Board');
    await product.expectInPluginPage('Releases planned: 0');
    await product.pressInPluginPage('Plan a release');
    await product.expectInPluginPage('Releases planned: 1');

    await product.pressInPluginPage('Ask Kimi for notes');
    await product.expectReply('Shipped: the parser.');
    await product.waitIdle();

    await product.restart();
    await product.expectPluginPages(['Release Board']);
    await product.openPluginPage('Release Board');
    await product.expectInPluginPage('Releases planned: 1');

    await product.setPluginEnabled(RELEASE_BOARD.displayName, false);
    await product.expectPluginPages([]);
    await product.send('Are you still there?');
    await product.waitIdle();
    await product.expectReply('Still here without the plugin.');

    const requests = model.requests('main');
    expect(requests, '插件页面发的一条、停用后用户发的一条：两个请求').toHaveLength(2);
    expect(requests[0]?.userTextsSinceReply.join('\n'), '插件页面发出的消息到达模型').toContain('Write the release notes.');
  },
);

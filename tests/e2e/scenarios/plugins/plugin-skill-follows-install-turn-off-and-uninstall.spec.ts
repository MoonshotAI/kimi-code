import { say } from '@moonshot-ai/testkit/model';

import { expect, offersPluginSkill, publishPlugin, scenario, type MarketplacePlugin } from '../../support/scenario';

const RELEASE_KIT = {
  id: 'release-kit',
  displayName: 'Release Kit',
  skill: { name: 'release-notes', description: 'Write release notes for the project.', body: 'Start every release note with the word Shipped.' },
} satisfies MarketplacePlugin;

scenario(
  'offers the skill of a plugin installed from the marketplace in new sessions, and stops offering it once the user turns the plugin off or uninstalls it',
  {
    except: { acp: 'kimi acp publishes no /plugins command and ACP has no request that installs, turns off or removes a plugin.' },
    kimiAccount: true,
  },
  async ({ product, model, kimi }) => {
    kimi.pluginMarketplace({ plugins: [publishPlugin(kimi, RELEASE_KIT)] });
    model.script(
      say('Ready to write them.'),
      say('Shipped: the parser.'),
      say('Written without the plugin.'),
      say('The plugin is back.'),
      say('Written after the uninstall.'),
    );

    await product.signIn();
    await product.installPlugin(RELEASE_KIT.displayName);
    await product.newSession();
    await product.send('I want release notes.');
    await product.waitIdle();
    await product.expectReply('Ready to write them.');
    await product.useSkill('release-kit:release-notes');
    await product.waitIdle();
    await product.expectReply('Shipped: the parser.');

    await product.setPluginEnabled(RELEASE_KIT.displayName, false);
    await product.newSession();
    await product.send('Write the release notes.');
    await product.waitIdle();
    await product.expectReply('Written without the plugin.');

    await product.setPluginEnabled(RELEASE_KIT.displayName, true);
    await product.newSession();
    await product.send('Write the release notes again.');
    await product.waitIdle();
    await product.expectReply('The plugin is back.');

    await product.uninstallPlugin(RELEASE_KIT.displayName);
    await product.newSession();
    await product.send('Write the release notes once more.');
    await product.waitIdle();
    await product.expectReply('Written after the uninstall.');

    const [installed, skilled, turnedOff, turnedOn, uninstalled] = model.requests('main');
    expect(skilled?.userTextsSinceReply.join('\n'), '使用插件技能时模型收到技能正文').toContain(RELEASE_KIT.skill.body);
    expect([installed, turnedOff, turnedOn, uninstalled].map((request) => offersPluginSkill(request, RELEASE_KIT)), '安装和重新启用后提供技能，停用和卸载后不提供').toEqual([true, false, true, false]);
  },
);

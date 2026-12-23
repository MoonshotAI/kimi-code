import { held, say } from '@moonshot-ai/testkit/model';

import { expect, offersPluginSkill, publishPlugin, selfTest, type MarketplacePlugin } from '../support/scenario';

const RELEASE_KIT: MarketplacePlugin = {
  id: 'release-kit',
  displayName: 'Release Kit',
  skill: { name: 'release-notes', description: 'Write release notes for the project.', body: 'Start every release note with the word Shipped.' },
};

selfTest('uninstallPlugin', {
  positive: {
    'uninstalls a plugin so that new sessions no longer offer its skill': {
      kimiAccount: true,
      run: async ({ product, model, kimi }) => {
        kimi.pluginMarketplace({ plugins: [publishPlugin(kimi, RELEASE_KIT)] });
        model.script(say('The plugin is gone.'));
        await product.signIn();
        await product.installPlugin(RELEASE_KIT.displayName);
        await product.uninstallPlugin(RELEASE_KIT.displayName);
        await product.newSession();
        await product.send('Is the plugin there?');
        await product.waitIdle();
        await product.expectReply('The plugin is gone.');
        expect(offersPluginSkill(model.requests('main')[0], RELEASE_KIT)).toBe(false);
      },
    },
  },
  negative: {
    'fails for a plugin that is not installed': {
      kimiAccount: true,
      run: async ({ product, model, kimi }) => {
        kimi.pluginMarketplace({ plugins: [publishPlugin(kimi, RELEASE_KIT)] });
        model.script(say('The plugin is here.'));
        await product.signIn();
        await expect(product.uninstallPlugin(RELEASE_KIT.displayName)).rejects.toMatchObject({ view: 'installed', plugin: RELEASE_KIT.displayName, offered: [] });
        await product.installPlugin(RELEASE_KIT.displayName);
        await product.newSession();
        await product.send('Is the plugin there?');
        await product.waitIdle();
        await product.expectReply('The plugin is here.');
        expect(offersPluginSkill(model.requests('main')[0], RELEASE_KIT)).toBe(true);
      },
    },
    'fails while a turn is running': {
      run: async ({ product, model }) => {
        model.script(held('busy', say('Finished before any uninstall.'), 1));
        await product.send('Take your time.');
        await model.hold('busy').reached();
        await expect(product.uninstallPlugin(RELEASE_KIT.displayName)).rejects.toThrow('needs an idle product');
        model.hold('busy').release();
        await product.waitIdle();
        await product.expectReply('Finished before any uninstall.');
      },
    },
  },
});

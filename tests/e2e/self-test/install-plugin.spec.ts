import { held, say } from '@moonshot-ai/testkit/model';

import { expect, offersPluginSkill, publishPlugin, selfTest, type MarketplacePlugin } from '../support/scenario';

const RELEASE_KIT: MarketplacePlugin = {
  id: 'release-kit',
  displayName: 'Release Kit',
  skill: { name: 'release-notes', description: 'Write release notes for the project.', body: 'Start every release note with the word Shipped.' },
};

selfTest('installPlugin', {
  positive: {
    'installs a marketplace plugin whose skill the next session offers the model': {
      kimiAccount: true,
      run: async ({ product, model, kimi }) => {
        kimi.pluginMarketplace({ plugins: [publishPlugin(kimi, RELEASE_KIT)] });
        model.script(say('The plugin is here.'));
        await product.signIn();
        await product.installPlugin(RELEASE_KIT.displayName);
        await product.newSession();
        await product.send('Which skills do you have?');
        await product.waitIdle();
        await product.expectReply('The plugin is here.');
        expect(offersPluginSkill(model.requests('main')[0], RELEASE_KIT)).toBe(true);
      },
    },
  },
  negative: {
    'fails for a plugin the marketplace does not list, and installs nothing': {
      kimiAccount: true,
      run: async ({ product, model, kimi }) => {
        kimi.pluginMarketplace({ plugins: [publishPlugin(kimi, RELEASE_KIT)] });
        model.script(say('Nothing new.'), say('Now the plugin is here.'));
        await product.signIn();
        await expect(product.installPlugin('Ghost Kit')).rejects.toMatchObject({ view: 'marketplace', plugin: 'Ghost Kit', offered: [RELEASE_KIT.displayName] });
        await product.newSession();
        await product.send('Which skills do you have?');
        await product.waitIdle();
        await product.expectReply('Nothing new.');
        await product.installPlugin(RELEASE_KIT.displayName);
        await product.newSession();
        await product.send('And now?');
        await product.waitIdle();
        await product.expectReply('Now the plugin is here.');
        expect(model.requests('main').map((request) => offersPluginSkill(request, RELEASE_KIT))).toEqual([false, true]);
      },
    },
    'fails for a plugin that is already installed': {
      kimiAccount: true,
      run: async ({ product, model, kimi }) => {
        kimi.pluginMarketplace({ plugins: [publishPlugin(kimi, RELEASE_KIT)] });
        model.script(say('Installed once.'));
        await product.signIn();
        await product.installPlugin(RELEASE_KIT.displayName);
        await expect(product.installPlugin(RELEASE_KIT.displayName)).rejects.toThrow('found "Release Kit" already installed');
        await product.newSession();
        await product.send('Is it there?');
        await product.waitIdle();
        await product.expectReply('Installed once.');
        expect(offersPluginSkill(model.requests('main')[0], RELEASE_KIT)).toBe(true);
      },
    },
    'fails while a turn is running': {
      run: async ({ product, model }) => {
        model.script(held('busy', say('Finished before any plugin.'), 1));
        await product.send('Take your time.');
        await model.hold('busy').reached();
        await expect(product.installPlugin(RELEASE_KIT.displayName)).rejects.toThrow('needs an idle product');
        model.hold('busy').release();
        await product.waitIdle();
        await product.expectReply('Finished before any plugin.');
      },
    },
  },
});

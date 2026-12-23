import { held, say } from '@moonshot-ai/testkit/model';

import { expect, offersPluginSkill, publishPlugin, selfTest, type MarketplacePlugin } from '../support/scenario';

const RELEASE_KIT: MarketplacePlugin = {
  id: 'release-kit',
  displayName: 'Release Kit',
  skill: { name: 'release-notes', description: 'Write release notes for the project.', body: 'Start every release note with the word Shipped.' },
};

selfTest('setPluginEnabled', {
  positive: {
    'turns an installed plugin off and back on, and each new session follows': {
      kimiAccount: true,
      run: async ({ product, model, kimi }) => {
        kimi.pluginMarketplace({ plugins: [publishPlugin(kimi, RELEASE_KIT)] });
        model.script(say('The plugin is off.'), say('The plugin is on.'));
        await product.signIn();
        await product.installPlugin(RELEASE_KIT.displayName);
        await product.setPluginEnabled(RELEASE_KIT.displayName, false);
        await product.newSession();
        await product.send('Is the plugin on?');
        await product.waitIdle();
        await product.expectReply('The plugin is off.');
        await product.setPluginEnabled(RELEASE_KIT.displayName, true);
        await product.newSession();
        await product.send('And now?');
        await product.waitIdle();
        await product.expectReply('The plugin is on.');
        expect(model.requests('main').map((request) => offersPluginSkill(request, RELEASE_KIT))).toEqual([false, true]);
      },
    },
  },
  negative: {
    'fails for a plugin that is not installed': {
      kimiAccount: true,
      run: async ({ product, model, kimi }) => {
        kimi.pluginMarketplace({ plugins: [publishPlugin(kimi, RELEASE_KIT)] });
        model.script(say('The plugin is on.'));
        await product.signIn();
        await expect(product.setPluginEnabled(RELEASE_KIT.displayName, false)).rejects.toMatchObject({ view: 'installed', plugin: RELEASE_KIT.displayName, offered: [] });
        await product.installPlugin(RELEASE_KIT.displayName);
        await product.newSession();
        await product.send('Is the plugin on?');
        await product.waitIdle();
        await product.expectReply('The plugin is on.');
        expect(offersPluginSkill(model.requests('main')[0], RELEASE_KIT)).toBe(true);
      },
    },
    'fails for a plugin that is already in that state, and leaves it as it was': {
      kimiAccount: true,
      run: async ({ product, model, kimi }) => {
        kimi.pluginMarketplace({ plugins: [publishPlugin(kimi, RELEASE_KIT)] });
        model.script(say('The plugin is still on.'));
        await product.signIn();
        await product.installPlugin(RELEASE_KIT.displayName);
        await expect(product.setPluginEnabled(RELEASE_KIT.displayName, true)).rejects.toThrow('asked to turn Release Kit on, but it is already on');
        await product.newSession();
        await product.send('Is the plugin on?');
        await product.waitIdle();
        await product.expectReply('The plugin is still on.');
        expect(offersPluginSkill(model.requests('main')[0], RELEASE_KIT)).toBe(true);
      },
    },
    'fails while a turn is running': {
      run: async ({ product, model }) => {
        model.script(held('busy', say('Finished before any plugin change.'), 1));
        await product.send('Take your time.');
        await model.hold('busy').reached();
        await expect(product.setPluginEnabled(RELEASE_KIT.displayName, false)).rejects.toThrow('needs an idle product');
        model.hold('busy').release();
        await product.waitIdle();
        await product.expectReply('Finished before any plugin change.');
      },
    },
  },
});

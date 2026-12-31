import { held, say } from '@moonshot-ai/testkit/model';

import { expect, publishPlugin, selfTest, usableTools } from '../support/scenario';

const PING = { name: 'ping', description: 'Check the issue tracker.', inputSchema: { properties: {}, required: [] }, reply: 'pong from the issue tracker' };
const APP_AND_WEB = { onlyOn: ['desktop', 'web'], reason: 'Only the plugin details of Desktop and Web offer Connect for a plugin app.' } as const;
const TRACKER_KIT = { ...APP_AND_WEB, kimiAccount: true, mcp: { tracker: { oauth: true, from: 'plugin', tools: [PING] } } } as const;

selfTest('connectPluginApp', {
  positive: {
    'connects the app from the plugin details after a restart, next to a skill of the same name, and the next session gets its tools': {
      ...TRACKER_KIT,
      run: async ({ product, model, kimi, mcp }) => {
        const skill = { name: 'tracker', description: 'Explains how the team files issues.', body: 'File issues with a title and steps.' };
        kimi.pluginMarketplace({ plugins: [publishPlugin(kimi, { id: 'tracker-kit', displayName: 'Tracker Kit', skill, apps: { tracker: mcp('tracker') } })] });
        model.script(say('It can ping.'));
        await product.signIn();
        await product.installPlugin('Tracker Kit', { asksToAuthorize: 'tracker' });
        await product.closeAuthorizationPage('tracker');
        await product.restart();
        await product.connectPluginApp('Tracker Kit', 'tracker');
        await product.newSession();
        await product.send('What can the tracker do?');
        await product.waitIdle();
        await product.expectReply('It can ping.');
        expect(usableTools(model.requests('main')[0]!).filter((tool) => tool.includes('tracker'))).toEqual(['mcp__plugin-tracker-kit_tracker__ping']);
      },
    },
  },
  negative: {
    'fails for an app that is connected already': {
      ...TRACKER_KIT,
      run: async ({ product, kimi, mcp }) => {
        kimi.pluginMarketplace({ plugins: [publishPlugin(kimi, { id: 'tracker-kit', displayName: 'Tracker Kit', apps: { tracker: mcp('tracker') } })] });
        await product.signIn();
        await product.installPlugin('Tracker Kit', { asksToAuthorize: 'tracker' });
        await product.closeAuthorizationPage('tracker');
        await product.restart();
        await product.connectPluginApp('Tracker Kit', 'tracker');
        await expect(product.connectPluginApp('Tracker Kit', 'tracker')).rejects.toThrow('found tracker of Tracker Kit connected already');
      },
    },
    'fails while a turn is running': {
      ...APP_AND_WEB,
      run: async ({ product, model }) => {
        model.script(held('busy', say('Finished before connecting anything.'), 1));
        await product.send('Take your time.');
        await model.hold('busy').reached();
        await expect(product.connectPluginApp('Tracker Kit', 'tracker')).rejects.toThrow('needs an idle product');
        model.hold('busy').release();
        await product.waitIdle();
        await product.expectReply('Finished before connecting anything.');
      },
    },
  },
});

import { say } from '@moonshot-ai/testkit/model';

import { expect, publishPlugin, selfTest, usableTools } from '../support/scenario';

const PING = { name: 'ping', description: 'Check the issue tracker.', inputSchema: { properties: {}, required: [] }, reply: 'pong from the issue tracker' };
const TRACKER_KIT = {
  onlyOn: ['desktop', 'web'],
  reason: 'Only Desktop and Web open the authorization page of a plugin app right after the install.',
  kimiAccount: true,
  mcp: { tracker: { oauth: true, from: 'plugin', tools: [PING] } },
} as const;

selfTest('closeAuthorizationPage', {
  positive: {
    'closes the authorization page the install opened, and the app stays unauthorized': {
      ...TRACKER_KIT,
      run: async ({ product, model, kimi, mcp }) => {
        kimi.pluginMarketplace({ plugins: [publishPlugin(kimi, { id: 'tracker-kit', displayName: 'Tracker Kit', apps: { tracker: mcp('tracker') } })] });
        model.script(say('Not connected yet.'));
        await product.signIn();
        await product.installPlugin('Tracker Kit', { asksToAuthorize: 'tracker' });
        await product.closeAuthorizationPage('tracker');
        await product.newSession();
        await product.send('What can the tracker do?');
        await product.waitIdle();
        await product.expectReply('Not connected yet.');
        expect(usableTools(model.requests('main')[0]!).filter((tool) => tool.includes('tracker'))).toEqual(['mcp__plugin-tracker-kit_tracker__authenticate']);
      },
    },
  },
  negative: {
    'fails for an app whose authorization page the browser does not show': {
      ...TRACKER_KIT,
      run: async ({ product, kimi, mcp }) => {
        kimi.pluginMarketplace({ plugins: [publishPlugin(kimi, { id: 'tracker-kit', displayName: 'Tracker Kit', apps: { tracker: mcp('tracker') } })] });
        await product.signIn();
        await product.installPlugin('Tracker Kit', { asksToAuthorize: 'tracker' });
        await expect(product.closeAuthorizationPage('docs')).rejects.toThrow(/^closeAuthorizationPage\(\) expected "Authorize docs", but the browser shows \["Authorize tracker"\]\./);
        await product.closeAuthorizationPage('tracker');
      },
    },
  },
});

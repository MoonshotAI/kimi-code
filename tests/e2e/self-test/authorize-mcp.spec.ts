import { call, say, selectTools } from '@moonshot-ai/testkit/model';

import { expect, selfTest, usableTools } from '../support/scenario';

const PING = { name: 'ping', description: 'Check the issue tracker.', inputSchema: { properties: {}, required: [] }, reply: 'pong from the issue tracker' };
const TRACKER = {
  except: { acp: 'kimi acp hands the authorization link to the editor only as text in the title of the authenticate tool call and opens no browser.' },
  mcp: { tracker: { oauth: true, tools: [PING] } },
} as const;

selfTest('authorizeMcp', {
  positive: {
    'authorizes the server the conversation asks for, and the next session gets its tools': {
      ...TRACKER,
      run: async ({ product, model }) => {
        model.script(selectTools('mcp__tracker__authenticate'), call('mcp__tracker__authenticate', {}), say('Connected.'), say('It can ping.'));
        await product.send('Connect the tracker.');
        await product.approve();
        await product.authorizeMcp('tracker');
        await product.waitIdle();
        await product.expectReply('Connected.');
        await product.newSession();
        await product.send('What can the tracker do?');
        await product.waitIdle();
        await product.expectReply('It can ping.');
        expect(usableTools(model.requests('main')[3]!)).toContain('mcp__tracker__ping');
      },
    },
  },
  negative: {
    'fails while the authenticate call still waits for approval': {
      ...TRACKER,
      run: async ({ product, model }) => {
        model.script(selectTools('mcp__tracker__authenticate'), call('mcp__tracker__authenticate', {}), say('Connected after all.'));
        await product.send('Connect the tracker.');
        await expect(product.authorizeMcp('tracker')).rejects.toThrow('answer it with approve() or reject() first');
        await product.approve();
        await product.authorizeMcp('tracker');
        await product.waitIdle();
        await product.expectReply('Connected after all.');
      },
    },
    'fails for a server the conversation does not ask about': {
      ...TRACKER,
      run: async ({ product, model }) => {
        model.script(selectTools('mcp__tracker__authenticate'), call('mcp__tracker__authenticate', {}), say('Connected the tracker.'));
        await product.send('Connect the tracker.');
        await product.approve();
        await expect(product.authorizeMcp('docs')).rejects.toThrow('wanted to authorize docs');
        await product.authorizeMcp('tracker');
        await product.waitIdle();
        await product.expectReply('Connected the tracker.');
      },
    },
    'fails when the turn ends without asking for authorization': {
      ...TRACKER,
      run: async ({ product, model }) => {
        model.script(say('No tools needed.'));
        await product.send('Say hello.');
        await product.waitIdle();
        await product.expectReply('No tools needed.');
        await expect(product.authorizeMcp('tracker')).rejects.toThrow('found the turn over without');
      },
    },
  },
});

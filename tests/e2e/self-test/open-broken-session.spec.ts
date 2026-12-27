import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('openBrokenSession', {
  positive: {
    'sees the product say why it cannot open a session a newer release wrote': {
      newerReleaseSession: 'Plan the migration.',
      run: async ({ product, model, newerReleaseSession }) => {
        model.script(say('Hello.'));
        await product.newSession();
        await product.send('Say hello.');
        await product.waitIdle();
        await product.openBrokenSession(newerReleaseSession.title, newerReleaseSession.problem);
      },
    },
  },
  negative: {
    'fails when the session opens normally': {
      run: async ({ product, model }) => {
        model.script(say('About the parser.'), say('About the lexer.'));
        await product.send('Describe the parser.');
        await product.waitIdle();
        await product.newSession();
        await product.send('Describe the lexer.');
        await product.waitIdle();
        await product.expectReply('About the lexer.');
        await expect(product.openBrokenSession('Describe the parser.', 'This session requires a newer version of Kimi Code.'), '能正常打开的会话不算打不开').rejects.toThrow(/resumed it|opened and shows|loaded the session/);
      },
    },
  },
});

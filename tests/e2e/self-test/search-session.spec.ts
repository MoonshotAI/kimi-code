import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('searchSession', {
  positive: {
    'finds an earlier session by a word of its title, opens it and continues it': {
      run: async ({ product, model }) => {
        model.script(say('The harbor answer.'), say('The meadow answer.'), say('Back at the harbor.'));
        await product.send('Ask about the harbor.');
        await product.waitIdle();
        await product.newSession();
        await product.send('Ask about the meadow.');
        await product.waitIdle();
        await product.searchSession('harbor', 'Ask about the harbor.');
        await product.expectTranscript('Ask about the harbor.');
        await product.send('Tell me more.');
        await product.waitIdle();
        await product.expectReply('Back at the harbor.');
        const back = model.requests('main')[2];
        expect(back?.texts('assistant')).toContain('The harbor answer.');
        expect(back?.texts('user').some((text) => text.includes('Ask about the meadow.'))).toBe(false);
      },
    },
    'opens the result the user moves to with the arrow keys': {
      run: async ({ product, model }) => {
        model.script(say('The harbor answer.'), say('The meadow answer.'), say('The summit answer.'));
        for (const place of ['harbor', 'meadow', 'summit']) {
          if (place !== 'harbor') await product.newSession();
          await product.send(`Ask about the ${place}.`);
          await product.waitIdle();
        }
        await product.searchSession('Ask about', 'Ask about the harbor.', 'keyboard');
        await product.expectReply('The harbor answer.');
      },
    },
  },
  negative: {
    'fails when the search does not list the session, and for the session already open': {
      run: async ({ product, model }) => {
        model.script(say('The harbor answer.'), say('The meadow answer.'));
        await product.send('Ask about the harbor.');
        await product.waitIdle();
        await product.newSession();
        await product.send('Ask about the meadow.');
        await product.waitIdle();
        await expect(product.searchSession('harbor', 'Ask about the meadow.')).rejects.toThrow('found no session titled "Ask about the meadow." among the results');
        await expect(product.searchSession('zzzz', 'Ask about the harbor.')).rejects.toThrow('found no session titled "Ask about the harbor." among the results');
        await expect(product.searchSession('meadow', 'Ask about the meadow.')).rejects.toThrow('the session already open');
        await product.expectTranscript('Ask about the meadow.');
      },
    },
  },
});

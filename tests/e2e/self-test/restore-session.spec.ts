import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('restoreSession', {
  positive: {
    'brings an archived session back to the list, where it opens and continues': {
      run: async ({ product, model }) => {
        model.script(say('The archived answer.'), say('The open answer.'), say('Back from the archive.'));
        await product.send('Ask the question to archive.');
        await product.waitIdle();
        await product.newSession();
        await product.send('Ask the question that stays.');
        await product.waitIdle();
        await product.archiveSession('Ask the question to archive.');
        await product.expectSessions(['Ask the question that stays.']);
        await product.restoreSession('Ask the question to archive.');
        await product.expectSessions(['Ask the question to archive.', 'Ask the question that stays.']);
        await product.openSession('Ask the question to archive.');
        await product.send('Are you back?');
        await product.waitIdle();
        await product.expectReply('Back from the archive.');
        const back = model.requests('main')[2];
        expect(back?.texts('assistant')).toContain('The archived answer.');
        expect(back?.texts('user').some((text) => text.includes('Ask the question that stays.'))).toBe(false);
      },
    },
  },
  negative: {
    'fails for a session that is not archived and for a title no session has': {
      run: async ({ product, model }) => {
        model.script(say('The only answer.'));
        await product.send('Ask the only question.');
        await product.waitIdle();
        await expect(product.restoreSession('Ask the only question.')).rejects.toThrow('found no archived session titled "Ask the only question."');
        await expect(product.restoreSession('A title nobody wrote')).rejects.toThrow('found no archived session titled "A title nobody wrote"');
        await product.expectSessions(['Ask the only question.']);
      },
    },
  },
});

import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('undoArchive', {
  positive: {
    'brings the session that was just archived back to the list, where it opens and continues': {
      run: async ({ product, model }) => {
        model.script(say('The archived answer.'), say('The open answer.'), say('Back again.'));
        await product.send('Ask the question to archive.');
        await product.waitIdle();
        await product.newSession();
        await product.send('Ask the question that stays.');
        await product.waitIdle();
        await product.archiveSession('Ask the question to archive.');
        await product.undoArchive();
        await product.expectSessions(['Ask the question to archive.', 'Ask the question that stays.']);
        await product.openSession('Ask the question to archive.');
        await product.send('Are you back?');
        await product.waitIdle();
        await product.expectReply('Back again.');
        expect(model.requests('main')[2]?.texts('assistant')).toContain('The archived answer.');
      },
    },
  },
  negative: {
    'fails when no session was archived just before': {
      run: async ({ product, model }) => {
        model.script(say('The only answer.'));
        await product.send('Ask the only question.');
        await product.waitIdle();
        await expect(product.undoArchive()).rejects.toThrow('found no notice about an archived session');
        await product.expectSessions(['Ask the only question.']);
      },
    },
  },
});

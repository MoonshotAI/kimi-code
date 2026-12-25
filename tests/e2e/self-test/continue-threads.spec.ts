import { call, held, say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('continueThreads', {
  positive: {
    'continues a thread that a restart interrupted': {
      run: async ({ product, model }) => {
        await product.startProject('Atlas Reader');
        model.script(call('ThreadCreate', { title: 'Compare the drafts', brief: 'Compare the drafts.' }), say('It is on it.'), say('Noted.'));
        model.scriptFor('Compare the drafts.', held('drafts', say('Never said.')), say('The second draft is better.'));
        await product.send('Which draft is better?');
        await model.hold('drafts').reached();
        await product.expectReply('It is on it.');
        await product.restart();
        await product.openProject('Atlas Reader');
        await product.continueThreads();
        await product.expectProjectLine('The second draft is better.');
        await product.expectThreads([{ title: 'Compare the drafts', status: 'idle' }]);
        await product.expectReply('Noted.');
      },
    },
  },
  negative: {
    'fails when no sub-session was interrupted': {
      run: async ({ product, model }) => {
        await product.startProject('Atlas Reader');
        model.script(call('ThreadCreate', { title: 'Check the routes', brief: 'Check every route.' }), say('It is on it.'), say('Noted.'));
        model.scriptFor('Check every route.', say('All nine routes answer.'));
        await product.send('Check the routes.');
        await product.expectProjectLine('From Check the routes All nine routes answer.');
        await expect(product.continueThreads()).rejects.toThrow('the notice about interrupted threads');
        await product.expectReply('Noted.');
      },
    },
  },
});

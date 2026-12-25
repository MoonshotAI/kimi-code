import { call, say } from '@moonshot-ai/testkit/model';

import { expect, observedMismatch, selfTest } from '../support/scenario';

selfTest('expectProjectLine', {
  positive: {
    'finds the line of the started thread and the line with its result': {
      run: async ({ product, model }) => {
        await product.startProject('Atlas Reader');
        model.script(call('ThreadCreate', { title: 'Check the routes', brief: 'Check every route.' }), say('It is on it.'), say('Noted.'));
        model.scriptFor('Check every route.', say('All nine routes answer.'));
        await product.send('Check the routes.');
        await product.expectProjectLine('Started Check the routes');
        await product.expectProjectLine('From Check the routes All nine routes answer.');
        await product.expectProjectLine('All nine routes answer.');
        await product.expectReply('Noted.');
      },
    },
  },
  negative: {
    'fails for a line the chat does not have, also when a reply has the words': {
      run: async ({ product, model }) => {
        await product.startProject('Atlas Reader');
        model.script(call('ThreadCreate', { title: 'Check the routes', brief: 'Check every route.' }), say('It is on it.'), say('Noted.'));
        model.scriptFor('Check every route.', say('All nine routes answer.'));
        await product.send('Check the routes.');
        await product.expectProjectLine('From Check the routes All nine routes answer.');
        await expect(product.expectProjectLine('From Check the routes Search is the slowest.', { against: 'From Check the routes All nine routes answer.' })).rejects.toMatchObject(observedMismatch('wanted the line "From Check the routes Search is the slowest."'));
        await product.expectReply('Noted.');
        await expect(product.expectProjectLine('Noted.', { against: 'From Check the routes All nine routes answer.' })).rejects.toMatchObject(observedMismatch('wanted the line "Noted."'));
      },
    },
  },
});

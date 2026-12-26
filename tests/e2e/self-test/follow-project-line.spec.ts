import { call, say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('followProjectLine', {
  positive: {
    'opens the thread that a line names': {
      run: async ({ product, model }) => {
        await product.startProject('Atlas Reader');
        model.script(call('ThreadCreate', { title: 'Check the routes', brief: 'Check every route.' }), say('It is on it.'), say('Noted.'));
        model.scriptFor('Check every route.', say('All nine routes answer.'));
        await product.send('Check the routes.');
        await product.expectProjectLine('From Check the routes All nine routes answer.');
        await product.expectReply('Noted.');
        await product.followProjectLine('All nine routes answer.', 'Check the routes');
        await product.expectThreads([{ title: 'Check the routes', status: 'idle' }]);
      },
    },
  },
  negative: {
    'fails when no line has the text, or the line does not name the thread': {
      run: async ({ product, model }) => {
        await product.startProject('Atlas Reader');
        model.script(call('ThreadCreate', { title: 'Check the routes', brief: 'Check every route.' }), say('It is on it.'), say('Noted.'));
        model.scriptFor('Check every route.', say('All nine routes answer.'));
        await product.send('Check the routes.');
        await product.expectProjectLine('From Check the routes All nine routes answer.');
        await product.expectReply('Noted.');
        await expect(product.followProjectLine('Nothing like this', 'Check the routes')).rejects.toThrow('found no line with "Nothing like this"');
        await expect(product.followProjectLine('All nine routes answer.', 'Write the report')).rejects.toThrow('could not press Write the report');
      },
    },
  },
});

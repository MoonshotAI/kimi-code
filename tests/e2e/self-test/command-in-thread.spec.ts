import { call, say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('commandInThread', {
  positive: {
    'compacts the thread': {
      run: async ({ product, model }) => {
        await product.startProject('Atlas Reader');
        model.script(call('ThreadCreate', { title: 'Check the routes', brief: 'Check every route.' }), say('It is on it.'));
        model.lane('main').unscripted({ reply: say('Noted.') });
        model.scriptFor('Check every route.', say('All nine routes answer.'), say('Nine routes were checked.'));
        await product.send('Check the routes.');
        await product.expectProjectLine('From Check the routes All nine routes answer.');
        await product.waitIdle();
        await product.commandInThread('Check the routes', '/compact keep the names');
        await product.expectThreadAt('Check the routes', 'Context compacted');
        await product.waitIdle();
      },
    },
  },
  negative: {
    'fails for a command that a thread does not have': {
      run: async ({ product, model }) => {
        await product.startProject('Atlas Reader');
        model.script(call('ThreadCreate', { title: 'Check the routes', brief: 'Check every route.' }), say('It is on it.'));
        model.lane('main').unscripted({ reply: say('Noted.') });
        model.scriptFor('Check every route.', say('All nine routes answer.'));
        await product.send('Check the routes.');
        await product.expectProjectLine('From Check the routes All nine routes answer.');
        await product.waitIdle();
        await expect(product.commandInThread('Check the routes', '/undo')).rejects.toThrow('to offer /undo');
      },
    },
  },
});

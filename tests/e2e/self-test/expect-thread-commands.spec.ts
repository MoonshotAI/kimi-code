import { call, say } from '@moonshot-ai/testkit/model';

import { expect, observedMismatch, selfTest } from '../support/scenario';

selfTest('expectThreadCommands', {
  positive: {
    'reads the menu and leaves the message box empty': {
      run: async ({ product, model }) => {
        await product.startProject('Atlas Reader');
        model.script(call('ThreadCreate', { title: 'Check the routes', brief: 'Check every route.' }), say('It is on it.'));
        model.lane('main').unscripted({ reply: say('Noted.') });
        model.scriptFor('Check every route.', say('All nine routes answer.'), say('Nine routes were checked.'));
        await product.send('Check the routes.');
        await product.expectProjectLine('From Check the routes All nine routes answer.');
        await product.waitIdle();
        await product.expectThreadCommands('Check the routes', ['compact']);
        await product.commandInThread('Check the routes', '/compact keep the names');
        await product.expectThreadAt('Check the routes', 'Context compacted');
        await product.waitIdle();
      },
    },
  },
  negative: {
    'fails for a command that the menu does not have': {
      run: async ({ product, model }) => {
        await product.startProject('Atlas Reader');
        model.script(call('ThreadCreate', { title: 'Check the routes', brief: 'Check every route.' }), say('It is on it.'));
        model.lane('main').unscripted({ reply: say('Noted.') });
        model.scriptFor('Check every route.', say('All nine routes answer.'));
        await product.send('Check the routes.');
        await product.expectProjectLine('From Check the routes All nine routes answer.');
        await product.waitIdle();
        await expect(product.expectThreadCommands('Check the routes', ['compact', 'undo'], { against: ['compact'] })).rejects.toMatchObject(observedMismatch('offers the commands ["compact"]'));
        await product.waitIdle();
      },
    },
  },
});

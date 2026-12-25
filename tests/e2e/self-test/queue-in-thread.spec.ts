import { call, held, say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('queueInThread', {
  positive: {
    'leaves the message waiting until the turn ends': {
      run: async ({ product, model }) => {
        await product.startProject('Atlas Reader');
        model.script(call('ThreadCreate', { title: 'Check the routes', brief: 'Check every route.' }), say('It is on it.'));
        model.lane('main').unscripted({ reply: say('Noted.') });
        model.scriptFor('Check every route.', held('routes', call('Glob', { pattern: '*.md' })), say('All nine routes answer.'), say('A table it is.'));
        await product.send('Check the routes.');
        await model.hold('routes').reached();
        await product.queueInThread('Check the routes', 'Add a table.');
        model.hold('routes').release();
        await product.expectProjectLine('A table it is.');
        await product.waitIdle();
      },
    },
  },
  negative: {
    'fails when the thread is not working': {
      run: async ({ product, model }) => {
        await product.startProject('Atlas Reader');
        model.script(call('ThreadCreate', { title: 'Check the routes', brief: 'Check every route.' }), say('It is on it.'));
        model.lane('main').unscripted({ reply: say('Noted.') });
        model.scriptFor('Check every route.', say('All nine routes answer.'));
        await product.send('Check the routes.');
        await product.expectProjectLine('From Check the routes All nine routes answer.');
        await product.waitIdle();
        await expect(product.queueInThread('Check the routes', 'Add a table.')).rejects.toThrow('to be working');
      },
    },
  },
});

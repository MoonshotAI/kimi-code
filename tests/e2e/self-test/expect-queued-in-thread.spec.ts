import { call, held, say } from '@moonshot-ai/testkit/model';

import { expect, observedMismatch, selfTest } from '../support/scenario';

selfTest('expectQueuedInThread', {
  positive: {
    'reads the waiting messages in order, then none': {
      run: async ({ product, model }) => {
        await product.startProject('Atlas Reader');
        model.script(call('ThreadCreate', { title: 'Check the routes', brief: 'Check every route.' }), say('It is on it.'));
        model.lane('main').unscripted({ reply: say('Noted.') });
        model.scriptFor('Check every route.', held('routes', call('Glob', { pattern: '*.md' })), say('All nine routes answer.'), say('A table it is.'));
        await product.send('Check the routes.');
        await model.hold('routes').reached();
        await product.queueInThread('Check the routes', 'Add a table.');
        await product.expectQueuedInThread('Check the routes', ['Add a table.']);
        model.hold('routes').release();
        await product.expectProjectLine('A table it is.');
        await product.expectQueuedInThread('Check the routes', []);
        await product.waitIdle();
      },
    },
  },
  negative: {
    'fails for another message and for no message': {
      run: async ({ product, model }) => {
        await product.startProject('Atlas Reader');
        model.script(call('ThreadCreate', { title: 'Check the routes', brief: 'Check every route.' }), say('It is on it.'));
        model.lane('main').unscripted({ reply: say('Noted.') });
        model.scriptFor('Check every route.', held('routes', call('Glob', { pattern: '*.md' })), say('All nine routes answer.'), say('A table it is.'));
        await product.send('Check the routes.');
        await model.hold('routes').reached();
        await product.queueInThread('Check the routes', 'Add a table.');
        await expect(product.expectQueuedInThread('Check the routes', ['Add a chart.'], { against: ['Add a table.'] })).rejects.toMatchObject(observedMismatch('has the messages ["Add a table."]'));
        await expect(product.expectQueuedInThread('Check the routes', [], { against: ['Add a table.'] })).rejects.toMatchObject(observedMismatch('has the messages ["Add a table."]'));
        model.hold('routes').release();
        await product.expectProjectLine('A table it is.');
        await product.waitIdle();
      },
    },
  },
});

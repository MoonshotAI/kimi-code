import { call, held, say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('sendNowInThread', {
  positive: {
    'puts the waiting message into the running turn': {
      run: async ({ product, model }) => {
        await product.startProject('Atlas Reader');
        model.script(call('ThreadCreate', { title: 'Check the routes', brief: 'Check every route.' }), say('It is on it.'));
        model.lane('main').unscripted({ reply: say('Noted.') });
        model.scriptFor('Check every route.', held('routes', call('Glob', { pattern: '*.md' })), say('All nine routes answer.'));
        await product.send('Check the routes.');
        await model.hold('routes').reached();
        await product.queueInThread('Check the routes', 'Skip the admin routes.');
        await product.sendNowInThread('Check the routes', 'Skip the admin routes.');
        model.hold('routes').release();
        await product.expectProjectLine('From Check the routes All nine routes answer.');
        await product.waitIdle();
        expect(model.requests().filter((request) => request.texts('user').join('\n').includes('Skip the admin routes.')).length).toBe(1);
      },
    },
  },
  negative: {
    'fails when no such message waits': {
      run: async ({ product, model }) => {
        await product.startProject('Atlas Reader');
        model.script(call('ThreadCreate', { title: 'Check the routes', brief: 'Check every route.' }), say('It is on it.'));
        model.lane('main').unscripted({ reply: say('Noted.') });
        model.scriptFor('Check every route.', held('routes', call('Glob', { pattern: '*.md' })), say('All nine routes answer.'));
        await product.send('Check the routes.');
        await model.hold('routes').reached();
        await expect(product.sendNowInThread('Check the routes', 'Skip the admin routes.')).rejects.toThrow('found no waiting message');
        model.hold('routes').release();
        await product.expectProjectLine('From Check the routes All nine routes answer.');
        await product.waitIdle();
      },
    },
  },
});

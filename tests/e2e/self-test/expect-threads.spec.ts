import { call, held, say } from '@moonshot-ai/testkit/model';

import { expect, observedMismatch, selfTest } from '../support/scenario';

selfTest('expectThreads', {
  positive: {
    'reads an empty list, then a working thread, then the same thread idle': {
      run: async ({ product, model }) => {
        await product.startProject('Atlas Reader');
        await product.expectThreads([]);
        model.script(call('ThreadCreate', { title: 'Check the routes', brief: 'Check every route.' }), say('It is on it.'), say('Noted.'));
        model.scriptFor('Check every route.', held('routes', say('All nine routes answer.')));
        await product.send('Check the routes.');
        await model.hold('routes').reached();
        await product.expectThreads([{ title: 'Check the routes', status: 'working' }]);
        model.hold('routes').release();
        await product.expectProjectLine('From Check the routes All nine routes answer.');
        await product.expectThreads([{ title: 'Check the routes', status: 'idle' }]);
        await product.expectReply('Noted.');
      },
    },
  },
  negative: {
    'fails for another status, another title and a missing thread': {
      run: async ({ product, model }) => {
        const shown = [{ title: 'Check the routes', status: 'idle' }] as const;
        await product.startProject('Atlas Reader');
        model.script(call('ThreadCreate', { title: 'Check the routes', brief: 'Check every route.' }), say('It is on it.'), say('Noted.'));
        model.scriptFor('Check every route.', say('All nine routes answer.'));
        await product.send('Check the routes.');
        await product.expectProjectLine('From Check the routes All nine routes answer.');
        await expect(product.expectThreads([{ title: 'Check the routes', status: 'done' }], { against: shown })).rejects.toMatchObject(observedMismatch('lists ["Check the routes: idle"]'));
        await expect(product.expectThreads([{ title: 'Check the route', status: 'idle' }], { against: shown })).rejects.toMatchObject(observedMismatch('lists ["Check the routes: idle"]'));
        await expect(product.expectThreads([], { against: shown })).rejects.toMatchObject(observedMismatch('lists ["Check the routes: idle"]'));
        await product.expectThreads(shown);
        await product.expectReply('Noted.');
      },
    },
  },
});

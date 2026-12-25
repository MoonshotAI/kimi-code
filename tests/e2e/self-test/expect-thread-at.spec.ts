import { call, say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

function routesThread(told: string): string {
  const id = /thread-check-the-routes-[0-9a-z]+/.exec(told)?.[0];
  if (id === undefined) throw new Error('The coordinator was not told the id of the thread.');
  return id;
}
const LONG = Array.from({ length: 60 }, (_, index) => `Route ${index + 1} answers.`).join('\n\n');

selfTest('expectThreadAt', {
  positive: {
    'sees the message the thread was opened at': {
      run: async ({ product, model }) => {
        await product.startProject('Atlas Reader');
        model.script(call('ThreadCreate', { title: 'Check the routes', brief: 'Check every route.' }), say('It is on it.'));
        model.lane('main').unscripted({ reply: say('Noted.') });
        model.scriptFor('Check every route.', say('All nine routes answer.'), say('Search is the slowest.'));
        await product.send('Check the routes.');
        await product.expectProjectLine('From Check the routes All nine routes answer.');
        await product.waitIdle();
        model.script((request) => call('ForwardMessage', { to: routesThread(request.rawBody) }));
        await product.forwardToThread('Check the routes', 'which one is slowest?');
        await product.expectProjectLine('Search is the slowest.');
        await product.waitIdle();
        await product.followProjectLine('Forwarded to Check the routes', 'Check the routes');
        await product.expectThreadAt('Check the routes', 'which one is slowest?');
      },
    },
  },
  negative: {
    'fails for a message that is out of view': {
      run: async ({ product, model }) => {
        await product.startProject('Atlas Reader');
        model.script(call('ThreadCreate', { title: 'Check the routes', brief: 'Check every route.' }), say('It is on it.'));
        model.lane('main').unscripted({ reply: say('Noted.') });
        model.scriptFor('Check every route.', say(LONG));
        await product.send('Check the routes.');
        await product.expectProjectLine('From Check the routes Route 1 answers.');
        await product.waitIdle();
        await product.openThread('Check the routes');
        await product.expectThreadAt('Check the routes', 'Route 60 answers.');
        await expect(product.expectThreadAt('Check the routes', 'Route 1 answers.')).rejects.toThrow('to show the message "Route 1 answers."');
      },
    },
  },
});

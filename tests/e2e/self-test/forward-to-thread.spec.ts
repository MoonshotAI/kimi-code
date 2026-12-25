import { call, say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

function routesThread(told: string): string {
  const id = /thread-check-the-routes-[0-9a-z]+/.exec(told)?.[0];
  if (id === undefined) throw new Error('The coordinator was not told the id of the thread.');
  return id;
}

selfTest('forwardToThread', {
  positive: {
    'picks the thread in the @ menu and sends the message': {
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
        await product.expectProjectLine('Forwarded to Check the routes');
      },
    },
  },
  negative: {
    'fails for a thread the @ menu does not offer': {
      run: async ({ product, model }) => {
        await product.startProject('Atlas Reader');
        model.script(call('ThreadCreate', { title: 'Check the routes', brief: 'Check every route.' }), say('It is on it.'));
        model.lane('main').unscripted({ reply: say('Noted.') });
        model.scriptFor('Check every route.', say('All nine routes answer.'));
        await product.send('Check the routes.');
        await product.expectProjectLine('From Check the routes All nine routes answer.');
        await product.waitIdle();
        await expect(product.forwardToThread('Paint the door', 'any colour?')).rejects.toThrow('does not offer the thread "Paint the door"');
        await product.expectProjects(['Atlas Reader']);
      },
    },
  },
});

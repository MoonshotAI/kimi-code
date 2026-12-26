import { call, say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('sendInThread', {
  positive: {
    'opens the thread, sends the message to it alone and waits for its answer': {
      run: async ({ product, model }) => {
        await product.startProject('Atlas Reader');
        model.script(call('ThreadCreate', { title: 'Check the routes', brief: 'Check every route.' }), say('It is on it.'));
        model.lane('main').unscripted({ reply: say('Noted.') });
        model.scriptFor('Check every route.', say('All nine routes answer.'), say('Search is the slowest.'));
        await product.send('Check the routes.');
        await product.expectProjectLine('From Check the routes All nine routes answer.');
        await product.sendInThread('Check the routes', 'Which one is slowest?', 'Search is the slowest.');
        await product.expectProjectLine('Search is the slowest.');
        await product.waitIdle();
        const thread = model.requests().filter((request) => request.texts('user').join('\n').includes('Check every route.'));
        expect(thread.at(-1)?.texts('user').join('\n')).toContain('Which one is slowest?');
      },
    },
  },
  negative: {
    'fails when the project has no thread with that title': {
      run: async ({ product, model }) => {
        await product.startProject('Atlas Reader');
        await expect(product.sendInThread('Check the routes', 'Which one is slowest?', 'Never said.')).rejects.toThrow('found no thread "Check the routes"');
        model.script(say('Ready.'));
        await product.send('Are you ready?');
        await product.expectReply('Ready.');
      },
    },
  },
});

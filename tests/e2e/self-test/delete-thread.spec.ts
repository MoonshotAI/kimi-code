import { call, say, write } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('deleteThread', {
  positive: {
    'cancels and keeps the thread, then deletes it': {
      git: {},
      workspace: { 'README.md': '# Atlas\n' },
      run: async ({ product, model }) => {
        await product.startProject('Atlas Reader');
        model.script(call('ThreadCreate', { title: 'Check the routes', brief: 'Check every route.', worktree: true }), say('It is on it.'));
        model.lane('main').unscripted({ reply: say('Noted.') });
        model.scriptFor('Check every route.', write({ path: 'draft.md', content: 'First draft.\n' }), say('All nine routes answer.'));
        await product.send('Check the routes.');
        await product.expectProjectLine('From Check the routes All nine routes answer.');
        await product.waitIdle();
        await product.deleteThread('Check the routes', ['draft.md'], 'cancel');
        await product.expectThreads([{ title: 'Check the routes', status: 'idle' }]);
        await product.deleteThread('Check the routes', ['draft.md'], 'delete');
        await product.expectThreads([]);
      },
    },
  },
  negative: {
    'cancels when other files would be lost': {
      git: {},
      workspace: { 'README.md': '# Atlas\n' },
      run: async ({ product, model }) => {
        await product.startProject('Atlas Reader');
        model.script(call('ThreadCreate', { title: 'Check the routes', brief: 'Check every route.', worktree: true }), say('It is on it.'));
        model.lane('main').unscripted({ reply: say('Noted.') });
        model.scriptFor('Check every route.', write({ path: 'draft.md', content: 'First draft.\n' }), say('All nine routes answer.'));
        await product.send('Check the routes.');
        await product.expectProjectLine('From Check the routes All nine routes answer.');
        await product.waitIdle();
        await expect(product.deleteThread('Check the routes', [], 'delete')).rejects.toThrow('so it cancelled');
        await product.expectThreads([{ title: 'Check the routes', status: 'idle' }]);
      },
    },
  },
});

import { bash, call, say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('mergeThreads', {
  positive: {
    'brings the commits of a done thread into the main folder': {
      git: {},
      workspace: { 'README.md': '# Atlas\n' },
      run: async ({ product, model, workspace }) => {
        await product.startProject('Atlas Reader');
        model.script(call('ThreadCreate', { title: 'Check the routes', brief: 'Check every route.', worktree: true }), say('It is on it.'));
        model.lane('main').unscripted({ reply: say('Noted.') });
        model.scriptFor('Check every route.', bash({ command: "echo draft > draft.md && git add draft.md && git -c user.name=Thread -c user.email=thread@example.com commit -qm 'Add a draft'", description: 'Commit a draft' }), say('All nine routes answer.'));
        await product.send('Check the routes.');
        await product.expectProjectLine('Check the routes finished');
        await product.waitIdle();
        await product.markThreadDone('Check the routes');
        await product.mergeThreads(['Check the routes']);
        await workspace.expectFile('draft.md', 'draft\n');
      },
    },
  },
  negative: {
    'fails when nothing is ready to merge': {
      git: {},
      workspace: { 'README.md': '# Atlas\n' },
      run: async ({ product, model }) => {
        await product.startProject('Atlas Reader');
        model.script(call('ThreadCreate', { title: 'Check the routes', brief: 'Check every route.', worktree: true }), say('It is on it.'));
        model.lane('main').unscripted({ reply: say('Noted.') });
        model.scriptFor('Check every route.', say('All nine routes answer.'));
        await product.send('Check the routes.');
        await product.expectProjectLine('Check the routes finished');
        await product.waitIdle();
        await expect(product.mergeThreads(['Check the routes'])).rejects.toThrow('to be ready to merge');
      },
    },
  },
});

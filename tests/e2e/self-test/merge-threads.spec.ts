import { bash, call, say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

function routesThread(told: string): string {
  const id = /thread-check-the-routes-[0-9a-z]+/.exec(told)?.[0];
  if (id === undefined) throw new Error('The coordinator was not told the id of the thread.');
  return id;
}

selfTest('mergeThreads', {
  positive: {
    'answers the question of the coordinator, which then adds the commits to the main folder': {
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
        model.script(call('WrapUp', { recap: 'It is finished.', ask: 'What should happen with it?', options: ['Add to main on this computer', 'Leave it on its own branch'] }), say('The check is finished.'));
        await product.send('Is it finished?');
        await product.waitIdle();
        model.script((request) => call('MergeThreads', { thread_ids: [routesThread(request.rawBody)] }), say('The draft is in main now.'));
        await product.mergeThreads(['Check the routes']);
        await workspace.expectFile('draft.md', 'draft\n');
      },
    },
  },
  negative: {
    'fails when the coordinator has not asked': {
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
        await expect(product.mergeThreads(['Check the routes'])).rejects.toThrow('the project chat to offer "Add to main on this computer"');
      },
    },
  },
});

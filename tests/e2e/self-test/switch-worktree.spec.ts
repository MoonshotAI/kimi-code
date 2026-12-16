import { read, say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('switchWorktree', {
  positive: {
    'opens the checkout the user selected without reusing the previous conversation': {
      git: { branches: { alternate: { 'stop.txt': 'Elm\n' } } },
      workspace: { 'stop.txt': 'Linden\n' },
      run: async ({ product, workspace, model }) => {
        await workspace.git(['worktree', 'add', '../alternate', 'alternate']);
        model.script(say('The first trip is ready.'), read('stop.txt'), say('The new trip is ready.'));
        await product.send('Begin planning.');
        await product.waitIdle();
        await product.switchWorktree('alternate');
        await product.send('Read this stop.');
        await product.waitIdle();
        await product.expectReply('The new trip is ready.');
        const requests = model.requests('main');
        expect(requests[1]?.texts('assistant')).toEqual([]);
        expect(requests[2]?.texts('tool').at(-1)).toContain('Elm');
        await workspace.expectFile('stop.txt', 'Linden\n');
      },
    },
  },
  negative: {
    'refuses a prefix without selecting the longer checkout name': {
      git: { branches: { plan: { 'route.txt': 'Lake\n' } } },
      workspace: { 'route.txt': 'River\n' },
      run: async ({ product, workspace, model }) => {
        await workspace.git(['worktree', 'add', '../planning', 'plan']);
        await expect(product.switchWorktree('plan')).rejects.toThrow('needs one checkout named');
        model.script(read('route.txt'), say('The current route is open.'));
        await product.send('Read the original route.');
        await product.waitIdle();
        await product.expectReply('The current route is open.');
        expect(model.requests('main')[1]?.texts('tool').at(-1)).toContain('River');
        await workspace.expectFile('route.txt', 'River\n');
      },
    },
  },
});

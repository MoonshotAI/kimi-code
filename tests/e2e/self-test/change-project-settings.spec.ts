import { expect, selfTest } from '../support/scenario';

selfTest('changeProjectSettings', {
  positive: {
    'changes the name, the goal, the limit and the notifications': {
      run: async ({ product }) => {
        await product.startProject('Atlas Reader');
        await product.changeProjectSettings({ name: 'Atlas', goal: 'Tablets.', threadsAtOnce: 3, notifyThreads: 'Never' });
        await product.expectProjectSettings({ name: 'Atlas', goal: 'Tablets.', threadsAtOnce: 3, notifyThreads: 'Never' });
        await product.expectProjects(['Atlas']);
      },
    },
  },
  negative: {
    'fails for a limit the settings do not offer': {
      run: async ({ product }) => {
        await product.startProject('Atlas Reader');
        await expect(product.changeProjectSettings({ threadsAtOnce: 999 })).rejects.toThrow('could not press 999');
        await product.expectProjects(['Atlas Reader']);
      },
    },
  },
});

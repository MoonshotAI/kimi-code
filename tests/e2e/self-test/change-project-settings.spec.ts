import { expect, selfTest } from '../support/scenario';

selfTest('changeProjectSettings', {
  positive: {
    'changes the name, the goal and the limit': {
      run: async ({ product }) => {
        await product.startProject('Atlas Reader');
        await product.changeProjectSettings({ name: 'Atlas', goal: 'Tablets.', threadsAtOnce: 3 });
        await product.expectProjectSettings({ name: 'Atlas', goal: 'Tablets.', threadsAtOnce: 3 });
        await product.expectProjects(['Atlas']);
      },
    },
    'changes which threads may notify': {
      onlyOn: ['desktop'],
      reason: 'The browser of the test gives the Web UI no permission to notify, so these choices are switched off there.',
      run: async ({ product }) => {
        await product.startProject('Atlas Reader');
        await product.changeProjectSettings({ notifyMe: false });
        await product.expectProjectSettings({ notifyMe: false });
        await product.changeProjectSettings({ notifyMe: true });
        await product.changeProjectSettings({ notifyThreads: 'Never' });
        await product.expectProjectSettings({ notifyMe: true, notifyThreads: 'Never' });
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

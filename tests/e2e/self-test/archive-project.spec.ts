import { expect, selfTest } from '../support/scenario';

selfTest('archiveProject', {
  positive: {
    'takes the project out of the sidebar': {
      run: async ({ product }) => {
        await product.startProject('Atlas Reader');
        await product.archiveProject('Atlas Reader');
        await product.expectProjects([]);
      },
    },
  },
  negative: {
    'fails for a project that is not in the sidebar': {
      run: async ({ product }) => {
        await product.startProject('Atlas Reader');
        await expect(product.archiveProject('Atlas')).rejects.toThrow('needs one project named "Atlas"');
        await product.expectProjects(['Atlas Reader']);
      },
    },
  },
});

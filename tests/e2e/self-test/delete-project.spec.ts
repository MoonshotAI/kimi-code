import { expect, selfTest } from '../support/scenario';

selfTest('deleteProject', {
  positive: {
    'reads what goes and what stays, then deletes': {
      run: async ({ product, workspace }) => {
        await product.startProject('Atlas Reader');
        const says = {
          deleted: ['4 sub-session templates Code changes, Review, Research and 1 more'],
          stays: [`Your folder ${workspace.path('.')} and its code`, 'Its worktrees and branches', 'This project’s chat, which moves to Sessions'],
        };
        await product.deleteProject('Atlas Reader', says);
        await product.expectProjects([]);
      },
    },
  },
  negative: {
    'cancels when the dialog says something else': {
      run: async ({ product, workspace }) => {
        await product.startProject('Atlas Reader');
        const says = {
          deleted: ['4 sub-session templates Code changes, Review, Research and 1 more'],
          stays: [`Your folder ${workspace.path('.')} and its code`, 'Its worktrees and branches', 'This project’s chat, which moves to Sessions'],
        };
        await expect(product.deleteProject('Atlas Reader', { ...says, stays: ['Nothing'] })).rejects.toThrow('so it cancelled');
        await product.expectProjects(['Atlas Reader']);
      },
    },
  },
});

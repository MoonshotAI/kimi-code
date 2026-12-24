import { expect, observedMismatch, selfTest } from '../support/scenario';

selfTest('expectProjects', {
  positive: {
    'reads an empty section, then the project in it': {
      run: async ({ product }) => {
        await product.expectProjects([]);
        await product.startProject('Atlas Reader');
        await product.expectProjects(['Atlas Reader']);
      },
    },
  },
  negative: {
    'fails for another name and for an empty section': {
      run: async ({ product }) => {
        await product.startProject('Atlas Reader');
        await expect(product.expectProjects(['Atlas'], { against: ['Atlas Reader'] })).rejects.toMatchObject(observedMismatch('lists the projects ["Atlas Reader"]'));
        await expect(product.expectProjects([], { against: ['Atlas Reader'] })).rejects.toMatchObject(observedMismatch('lists the projects ["Atlas Reader"]'));
      },
    },
  },
});

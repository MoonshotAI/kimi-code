import { expect, selfTest } from '../support/scenario';

selfTest('addProjectFolder', {
  positive: {
    'types or drops a folder, and allows the project to read it when it is outside': {
      outsideFiles: { 'drawings/plan.txt': 'North wall\n' },
      run: async ({ product, outsideFolder }) => {
        await product.startProject('Atlas Reader');
        await product.addProjectFolder(outsideFolder('drawings').path);
        await product.expectProjectFiles([{ name: 'drawings', note: '1 item' }]);
      },
    },
  },
  negative: {
    'fails for a folder that does not exist': {
      outsideFiles: { 'drawings/plan.txt': 'North wall\n' },
      run: async ({ product, outsideFolder }) => {
        await product.startProject('Atlas Reader');
        await expect(product.addProjectFolder(`${outsideFolder('drawings').path}/missing`)).rejects.toThrow('to be added');
        await product.expectProjects(['Atlas Reader']);
      },
    },
  },
});

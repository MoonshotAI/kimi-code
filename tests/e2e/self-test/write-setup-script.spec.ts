import { expect, selfTest } from '../support/scenario';

selfTest('writeSetupScript', {
  positive: {
    'saves the script and approves it': {
      git: {},
      workspace: { 'README.md': '# Atlas\n' },
      run: async ({ product }) => {
        await product.startProject('Atlas Reader');
        await product.writeSetupScript('echo first');
        await product.expectSetupScript('Approved');
      },
    },
  },
  negative: {
    'fails when the folder is not a repository': {
      run: async ({ product }) => {
        await product.startProject('Atlas Reader');
        await expect(product.writeSetupScript('echo first')).rejects.toThrow('could not press the setup script');
        await product.expectProjects(['Atlas Reader']);
      },
    },
  },
});

import { expect, observedMismatch, selfTest } from '../support/scenario';

selfTest('expectSetupScript', {
  positive: {
    'reads that there is no script, then that it is approved': {
      git: {},
      workspace: { 'README.md': '# Atlas\n' },
      run: async ({ product }) => {
        await product.startProject('Atlas Reader');
        await product.expectSetupScript('No script');
        await product.writeSetupScript('echo first');
        await product.expectSetupScript('Approved');
      },
    },
  },
  negative: {
    'fails for another status': {
      git: {},
      workspace: { 'README.md': '# Atlas\n' },
      run: async ({ product }) => {
        await product.startProject('Atlas Reader');
        await expect(product.expectSetupScript('Approved', { against: 'No script' })).rejects.toMatchObject(observedMismatch('shown as "No script"'));
      },
    },
  },
});

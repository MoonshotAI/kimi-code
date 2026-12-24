import { expect, observedMismatch, selfTest } from '../support/scenario';

selfTest('expectProjectFiles', {
  positive: {
    'reads an empty list, then a folder with its number of items': {
      outsideFiles: { 'drawings/plan.txt': 'North wall\n' },
      run: async ({ product, outsideFolder }) => {
        await product.startProject('Atlas Reader');
        await product.expectProjectFiles([]);
        await product.addProjectFolder(outsideFolder('drawings').path);
        await product.expectProjectFiles([{ name: 'drawings', note: '1 item' }]);
      },
    },
  },
  negative: {
    'fails for another note and for another name': {
      outsideFiles: { 'drawings/plan.txt': 'North wall\n' },
      run: async ({ product, outsideFolder }) => {
        await product.startProject('Atlas Reader');
        await product.addProjectFolder(outsideFolder('drawings').path);
        const shown = [{ name: 'drawings', note: '1 item' }];
        await expect(product.expectProjectFiles([{ name: 'drawings', note: 'Not found' }], { against: shown })).rejects.toMatchObject(observedMismatch('shows ["drawings, 1 item"]'));
        await expect(product.expectProjectFiles([{ name: 'drawing', note: '1 item' }], { against: shown })).rejects.toMatchObject(observedMismatch('shows ["drawings, 1 item"]'));
      },
    },
  },
});

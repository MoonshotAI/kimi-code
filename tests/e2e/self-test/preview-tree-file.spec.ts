import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

const files = { 'north/route.txt': 'North pier', 'south/route.txt': 'South pier' };

selfTest('previewTreeFile', {
  positive: {
    'follows both folder and filename when choosing a preview': {
      workspace: files,
      run: async ({ product, model }) => {
        model.script(say('The maps are ready.'));
        await product.send('Check the routes');
        await product.waitIdle();
        await product.previewTreeFile('north/route.txt', 'North pier');
        await product.previewTreeFile('south/route.txt', 'South pier');
      },
    },
  },
  negative: {
    'rejects a line in the conversation and a different file with the same name': {
      workspace: files,
      run: async ({ product, model }) => {
        model.script(say('North pier'));
        await product.send('Where are we?');
        await product.waitIdle();
        await product.previewTreeFile('north/route.txt', 'North pier');
        await expect(product.previewTreeFile('south/route.txt', 'North pier')).rejects.toThrow('expected the preview to show');
        await product.reopenFilesPanel('South pier');
      },
    },
  },
});

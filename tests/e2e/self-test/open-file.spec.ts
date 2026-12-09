import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('openFile', {
  positive: {
    'opens the file link in the reply and selects its existing tab on the next click': {
      workspace: { 'records.csv': 'name,value\nExample,12\n' },
      run: async ({ product, model }) => {
        model.script(say('Open [records.csv](records.csv).'));
        await product.send('Show the records file.');
        await product.waitIdle();
        await product.expectReply('Open');
        await product.openFile('records.csv');
        await product.expectFilePreview({ path: 'records.csv', cells: ['Example', '12'], tabs: ['records.csv'] });
        await product.openFile('records.csv');
        await product.expectFilePreview({ path: 'records.csv', cells: ['Example'], tabs: ['records.csv'] });
      },
    },
  },
  negative: {
    'rejects a filename that has no link in the reply': {
      workspace: { 'records.csv': 'name,value\nExample,12\n' },
      run: async ({ product, model }) => {
        model.script(say('There is no file link in this reply.'));
        await product.send('Tell me about the workspace.');
        await product.waitIdle();
        await product.expectReply('There is no file link in this reply.');
        await expect(product.openFile('records.csv')).rejects.toThrow('needs exactly one file link');
        expect(model.requests('main')).toHaveLength(1);
      },
    },
  },
});

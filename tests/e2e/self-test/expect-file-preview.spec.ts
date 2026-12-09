import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

const FILES = {
  'first.csv': 'name,note\nFirst,"First line, with comma\nSecond ""line"""\n',
  'second.csv': 'name,note\nSecond,Another cell\n',
};
const REPLY = 'Open [first.csv](first.csv) and [second.csv](second.csv).';

selfTest('expectFilePreview', {
  positive: {
    'reads a multiline CSV cell from the selected document table': {
      workspace: FILES,
      run: async ({ product, model }) => {
        model.script(say(REPLY));
        await product.send('Show the CSV files.');
        await product.waitIdle();
        await product.expectReply('Open');
        await product.openFile('first.csv');
        await product.expectFilePreview({ path: 'first.csv', cells: ['First', 'First line, with comma\nSecond "line"'], tabs: ['first.csv'] });
      },
    },
  },
  negative: {
    'rejects an unopened preview, hidden cells, a wrong cell, and a missing tab': {
      workspace: FILES,
      run: async ({ product, model }) => {
        model.script(say(REPLY));
        await product.send('Show the CSV files.');
        await product.waitIdle();
        await product.expectReply('Open');
        await expect(product.expectFilePreview({ path: 'first.csv', cells: ['First'] })).rejects.toThrow('not selected');
        await product.openFile('first.csv');
        await product.expectFilePreview({ path: 'first.csv', cells: ['First'] });
        await product.openFile('second.csv');
        await product.expectFilePreview({ path: 'second.csv', cells: ['Second'] });
        await expect(product.expectFilePreview({ path: 'first.csv', cells: ['First'] })).rejects.toThrow('not selected');
        await expect(product.expectFilePreview({ path: 'second.csv', cells: ['First'] })).rejects.toThrow('did not find the cell');
        await expect(product.expectFilePreview({ path: 'second.csv', cells: ['Second'], tabs: ['missing.csv'] })).rejects.toThrow('needs exactly one visible tab');
      },
    },
  },
});

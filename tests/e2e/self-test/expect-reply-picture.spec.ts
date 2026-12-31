import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest, solidPng } from '../support/scenario';

const PURPLE = [150, 40, 200] as const;
const GREEN = [20, 160, 60] as const;

selfTest('expectReplyPicture', {
  positive: {
    'finds a picture of the latest reply': {
      workspace: { 'chart.png': solidPng(40, 20, [...PURPLE, 255]) },
      run: async ({ product, model }) => {
        model.script(say('![Chart](chart.png)\n\nHere it is.'));
        await product.send('Show the chart.');
        await product.waitIdle();
        await product.expectReplyPicture('Chart', PURPLE);
      },
    },
  },
  negative: {
    'fails when the picture shows something else': {
      workspace: { 'chart.png': solidPng(40, 20, [...GREEN, 255]) },
      run: async ({ product, model }) => {
        model.script(say('![Chart](chart.png)\n\nHere it is.'));
        await product.send('Show the chart.');
        await product.waitIdle();
        await expect(product.expectReplyPicture('Chart', PURPLE)).rejects.toThrow('the picture "Chart" to be shown in the reply');
        await product.expectReplyPicture('Chart', GREEN);
      },
    },
    'fails when the file of the picture is missing': {
      run: async ({ product, model }) => {
        model.script(say('![Chart](chart.png)\n\nHere it is.'));
        await product.send('Show the chart.');
        await product.waitIdle();
        await expect(product.expectReplyPicture('Chart', PURPLE)).rejects.toThrow('the picture "Chart" to be shown in the reply');
        await product.expectReply('Here it is.');
      },
    },
  },
});

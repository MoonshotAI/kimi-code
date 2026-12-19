import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

const FIRST = 'Summarise this folder for me.';

selfTest('sendWithoutProject', {
  positive: {
    'asks the user to create a project, then sends the message once in the project the user created': {
      withoutProject: true,
      onlyOn: ['web'],
      reason: 'Only the Web UI lets the user create the first project from the page.',
      run: async ({ product, model }) => {
        model.script(say('The folder holds a README.'));
        await product.sendWithoutProject(FIRST);
        await product.waitIdle();
        await product.expectReply('The folder holds a README.');
        expect(model.requests('main')).toHaveLength(1);
        expect(model.requests('main')[0]?.userTextsSinceReply).toEqual([FIRST]);
      },
    },
  },
  negative: {
    'fails when the product already has a project, because the message goes out': {
      run: async ({ product, model }) => {
        model.script(say('Sent straight away.'));
        await expect(product.sendWithoutProject(FIRST)).rejects.toThrow('it sent');
        await product.waitIdle();
        await product.expectReply('Sent straight away.');
        expect(model.requests('main')).toHaveLength(1);
      },
    },
  },
});

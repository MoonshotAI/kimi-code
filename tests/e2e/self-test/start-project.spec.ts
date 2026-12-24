import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('startProject', {
  positive: {
    'creates the project in the open folder and shows the welcome message in its chat': {
      run: async ({ product, model }) => {
        await product.startProject('Atlas Reader');
        model.script(say('Ready.'));
        await product.send('Are you ready?');
        await product.expectReply('Ready.');
        expect(model.requests('main')[0]?.view.tools.map((tool) => tool.name)).toContain('ThreadCreate');
      },
    },
  },
  negative: {
    'refuses a second project with the same name': {
      run: async ({ product, model }) => {
        await product.startProject('Atlas Reader');
        await expect(product.startProject('Atlas Reader')).rejects.toThrow('already in the sidebar');
        model.script(say('Ready.'));
        await product.send('Are you ready?');
        await product.expectReply('Ready.');
      },
    },
  },
});

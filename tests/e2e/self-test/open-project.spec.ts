import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('openProject', {
  positive: {
    'switches between the chats of two projects': {
      run: async ({ product, model }) => {
        model.script(say('Atlas is ready.'), say('Borealis is ready.'));
        await product.startProject('Atlas Reader');
        await product.send('Is Atlas ready?');
        await product.expectReply('Atlas is ready.');
        await product.startProject('Borealis');
        await product.send('Is Borealis ready?');
        await product.expectReply('Borealis is ready.');
        await product.openProject('Atlas Reader');
        await product.expectReply('Atlas is ready.');
      },
    },
  },
  negative: {
    'fails when the sidebar has no project with that name': {
      run: async ({ product, model }) => {
        await product.startProject('Atlas Reader');
        await expect(product.openProject('Atlas')).rejects.toThrow('needs one project named "Atlas" in the sidebar');
        model.script(say('Ready.'));
        await product.send('Are you ready?');
        await product.expectReply('Ready.');
      },
    },
  },
});

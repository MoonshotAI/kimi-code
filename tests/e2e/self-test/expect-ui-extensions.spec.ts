import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

const IN_THE_APP = { onlyOn: ['desktop', 'web'], reason: 'Only the app has a place for UI extensions.' } as const;

selfTest('expectUiExtensions', {
  positive: {
    'finds them on in a canary build and leaves the message input usable': {
      ...IN_THE_APP,
      releaseChannel: 'canary',
      run: async ({ product, model }) => {
        model.script(say('Still here.'));
        await product.expectUiExtensions('on');
        await product.send('Are you there?');
        await product.expectReply('Still here.');
      },
    },
    'finds them off in a stable build and leaves the message input usable': {
      ...IN_THE_APP,
      releaseChannel: 'stable',
      run: async ({ product, model }) => {
        model.script(say('Still here.'));
        await product.expectUiExtensions('off');
        await product.send('Are you there?');
        await product.expectReply('Still here.');
      },
    },
  },
  negative: {
    'fails when a canary build is expected to keep them off': {
      ...IN_THE_APP,
      releaseChannel: 'canary',
      run: async ({ product }) => {
        await expect(product.expectUiExtensions('off')).rejects.toThrow('offers Plugin Dev');
        await product.expectComposer('');
      },
    },
    'fails when a stable build is expected to turn them on': {
      ...IN_THE_APP,
      releaseChannel: 'stable',
      run: async ({ product }) => {
        await expect(product.expectUiExtensions('on')).rejects.toThrow('does not offer Plugin Dev');
        await product.expectComposer('');
      },
    },
  },
});

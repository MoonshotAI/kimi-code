import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

const WORKSPACE = { 'api/port.txt': '8080\n' };

selfTest('chooseDraftProject', {
  positive: {
    'switches a new conversation to another project': {
      workspace: WORKSPACE,
      run: async ({ product, model }) => {
        model.script(say('Ready.'));
        await product.newProject('api');
        await product.newSessionIn('workspace');
        await product.chooseDraftProject('api');
        await product.send('First errand');
        await product.waitIdle();
        await product.expectReply('Ready.');
      },
    },
  },
  negative: {
    'fails when the new conversation is in that project already': {
      workspace: WORKSPACE,
      run: async ({ product }) => {
        await product.newProject('api');
        await product.newSessionIn('api');
        await expect(product.chooseDraftProject('api')).rejects.toThrow('already in that project');
        await product.expectComposer('');
      },
    },
    'fails once the conversation has messages': {
      workspace: WORKSPACE,
      run: async ({ product, model }) => {
        model.script(say('Ready.'));
        await product.newProject('api');
        await product.newSessionIn('workspace');
        await product.send('First errand');
        await product.waitIdle();
        await expect(product.chooseDraftProject('api')).rejects.toThrow('needs a new, empty conversation');
        await product.expectReply('Ready.');
      },
    },
  },
});

import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('newProject', {
  positive: {
    'adds the folder as another project': {
      workspace: { 'api/port.txt': '8080\n' },
      run: async ({ product, model }) => {
        model.script(say('Ready.'));
        await product.send('First errand');
        await product.waitIdle();
        await product.newProject('api');
        await product.newSessionIn('workspace');
        await product.openSession('First errand');
        await product.expectReply('Ready.');
      },
    },
  },
  negative: {
    'fails when the project is already there': {
      workspace: { 'api/port.txt': '8080\n' },
      run: async ({ product, model }) => {
        model.script(say('Ready.'));
        await product.send('First errand');
        await product.waitIdle();
        await expect(product.newProject('workspace')).rejects.toThrow('already in the sidebar');
        await product.expectReply('Ready.');
      },
    },
  },
});

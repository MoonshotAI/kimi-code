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
    'adds two folders to one project': {
      workspace: { 'api/port.txt': '8080\n', 'site/host.txt': 'orchard\n' },
      run: async ({ product, model, workspace }) => {
        model.script(say('Ready.'));
        await product.newProject('api', 'site');
        await product.newSessionIn('api');
        await product.send('First errand');
        await product.waitIdle();
        await product.previewTreeFile('host.txt', 'orchard', workspace.path('site'));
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

import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

const DESKTOP_ONLY = { onlyOn: ['desktop'], reason: 'Only Desktop shows a failure page to retry from when its local server cannot start.' } as const;

selfTest('retryConnection', {
  positive: {
    'starts the local server and opens the main window once the cause is gone': {
      ...DESKTOP_ONLY,
      serverFolderTaken: true,
      run: async ({ product, model, freeServerFolder }) => {
        await product.expectStartupFailure('server/instances');
        await freeServerFolder();
        await product.retryConnection();
        model.script(say('Connected.'));
        await product.send('Hello?');
        await product.waitIdle();
        await product.expectReply('Connected.');
      },
    },
  },
  negative: {
    'fails when the cause is still there, because the server fails to start again': {
      ...DESKTOP_ONLY,
      serverFolderTaken: true,
      run: async ({ product }) => {
        await expect(product.retryConnection()).rejects.toThrow('failed to start again');
        await product.expectStartupFailure('server/instances');
      },
    },
    'fails when the local server already started': {
      ...DESKTOP_ONLY,
      run: async ({ product }) => {
        await expect(product.retryConnection()).rejects.toThrow('shows its main window');
        await product.expectComposer('');
      },
    },
  },
});

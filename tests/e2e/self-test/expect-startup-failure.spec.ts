import { expect, selfTest } from '../support/scenario';

const DESKTOP_ONLY = { onlyOn: ['desktop'], reason: 'Only Desktop shows a failure page when its local server cannot start.' } as const;

selfTest('expectStartupFailure', {
  positive: {
    'finds the failure page and the reason when the server folder is taken by a file': {
      ...DESKTOP_ONLY,
      serverFolderTaken: true,
      run: async ({ product, freeServerFolder }) => {
        await product.expectStartupFailure('server/instances');
        await freeServerFolder();
        await product.retryConnection();
      },
    },
  },
  negative: {
    'fails when the local server starts, because the main window opens instead': {
      ...DESKTOP_ONLY,
      run: async ({ product }) => {
        await expect(product.expectStartupFailure('server/instances')).rejects.toThrow('started its local server');
        await product.expectComposer('');
      },
    },
    'fails when the page gives another reason': {
      ...DESKTOP_ONLY,
      serverFolderTaken: true,
      run: async ({ product }) => {
        await expect(product.expectStartupFailure('the disk is full')).rejects.toThrow('does not say');
        await product.expectStartupFailure('server/instances');
      },
    },
  },
});

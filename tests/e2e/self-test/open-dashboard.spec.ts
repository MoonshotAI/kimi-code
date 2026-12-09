import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('openDashboard', {
  positive: {
    'opens the dashboard from the sidebar': {
      run: async ({ product, model }) => {
        model.script(say('Ready.'));
        await product.send('Open the workspace.');
        await product.waitIdle();
        await product.openDashboard('empty');
        await product.openSession('Open the workspace.');
      },
    },
  },
  negative: {
    'rejects an empty board when saved cards are expected': {
      run: async ({ product, model }) => {
        model.script(say('Ready.'));
        await product.send('Open the workspace.');
        await product.waitIdle();
        await product.openDashboard('empty');
        await expect(product.openDashboard('populated')).rejects.toThrow('found empty');
        await product.openSession('Open the workspace.');
      },
    },
  },
});

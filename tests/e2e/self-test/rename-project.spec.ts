import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('renameProject', {
  positive: {
    'renames the same project twice without replacing its conversation': {
      run: async ({ product, model }) => {
        model.script(say('It is sunny.'));
        await product.send('Check the weather');
        await product.waitIdle();
        await product.renameProject('workspace', 'Forecasts');
        await product.renameProject('Forecasts', 'Local weather');
        await product.expectSessions(['Check the weather']);
        await product.expectReply('It is sunny.');
      },
    },
  },
  negative: {
    'does not rename a project when only a different name is available': {
      run: async ({ product, model }) => {
        model.script(say('Ready.'));
        await product.send('Start a forecast');
        await product.waitIdle();
        await expect(product.renameProject('Missing project', 'Weather')).rejects.toThrow('needs one project named');
        await product.renameProject('workspace', 'Weather');
        await product.expectReply('Ready.');
      },
    },
  },
});

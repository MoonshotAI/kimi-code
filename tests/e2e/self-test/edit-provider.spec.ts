import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('editProvider', {
  positive: {
    'makes the renamed provider available under its new name': {
      run: async ({ product, model }) => {
        await product.addProvider({ name: 'Sandbox', apiKey: 'sk-sandbox', baseUrl: model.baseUrl, models: [{ id: 'sandbox-model', contextSize: 262_144 }] });
        await product.editProvider('Sandbox', { displayName: 'Workshop' });
        await expect(product.deleteProvider('Sandbox')).rejects.toThrow('shows only');
        await product.editProvider('Workshop', { apiKey: 'sk-workshop' });
        await product.switchModel('sandbox-model');
        model.script(say('The workshop is open.'));
        await product.send('Are we connected?');
        await product.waitIdle();
        await product.expectReply('The workshop is open.');
        expect(model.requests('main')[0]?.authorization).toMatch(/ sk-workshop$/);
      },
    },
  },
  negative: {
    'rejects a missing provider without changing another key': {
      run: async ({ product, model }) => {
        await expect(product.editProvider('Not configured', { apiKey: 'sk-wrong' })).rejects.toThrow('shows only');
        model.script(say('The original provider answered.'));
        await product.send('Which service is active?');
        await product.waitIdle();
        await product.expectReply('The original provider answered.');
        expect(model.requests('main')[0]?.authorization).toMatch(/ sk-testkit$/);
      },
    },
  },
});

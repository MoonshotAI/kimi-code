import { say } from '@moonshot-ai/testkit/model';

import { DEFAULT_MODEL, expect, selfTest } from '../support/scenario';

const SPARE = 'Spare Model';

selfTest('logOutOfProvider', {
  positive: {
    'removes the provider the user picks, so the model menu no longer offers its model': {
      run: async ({ product, model, configure }) => {
        await configure((config) => ({
          ...config,
          providers: { ...config.providers, spare: { type: 'kimi', baseUrl: model.baseUrl, apiKey: 'sk-spare' } },
          models: { ...config.models, spare: { provider: 'spare', model: 'spare-model', maxContextSize: 262_144, displayName: SPARE } },
        }));
        await product.restart();
        await product.logOutOfProvider('spare');
        await expect(product.switchModel(SPARE)).rejects.toThrow('offers only');
        model.script(say('Still the default model.'));
        await product.send('Who answers?');
        await product.waitIdle();
        await product.expectReply('Still the default model.');
        expect(model.requests('main')[0]?.view.model).toBe(DEFAULT_MODEL.modelName);
      },
    },
  },
  negative: {
    'fails without removing anything for a provider the list does not show': {
      run: async ({ product, model }) => {
        await expect(product.logOutOfProvider('spare')).rejects.toThrow('found no provider "spare"');
        model.script(say('Still the default model.'));
        await product.send('Who answers?');
        await product.waitIdle();
        await product.expectReply('Still the default model.');
      },
    },
  },
});

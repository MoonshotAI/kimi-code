import { held, say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

const ALT_MODEL = 'Alt Model';

selfTest('deleteProvider', {
  positive: {
    'deletes a provider the user added, so the model menu no longer offers its model': {
      run: async ({ product, model, models }) => {
        await product.addProvider({ name: 'Alt Lab', apiKey: 'sk-alt-key', baseUrl: model.baseUrl, models: [{ id: 'alt-model', contextSize: 262_144, displayName: ALT_MODEL }] });
        await product.deleteProvider('Alt Lab');
        await expect(product.switchModel(ALT_MODEL)).rejects.toThrow('offers only');
        model.script(say('Still the default model.'));
        await product.send('Who answers?');
        await product.waitIdle();
        await product.expectReply('Still the default model.');
        expect(model.requests('main')[0]?.view.model).toBe(models.main.model);
      },
    },
  },
  negative: {
    'fails for a provider the list does not show': {
      run: async ({ product, model, models }) => {
        await expect(product.deleteProvider('Alt Lab')).rejects.toThrow('shows only');
        model.script(say('Still the default model.'));
        await product.send('Who answers?');
        await product.waitIdle();
        await product.expectReply('Still the default model.');
        expect(model.requests('main')[0]?.view.model).toBe(models.main.model);
      },
    },
    'fails while a turn is running': {
      run: async ({ product, model }) => {
        model.script(held('busy', say('Finished with every provider still there.'), 1));
        await product.send('Take your time.');
        await model.hold('busy').reached();
        await expect(product.deleteProvider('testkit')).rejects.toThrow('needs an idle product');
        model.hold('busy').release();
        await product.waitIdle();
        await product.expectReply('Finished with every provider still there.');
      },
    },
  },
});

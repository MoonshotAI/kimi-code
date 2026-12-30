import { held, say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

function altLab(baseUrl: string, models: readonly { readonly id: string; readonly contextSize: number; readonly displayName?: string }[]) {
  return { name: 'Alt Lab', apiKey: 'sk-alt-key', baseUrl, models };
}

selfTest('addProvider', {
  positive: {
    'adds a provider whose model then answers with the key the user typed': {
      run: async ({ product, model }) => {
        model.script(say('Answered through Alt Lab.'));
        await product.addProvider(altLab(model.baseUrl, [{ id: 'alt-model', contextSize: 262_144, displayName: 'Alt Model' }]));
        await product.switchModel('Alt Model');
        await product.send('Who answers?');
        await product.waitIdle();
        await product.expectReply('Answered through Alt Lab.');
        const [request] = model.requests('main');
        expect(request?.view.model).toBe('alt-model');
        expect(request?.authorization).toMatch(/ sk-alt-key$/);
      },
    },
    'adds a provider with two models and offers the second one': {
      run: async ({ product, model }) => {
        model.script(say('Answered by the second Alt model.'));
        await product.addProvider(
          altLab(model.baseUrl, [
            { id: 'alt-model-7', contextSize: 262_144, displayName: 'Alt Seven' },
            { id: 'alt-model-8', contextSize: 131_072, displayName: 'Alt Eight' },
          ]),
        );
        await product.switchModel('Alt Eight');
        await product.send('Who answers?');
        await product.waitIdle();
        await product.expectReply('Answered by the second Alt model.');
        expect(model.requests('main')[0]?.view.model).toBe('alt-model-8');
      },
    },
  },
  negative: {
    'fails when the provider list already has that name': {
      run: async ({ product, model, models }) => {
        const alt = altLab(model.baseUrl, [{ id: 'alt-model', contextSize: 262_144, displayName: 'Alt Model' }]);
        await product.addProvider(alt);
        await expect(product.addProvider(alt)).rejects.toThrow('already has it');
        model.script(say('Still the default model.'));
        await product.send('Who answers?');
        await product.waitIdle();
        await product.expectReply('Still the default model.');
        expect(model.requests('main')[0]?.view.model).toBe(models.main.model);
      },
    },
    'fails when the form refuses the provider': {
      run: async ({ product, model, models }) => {
        await expect(product.addProvider(altLab(model.baseUrl, [{ id: 'alt-model', contextSize: 0 }]))).rejects.toThrow('the form says "Max context size must be a positive integer"');
        model.script(say('Still the default model.'));
        await product.send('Who answers?');
        await product.waitIdle();
        await product.expectReply('Still the default model.');
        expect(model.requests('main')[0]?.view.model).toBe(models.main.model);
      },
    },
    'fails while a turn is running': {
      run: async ({ product, model }) => {
        model.script(held('busy', say('Finished before the provider was added.'), 1));
        await product.send('Take your time.');
        await model.hold('busy').reached();
        await expect(product.addProvider(altLab(model.baseUrl, [{ id: 'alt-model', contextSize: 262_144 }]))).rejects.toThrow('needs an idle product');
        model.hold('busy').release();
        await product.waitIdle();
        await product.expectReply('Finished before the provider was added.');
      },
    },
  },
});

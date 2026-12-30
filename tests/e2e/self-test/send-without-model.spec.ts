import { held, say } from '@moonshot-ai/testkit/model';

import { DEFAULT_MODEL, expect, selfTest } from '../support/scenario';

const QUESTION = 'Who answers now?';

selfTest('sendWithoutModel', {
  positive: {
    'asks for a model and sends nothing once the provider of the session model is deleted, then sends after the user picks one': {
      run: async ({ product, model }) => {
        await product.addProvider({ name: 'Alt Lab', apiKey: 'sk-alt-key', baseUrl: model.baseUrl, models: [{ id: 'alt-model', contextSize: 262_144, displayName: 'Alt Model' }] });
        await product.switchModel('Alt Model');
        await product.deleteProvider('Alt Lab');
        await product.sendWithoutModel(QUESTION);
        expect(model.requests('main')).toHaveLength(0);
        await product.switchModel(DEFAULT_MODEL.modelName);
        model.script(say('The default model answers.'));
        await product.submit(QUESTION);
        await product.waitIdle();
        await product.expectReply('The default model answers.');
        expect(model.requests('main')[0]?.view.model).toBe(DEFAULT_MODEL.modelName);
      },
    },
  },
  negative: {
    'fails when the session has a model, because the message goes out': {
      run: async ({ product, model }) => {
        model.script(say('Sent straight away.'));
        await expect(product.sendWithoutModel(QUESTION)).rejects.toThrow('it sent');
        await product.waitIdle();
        await product.expectReply('Sent straight away.');
        expect(model.requests('main')).toHaveLength(1);
      },
    },
    'fails while a turn is running': {
      run: async ({ product, model }) => {
        model.script(held('busy', say('Finished before anything else was sent.'), 1));
        await product.send('Take your time.');
        await model.hold('busy').reached();
        await expect(product.sendWithoutModel(QUESTION)).rejects.toThrow('needs an idle product');
        model.hold('busy').release();
        await product.waitIdle();
        await product.expectReply('Finished before anything else was sent.');
        expect(model.requests('main')).toHaveLength(1);
      },
    },
  },
});

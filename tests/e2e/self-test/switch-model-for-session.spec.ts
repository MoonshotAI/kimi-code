import { say } from '@moonshot-ai/testkit/model';

import { DEFAULT_MODEL, expect, selfTest } from '../support/scenario';

const SECOND = 'Second Model';
const TWO_MODELS = { config: { models: { second: { provider: 'testkit', model: 'testkit-second-model', maxContextSize: 262_144, displayName: SECOND } } } };

selfTest('switchModelForSession', {
  positive: {
    'switches the model without saving it as the default, so the next request goes to it and another terminal does not': {
      ...TWO_MODELS,
      run: async ({ product, model, secondTerminal }) => {
        model.script(say('Answered by the second model.'), say('Answered by the first model.'));
        await product.switchModelForSession(SECOND);
        await product.send('Who answers here?');
        await product.waitIdle();
        const terminal = await secondTerminal();
        await terminal.send('Who answers in another terminal?');
        await terminal.waitIdle();
        await terminal.expectReply('Answered by the first model.');
        await terminal.exit();
        expect(model.requests('main').map((request) => request.view.model)).toEqual(['testkit-second-model', DEFAULT_MODEL.modelName]);
      },
    },
  },
  negative: {
    'fails for a model the configuration does not have': {
      run: async ({ product, model }) => {
        await expect(product.switchModelForSession(SECOND)).rejects.toThrow('offers only');
        model.script(say('Still the only model.'));
        await product.send('Which model answers?');
        await product.waitIdle();
        await product.expectReply('Still the only model.');
        expect(model.requests('main')[0]?.view.model).toBe(DEFAULT_MODEL.modelName);
      },
    },
  },
});

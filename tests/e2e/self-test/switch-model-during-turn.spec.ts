import { held, say } from '@moonshot-ai/testkit/model';

import { expect, selfTest, type ScenarioModels } from '../support/scenario';

const SECOND = 'Second Model';
const TWO_MODELS = { config: ({ other }: ScenarioModels) => ({ models: { second: { ...other, displayName: SECOND } } }) };

selfTest('switchModelDuringTurn', {
  positive: {
    'switches while the reply is still being written, so the next request goes to the other model': {
      ...TWO_MODELS,
      run: async ({ product, model, models }) => {
        model.script(held('first', say(['Answered by ', 'the first model.']), 1), say('Answered by the second model.'));
        await product.send('Who answers first?');
        await model.hold('first').reached();
        await product.switchModelDuringTurn(SECOND);
        expect(model.requests('main').map((request) => request.state)).toEqual(['held']);
        await expect(product.switchModel(models.main.model)).rejects.toThrow('needs an idle product');
        model.hold('first').release();
        await product.waitIdle();
        await product.expectReply('Answered by the first model.');
        await product.send('Who answers now?');
        await product.waitIdle();
        await product.expectReply('Answered by the second model.');
        expect(model.requests('main').map((request) => request.view.model)).toEqual([models.main.model, models.other.model]);
      },
    },
    'switches back to the first model in the same turn': {
      ...TWO_MODELS,
      run: async ({ product, model, models }) => {
        model.script(held('first', say(['Answered by ', 'the first model.']), 1), say('Answered by the first model again.'));
        await product.send('Who answers first?');
        await model.hold('first').reached();
        await product.switchModelDuringTurn(SECOND);
        await product.switchModelDuringTurn(models.main.model);
        model.hold('first').release();
        await product.waitIdle();
        await product.send('Who answers now?');
        await product.waitIdle();
        await product.expectReply('Answered by the first model again.');
        expect(model.requests('main').map((request) => request.view.model)).toEqual([models.main.model, models.main.model]);
      },
    },
  },
  negative: {
    'fails for the model the session already uses and for one the configuration does not have, and the reply goes on': {
      ...TWO_MODELS,
      run: async ({ product, model, models }) => {
        model.script(held('first', say(['Still ', 'the first model.']), 1));
        await product.send('Which model answers?');
        await model.hold('first').reached();
        await expect(product.switchModelDuringTurn(models.main.model)).rejects.toThrow('already the model');
        await expect(product.switchModelDuringTurn('Third Model')).rejects.toThrow('offers only');
        model.hold('first').release();
        await product.waitIdle();
        await product.expectReply('Still the first model.');
        expect(model.requests('main').map((request) => [request.view.model, request.state])).toEqual([[models.main.model, 'finished']]);
      },
    },
    'fails when no turn is running': {
      ...TWO_MODELS,
      run: async ({ product, model, models }) => {
        await expect(product.switchModelDuringTurn(SECOND)).rejects.toThrow('needs a running turn');
        model.script(say('Still the first model.'));
        await product.send('Which model answers?');
        await product.waitIdle();
        await product.expectReply('Still the first model.');
        expect(model.requests('main')[0]?.view.model).toBe(models.main.model);
      },
    },
  },
});

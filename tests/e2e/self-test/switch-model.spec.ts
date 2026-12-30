import { held, say } from '@moonshot-ai/testkit/model';

import { ACCOUNT_FLASH, ACCOUNT_PRO, expect, selfTest, selfTestCase, type ScenarioModels } from '../support/scenario';

const SECOND = 'Second Model';
const TWO_MODELS = { config: ({ other }: ScenarioModels) => ({ models: { second: { ...other, displayName: SECOND } } }) };
const ACCOUNT = { kimiAccount: 'only', accountModels: [ACCOUNT_FLASH, ACCOUNT_PRO], except: { acp: 'An editor sets the model of a session itself, and kimi acp has no request that asks the user about it.' } } as const;
const WARNING = 'Switching to a K3.1 series model in this session may affect output quality.';

selfTest('switchModel', {
  positive: {
    'answers the question the product asks first: keeps the model on cancel, then compacts and switches': selfTestCase(ACCOUNT, async ({ product, model }) => {
      model.script(say('Answered by Flash.'), say('Still Flash.'), say('Answered by Pro.'));
      model.lane('compaction').script(say('The user asks who answers.'));
      await product.signIn();
      await product.send('Who answers first?');
      await product.waitIdle();
      await product.switchModel(ACCOUNT_PRO.display_name, { asks: { says: WARNING, choose: 'cancel' } });
      await product.send('Who answers after the cancel?');
      await product.waitIdle();
      await product.expectReply('Still Flash.');
      await product.switchModel(ACCOUNT_PRO.display_name, { asks: { says: WARNING, choose: 'compact' } });
      await product.send('Who answers now?');
      await product.waitIdle();
      await product.expectReply('Answered by Pro.');
      expect(model.requests('main').map((request) => request.view.model)).toEqual([ACCOUNT_FLASH.id, ACCOUNT_FLASH.id, ACCOUNT_PRO.id]);
      expect(model.requests('compaction')).toHaveLength(1);
    }),
    'switches to another model in the middle of a session, so the next request goes to it': {
      ...TWO_MODELS,
      run: async ({ product, model, models }) => {
        model.script(say('Answered by the first model.'), say('Answered by the second model.'));
        await product.send('Who answers first?');
        await product.waitIdle();
        await product.switchModel(SECOND);
        await product.send('Who answers now?');
        await product.waitIdle();
        await product.expectReply('Answered by the second model.');
        expect(model.requests('main').map((request) => request.view.model)).toEqual([models.main.model, models.other.model]);
      },
    },
    'switches back to the first model': {
      ...TWO_MODELS,
      run: async ({ product, model, models }) => {
        model.script(say('Answered by the first model.'), say('Answered by the first model again.'));
        await product.send('Who answers first?');
        await product.waitIdle();
        await product.switchModel(SECOND);
        await product.switchModel(models.main.model);
        await product.send('Who answers now?');
        await product.waitIdle();
        await product.expectReply('Answered by the first model again.');
        expect(model.requests('main').map((request) => request.view.model)).toEqual([models.main.model, models.main.model]);
      },
    },
    'switches back to the first model in an earlier session that the user left on the second one': {
      ...TWO_MODELS,
      run: async ({ product, model, models }) => {
        model.script(say('The first session answers.'), say('The second session answers.'), say('Back on the first model.'));
        await product.send('Start the first session.');
        await product.waitIdle();
        await product.switchModel(SECOND);
        await product.newSession();
        await product.send('Start the second session.');
        await product.waitIdle();
        await product.openSession('Start the first session.');
        await product.switchModel(models.main.model);
        await product.send('Which model answers in the first session now?');
        await product.waitIdle();
        await product.expectReply('Back on the first model.');
        expect(model.requests('main').at(-1)?.view.model).toBe(models.main.model);
      },
    },
    'switches to a model of another provider, so the next request goes there with that provider\'s key': {
      run: async ({ product, model, configure }) => {
        await configure((config) => ({
          ...config,
          providers: { ...config.providers, other: { type: 'kimi', baseUrl: model.baseUrl, apiKey: 'sk-other' } },
          models: { ...config.models, other: { provider: 'other', model: 'other-model', maxContextSize: 262_144, displayName: 'Other Model' } },
        }));
        await product.restart();
        model.script(say('Answered by the other provider.'));
        await product.switchModel('Other Model');
        await product.send('Who answers now?');
        await product.waitIdle();
        await product.expectReply('Answered by the other provider.');
        const [request] = model.requests('main');
        expect(request?.view.model).toBe('other-model');
        expect(request?.authorization).toMatch(/ sk-other$/);
      },
    },
  },
  negative: {
    'fails when the question does not say what the case expects, and cancels it': selfTestCase(ACCOUNT, async ({ product, model }) => {
      model.script(say('Answered by Flash.'));
      await product.signIn();
      await product.send('Who answers first?');
      await product.waitIdle();
      await product.expectReply('Answered by Flash.');
      await expect(product.switchModel(ACCOUNT_PRO.display_name, { asks: { says: 'costs twice as much', choose: 'continue' } })).rejects.toThrow('to say "costs twice as much"');
      expect(model.requests('main').map((request) => request.view.model)).toEqual([ACCOUNT_FLASH.id]);
    }),
    'fails when the session already uses that model': {
      ...TWO_MODELS,
      run: async ({ product, model, models }) => {
        await expect(product.switchModel(models.main.model)).rejects.toThrow('already the model');
        model.script(say('Still the first model.'));
        await product.send('Which model answers?');
        await product.waitIdle();
        await product.expectReply('Still the first model.');
        expect(model.requests('main')[0]?.view.model).toBe(models.main.model);
      },
    },
    'fails for a model the configuration does not have': {
      run: async ({ product, model, models }) => {
        await expect(product.switchModel(SECOND)).rejects.toThrow('offers only');
        model.script(say('Still the only model.'));
        await product.send('Which model answers?');
        await product.waitIdle();
        await product.expectReply('Still the only model.');
        expect(model.requests('main')[0]?.view.model).toBe(models.main.model);
      },
    },
    'fails while a turn is running': {
      ...TWO_MODELS,
      run: async ({ product, model, models }) => {
        model.script(held('busy', say('Finished on the first model.'), 1));
        await product.send('Take your time.');
        await model.hold('busy').reached();
        await expect(product.switchModel(SECOND)).rejects.toThrow('needs an idle product');
        model.hold('busy').release();
        await product.waitIdle();
        await product.expectReply('Finished on the first model.');
        expect(model.requests('main')[0]?.view.model).toBe(models.main.model);
      },
    },
  },
});

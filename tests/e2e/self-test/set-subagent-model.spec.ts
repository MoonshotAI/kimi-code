import { agent, held, say } from '@moonshot-ai/testkit/model';

import { expect, selfTest, type ScenarioModels } from '../support/scenario';

const HELPER = 'Helper Model';
const TWO_MODELS = { config: ({ other }: ScenarioModels) => ({ models: { helper: { ...other, displayName: HELPER } } }) };

selfTest('setSubagentModel', {
  positive: {
    'makes the next subagent run on the picked model while the main agent keeps its own': {
      ...TWO_MODELS,
      run: async ({ product, model, models }) => {
        model.script(agent({ prompt: 'Count the files.', description: 'count files' }), say('Counted.'));
        model.lane('subagent').script(say('42 files'));
        await product.setSubagentModel(HELPER);
        await product.send('Count the files with a subagent.');
        await product.waitIdle();
        await product.expectReply('Counted.');
        expect(model.requests('subagent').map((request) => request.view.model)).toEqual([models.other.model]);
        expect(model.requests('main').map((request) => request.view.model)).toEqual([models.main.model, models.main.model]);
      },
    },
  },
  negative: {
    'fails for a model the product does not offer, and leaves subagents on the main model': {
      ...TWO_MODELS,
      run: async ({ product, model, models }) => {
        await expect(product.setSubagentModel('Missing Model')).rejects.toThrow('offers only');
        model.script(agent({ prompt: 'Count the files.', description: 'count files' }), say('Counted.'));
        model.lane('subagent').script(say('42 files'));
        await product.send('Count the files with a subagent.');
        await product.waitIdle();
        await product.expectReply('Counted.');
        expect(model.requests('subagent').map((request) => request.view.model)).toEqual([models.main.model]);
      },
    },
    'fails for the model subagents already use': {
      ...TWO_MODELS,
      run: async ({ product, model }) => {
        await product.setSubagentModel(HELPER);
        await expect(product.setSubagentModel(HELPER)).rejects.toThrow('already the subagent model');
        model.script(say('Still here.'));
        await product.send('Are you still there?');
        await product.waitIdle();
        await product.expectReply('Still here.');
      },
    },
    'refuses to change the subagent model while a turn is still running': {
      ...TWO_MODELS,
      run: async ({ product, model }) => {
        model.script(held('reply', say('First answer.')));
        await product.send('Answer slowly.');
        await model.hold('reply').reached();
        await expect(product.setSubagentModel(HELPER)).rejects.toThrow('needs an idle product');
        model.hold('reply').release();
        await product.waitIdle();
        await product.expectReply('First answer.');
      },
    },
  },
});

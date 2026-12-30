import { agent, held, say } from '@moonshot-ai/testkit/model';

import { DEFAULT_MODEL, expect, selfTest } from '../support/scenario';

const HELPER = 'Helper Model';
const TWO_MODELS = { config: { models: { helper: { provider: 'testkit', model: 'testkit-helper', maxContextSize: 262_144, displayName: HELPER } } } };

selfTest('setSubagentModel', {
  positive: {
    'makes the next subagent run on the picked model while the main agent keeps its own': {
      ...TWO_MODELS,
      run: async ({ product, model }) => {
        model.script(agent({ prompt: 'Count the files.', description: 'count files' }), say('Counted.'));
        model.lane('subagent').script(say('42 files'));
        await product.setSubagentModel(HELPER);
        await product.send('Count the files with a subagent.');
        await product.waitIdle();
        await product.expectReply('Counted.');
        expect(model.requests('subagent').map((request) => request.view.model)).toEqual(['testkit-helper']);
        expect(model.requests('main').map((request) => request.view.model)).toEqual([DEFAULT_MODEL.modelName, DEFAULT_MODEL.modelName]);
      },
    },
  },
  negative: {
    'fails for a model the product does not offer, and leaves subagents on the main model': {
      ...TWO_MODELS,
      run: async ({ product, model }) => {
        await expect(product.setSubagentModel('Missing Model')).rejects.toThrow('offers only');
        model.script(agent({ prompt: 'Count the files.', description: 'count files' }), say('Counted.'));
        model.lane('subagent').script(say('42 files'));
        await product.send('Count the files with a subagent.');
        await product.waitIdle();
        await product.expectReply('Counted.');
        expect(model.requests('subagent').map((request) => request.view.model)).toEqual([DEFAULT_MODEL.modelName]);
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

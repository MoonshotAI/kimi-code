import { agent, held, say } from '@moonshot-ai/testkit/model';

import { expect, observedMismatch, selfTest } from '../support/scenario';

const HELPER = { prompt: 'Count the workspace files', description: 'Count files' };

selfTest('expectSubagents', {
  positive: {
    'finds a background agent while it runs and after it finished': {
      run: async ({ product, model }) => {
        model.script(agent({ ...HELPER, run_in_background: true }), say('Started the helper.'), say('The helper counted the files.'));
        model.scriptFor(HELPER.prompt, held('counting', say('Counted three files.')));
        await product.send('Count the files with a helper.');
        await product.expectReply('Started the helper.');
        await model.hold('counting').reached();
        await product.expectSubagents([{ description: HELPER.description, status: 'running' }]);
        model.hold('counting').release();
        await product.expectReply('The helper counted the files.');
        await product.expectSubagents([{ description: HELPER.description, status: 'done' }]);
      },
    },
  },
  negative: {
    'fails for a wrong state, a missing agent and an agent that is not there': {
      run: async ({ product, model }) => {
        model.script(agent({ ...HELPER, run_in_background: true }), say('Started the helper.'), say('The helper counted the files.'));
        model.scriptFor(HELPER.prompt, held('counting', say('Counted three files.')));
        await product.send('Count the files with a helper.');
        await product.expectReply('Started the helper.');
        await model.hold('counting').reached();
        await expect(product.expectSubagents([{ description: HELPER.description, status: 'done' }])).rejects.toThrow('Background Agent 1 running');
        await expect(product.expectSubagents([])).rejects.toThrow('wanted no Background Agent button');
        await expect(
          product.expectSubagents([{ description: 'Lint sources', status: 'running' }], { against: [{ description: HELPER.description, status: 'running' }] }),
        ).rejects.toMatchObject(observedMismatch('Lint sources'));
        model.hold('counting').release();
        await product.expectReply('The helper counted the files.');
      },
    },
  },
});

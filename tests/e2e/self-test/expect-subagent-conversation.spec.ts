import { agent, held, say } from '@moonshot-ai/testkit/model';

import { expect, observedMismatch, selfTest } from '../support/scenario';

const HELPER = { prompt: 'Count the workspace files', description: 'Count files' };

selfTest('expectSubagentConversation', {
  positive: {
    'opens the conversation of a finished background agent from the agent list and from its card': {
      run: async ({ product, model }) => {
        model.script(agent({ ...HELPER, run_in_background: true }), say('Started the helper.'), say('The helper counted the files.'));
        model.scriptFor(HELPER.prompt, say('Counted three files.'));
        await product.send('Count the files with a helper.');
        await product.expectReply('The helper counted the files.');
        await product.expectSubagentConversation(HELPER.description, { from: 'dock', replies: ['Counted three files.'] });
        await product.expectSubagentConversation(HELPER.description, { from: 'history', replies: ['Counted three files.'] });
      },
    },
  },
  negative: {
    'fails for other replies and for an agent the list or the conversation does not have, even when its name starts another agent': {
      run: async ({ product, model }) => {
        model.script(agent({ ...HELPER, run_in_background: true }), say('Started the helper.'), say('The helper counted the files.'));
        model.scriptFor(HELPER.prompt, held('counting', say('Counted three files.')));
        await product.send('Count the files with a helper.');
        await product.expectReply('Started the helper.');
        await model.hold('counting').reached();
        model.hold('counting').release();
        await product.expectReply('The helper counted the files.');
        await expect(
          product.expectSubagentConversation(HELPER.description, { from: 'dock', replies: ['Counted four files.'] }, { against: ['Counted three files.'] }),
        ).rejects.toMatchObject(observedMismatch('its replies are ["Counted three files."]'));
        await expect(
          product.expectSubagentConversation(HELPER.description, { from: 'history', replies: ['Counted three files.', 'Counted four files.'] }, { against: ['Counted three files.'] }),
        ).rejects.toMatchObject(observedMismatch('its replies are ["Counted three files."]'));
        await expect(product.expectSubagentConversation('Lint sources', { from: 'dock', replies: ['No findings.'] })).rejects.toThrow('found 0 background agents');
        await expect(product.expectSubagentConversation('Lint sources', { from: 'history', replies: ['No findings.'] })).rejects.toThrow('found 0 sub agent cards');
        await expect(product.expectSubagentConversation('Count', { from: 'dock', replies: ['Counted three files.'] })).rejects.toThrow('found 0 background agents');
        await expect(product.expectSubagentConversation('Count', { from: 'history', replies: ['Counted three files.'] })).rejects.toThrow('found 0 sub agent cards');
        await product.expectReply('The helper counted the files.');
      },
    },
  },
});

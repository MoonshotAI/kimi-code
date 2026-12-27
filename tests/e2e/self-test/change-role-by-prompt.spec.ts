import { call, say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('changeRoleByPrompt', {
  positive: {
    'starts the message in the project chat and sends it with the rest': {
      run: async ({ product, model }) => {
        await product.startProject('Atlas Reader');
        model.script(call('RoleWrite', { role: 'Writing', when_to_use: 'For every text.' }), say('It is for every text now.'));
        await product.changeRoleByPrompt('Writing', 'use it for every text.');
        await product.expectReply('It is for every text now.');
        expect(model.requests('main')[0]?.texts('user').join('\n')).toContain('Change the sub-session template Writing: use it for every text.');
      },
    },
  },
  negative: {
    'fails for a role the project does not have': {
      run: async ({ product }) => {
        await product.startProject('Atlas Reader');
        await expect(product.changeRoleByPrompt('Scribe', 'shorter.')).rejects.toThrow('found no role "Scribe"');
        await product.expectProjects(['Atlas Reader']);
      },
    },
  },
});

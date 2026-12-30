import { call, say } from '@moonshot-ai/testkit/model';

import { expect, observedMismatch, selfTest } from '../support/scenario';

const CHANGE = { field: 'When to use it', before: 'For docs, release notes and text in the app.', after: 'For every text.' } as const;

selfTest('expectRoleChange', {
  positive: {
    'unfolds the line and reads what was there before and after': {
      run: async ({ product, model }) => {
        await product.startProject('Atlas Reader');
        model.script(call('RoleWrite', { role: 'Writing', when_to_use: 'For every text.' }), say('It is for every text now.'));
        await product.changeRoleByPrompt('Writing', 'use it for every text.');
        await product.expectReply('It is for every text now.');
        await product.expectRoleChange('Writing', CHANGE);
      },
    },
  },
  negative: {
    'fails for another text and another field': {
      run: async ({ product, model }) => {
        await product.startProject('Atlas Reader');
        model.script(call('RoleWrite', { role: 'Writing', when_to_use: 'For every text.' }), say('It is for every text now.'));
        await product.changeRoleByPrompt('Writing', 'use it for every text.');
        await product.expectReply('It is for every text now.');
        await expect(product.expectRoleChange('Writing', { ...CHANGE, after: 'For no text.' }, { against: CHANGE })).rejects.toMatchObject(observedMismatch('For every text.'));
        await expect(product.expectRoleChange('Writing', { ...CHANGE, before: '' }, { against: CHANGE })).rejects.toMatchObject(observedMismatch('For every text.'));
      },
    },
  },
});

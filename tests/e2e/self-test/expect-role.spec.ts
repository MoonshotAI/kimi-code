import { expect, observedMismatch, selfTest } from '../support/scenario';

const ROLE = { name: 'Scribe', whenToUse: 'For release notes.', instructions: 'Write for users.', icon: 'Flask', colour: 'Teal' } as const;

selfTest('expectRole', {
  positive: {
    'reads the texts, the icon and the colour from the dialog': {
      run: async ({ product }) => {
        await product.startProject('Atlas Reader');
        await product.createRole(ROLE);
        await product.expectRole(ROLE);
      },
    },
  },
  negative: {
    'fails for another colour and another text': {
      run: async ({ product }) => {
        await product.startProject('Atlas Reader');
        await product.createRole(ROLE);
        await expect(product.expectRole({ ...ROLE, colour: 'Pink' }, { against: ROLE })).rejects.toMatchObject(observedMismatch('"colour":"Teal"'));
        await expect(product.expectRole({ ...ROLE, instructions: 'Write.' }, { against: ROLE })).rejects.toMatchObject(observedMismatch('"instructions":"Write for users."'));
        await product.expectRole(ROLE);
      },
    },
  },
});

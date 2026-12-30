import { expect, selfTest } from '../support/scenario';

const ROLE = { name: 'Scribe', whenToUse: 'For release notes.', instructions: 'Write for users.', icon: 'Flask', colour: 'Teal' } as const;

selfTest('createRole', {
  positive: {
    'fills in the form and sees the role in the list': {
      run: async ({ product }) => {
        await product.startProject('Atlas Reader');
        await product.createRole(ROLE);
        await product.expectRole(ROLE);
      },
    },
  },
  negative: {
    'refuses a name the list already has': {
      run: async ({ product }) => {
        await product.startProject('Atlas Reader');
        await expect(product.createRole({ ...ROLE, name: 'Writing' })).rejects.toThrow('already in the list');
        await product.expectProjects(['Atlas Reader']);
      },
    },
  },
});

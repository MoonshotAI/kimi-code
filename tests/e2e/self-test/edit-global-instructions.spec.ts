import { expect, selfTest } from '../support/scenario';

const original = 'Write dates in long form.\n';
const replacement = 'Write dates in ISO format.\n';

selfTest('editGlobalInstructions', {
  positive: {
    'saves a replacement only after opening the current instructions': {
      run: async ({ product, expectGlobalInstructions }) => {
        await product.editGlobalInstructions('', original, 'save');
        await product.editGlobalInstructions(original, replacement, 'save');
        await expectGlobalInstructions(replacement);
      },
    },
  },
  negative: {
    'refuses to replace instructions when only the project file contains the expected text': {
      workspace: { 'AGENTS.md': original },
      run: async ({ product, workspace, expectGlobalInstructions }) => {
        await product.editGlobalInstructions('', replacement, 'save');
        await expect(product.editGlobalInstructions(original, 'Use month names.', 'save')).rejects.toThrow('found different saved instructions');
        await expectGlobalInstructions(replacement);
        await workspace.expectFile('AGENTS.md', original);
      },
    },
  },
});

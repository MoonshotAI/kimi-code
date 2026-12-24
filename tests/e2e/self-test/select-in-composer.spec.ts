import { expect, selfTest } from '../support/scenario';

selfTest('selectInComposer', {
  positive: {
    'highlights just the words the mouse was dragged over': {
      copyOnSelect: false,
      run: async ({ product }) => {
        await product.typeInComposer('Pack the lamp.\nPack the chair.');
        await product.selectInComposer('chair');
        await product.selectInComposer('the lamp.');
        await product.expectComposer('Pack the lamp.\nPack the chair.');
      },
    },
  },
  negative: {
    'refuses text the input does not show exactly once': {
      copyOnSelect: false,
      run: async ({ product }) => {
        await product.typeInComposer('Pack the lamp.\nPack the chair.');
        await expect(product.selectInComposer('table')).rejects.toThrow('exactly once');
        await expect(product.selectInComposer('Pack')).rejects.toThrow('exactly once');
        await product.expectComposer('Pack the lamp.\nPack the chair.');
      },
    },
    'refuses to drag when that would overwrite the system clipboard': {
      run: async ({ product }) => {
        await product.typeInComposer('Pack the lamp.');
        await expect(product.selectInComposer('lamp')).rejects.toThrow('Give the scenario copyOnSelect: false');
        await product.expectComposer('Pack the lamp.');
      },
    },
  },
});

import { expect, selfTest } from '../support/scenario';

selfTest('switchLanguage', {
  positive: {
    'changes the interface to Chinese and back to English': {
      run: async ({ product }) => {
        await product.switchLanguage('简体中文');
        await product.startChineseProject('星图阅读器');
        await product.switchLanguage('English');
        await product.expectProjects(['星图阅读器']);
      },
    },
  },
  negative: {
    'fails when the interface already has the language': {
      run: async ({ product }) => {
        await expect(product.switchLanguage('English')).rejects.toThrow('already in English');
        await product.expectProjects([]);
      },
    },
  },
});

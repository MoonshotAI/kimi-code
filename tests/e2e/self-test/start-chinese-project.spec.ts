import { expect, selfTest } from '../support/scenario';

selfTest('startChineseProject', {
  positive: {
    'sees the Chinese welcome message and panel labels': {
      run: async ({ product }) => {
        await product.switchLanguage('简体中文');
        await product.startChineseProject('星图阅读器');
        await product.switchLanguage('English');
        await product.expectProjects(['星图阅读器']);
      },
    },
  },
  negative: {
    'fails while the interface is in English': {
      run: async ({ product }) => {
        await expect(product.startChineseProject('星图阅读器')).rejects.toThrow('needs the interface in Chinese');
        await product.expectProjects([]);
      },
    },
  },
});

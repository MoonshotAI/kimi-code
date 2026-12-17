import { expect, selfTest } from '../support/scenario';

selfTest('expectWindowsConsoleRestored', {
  positive: {
    'observes the original mode after the terminal UI closes': {
      windowsConsole: true,
      run: async ({ product }) => {
        await product.exit();
        await product.expectWindowsConsoleRestored();
      },
    },
  },
  negative: {
    'cannot infer restoration while the terminal UI still owns the console': {
      windowsConsole: true,
      run: async ({ product }) => {
        await expect(product.expectWindowsConsoleRestored()).rejects.toThrow('needs exit() first');
        await product.exit();
        await product.expectWindowsConsoleRestored();
      },
    },
  },
});

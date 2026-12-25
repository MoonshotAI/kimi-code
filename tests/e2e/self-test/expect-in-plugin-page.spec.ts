import { expect, publishPlugin, RELEASE_BOARD, RELEASE_BOARD_GRANTS, selfTest } from '../support/scenario';

const IN_THE_APP = { onlyOn: ['desktop', 'web'], reason: 'Only the app has a place for plugin pages.', releaseChannel: 'canary', kimiAccount: true } as const;

selfTest('expectInPluginPage', {
  positive: {
    'finds the text the plugin shows': {
      ...IN_THE_APP,
      run: async ({ product, kimi }) => {
        kimi.pluginMarketplace({ plugins: [publishPlugin(kimi, RELEASE_BOARD)] });
        await product.signIn();
        await product.installPlugin(RELEASE_BOARD.displayName, { grants: RELEASE_BOARD_GRANTS });
        await product.openPluginPage('Release Board');
        await product.expectInPluginPage('Releases planned: 0');
        await product.setPluginEnabled(RELEASE_BOARD.displayName, false);
      },
    },
  },
  negative: {
    'fails for text the plugin does not show': {
      ...IN_THE_APP,
      run: async ({ product, kimi }) => {
        kimi.pluginMarketplace({ plugins: [publishPlugin(kimi, RELEASE_BOARD)] });
        await product.signIn();
        await product.installPlugin(RELEASE_BOARD.displayName, { grants: RELEASE_BOARD_GRANTS });
        await product.openPluginPage('Release Board');
        await expect(product.expectInPluginPage('Releases planned: 7')).rejects.toThrow('but it reads "Releases planned: 0');
        await product.expectInPluginPage('Releases planned: 0');
        await product.setPluginEnabled(RELEASE_BOARD.displayName, false);
      },
    },
  },
});

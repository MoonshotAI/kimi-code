import { expect, publishPlugin, RELEASE_BOARD, RELEASE_BOARD_GRANTS, selfTest } from '../support/scenario';

const IN_THE_APP = { onlyOn: ['desktop', 'web'], reason: 'Only the app has a place for plugin pages.', releaseChannel: 'canary', kimiAccount: true } as const;

selfTest('openPluginPage', {
  positive: {
    'opens the page and waits until the plugin has drawn it': {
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
    'fails for a page the sidebar does not offer': {
      ...IN_THE_APP,
      run: async ({ product }) => {
        await expect(product.openPluginPage('Ghost Board')).rejects.toThrow('found no plugin page "Ghost Board" in the sidebar; it lists []');
        await product.expectComposer('');
      },
    },
  },
});

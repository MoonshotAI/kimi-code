import { expect, publishPlugin, RELEASE_BOARD, RELEASE_BOARD_GRANTS, selfTest } from '../support/scenario';

const IN_THE_APP = { onlyOn: ['desktop', 'web'], reason: 'Only the app has a place for plugin pages.', releaseChannel: 'canary', kimiAccount: true } as const;

selfTest('pressInPluginPage', {
  positive: {
    'presses a button the plugin drew': {
      ...IN_THE_APP,
      run: async ({ product, kimi }) => {
        kimi.pluginMarketplace({ plugins: [publishPlugin(kimi, RELEASE_BOARD)] });
        await product.signIn();
        await product.installPlugin(RELEASE_BOARD.displayName, { grants: RELEASE_BOARD_GRANTS });
        await product.openPluginPage('Release Board');
        await product.pressInPluginPage('Plan a release');
        await product.expectInPluginPage('Releases planned: 1');
        await product.setPluginEnabled(RELEASE_BOARD.displayName, false);
      },
    },
  },
  negative: {
    'fails for a button the page does not have, and while no plugin page is open': {
      ...IN_THE_APP,
      run: async ({ product, kimi }) => {
        kimi.pluginMarketplace({ plugins: [publishPlugin(kimi, RELEASE_BOARD)] });
        await product.signIn();
        await expect(product.pressInPluginPage('Plan a release')).rejects.toThrow('found no open plugin page');
        await product.installPlugin(RELEASE_BOARD.displayName, { grants: RELEASE_BOARD_GRANTS });
        await product.openPluginPage('Release Board');
        await expect(product.pressInPluginPage('Cancel a release')).rejects.toThrow('could not press "Cancel a release" in the plugin page, which reads "Releases planned: 0');
        await product.expectInPluginPage('Releases planned: 0');
        await product.setPluginEnabled(RELEASE_BOARD.displayName, false);
      },
    },
  },
});

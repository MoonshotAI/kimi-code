import { expect, publishPlugin, RELEASE_BOARD, RELEASE_BOARD_GRANTS, selfTest } from '../support/scenario';

const IN_THE_APP = { onlyOn: ['desktop', 'web'], reason: 'Only the app has a place for plugin pages.', releaseChannel: 'canary', kimiAccount: true } as const;

selfTest('expectPluginPages', {
  positive: {
    'finds the page of an installed plugin and none before the install': {
      ...IN_THE_APP,
      run: async ({ product, kimi }) => {
        kimi.pluginMarketplace({ plugins: [publishPlugin(kimi, RELEASE_BOARD)] });
        await product.signIn();
        await product.expectPluginPages([]);
        await product.installPlugin(RELEASE_BOARD.displayName, { grants: RELEASE_BOARD_GRANTS });
        await product.expectPluginPages(['Release Board']);
      },
    },
    'finds none after installs that stopped at permissions the scenario did not name': {
      ...IN_THE_APP,
      run: async ({ product, kimi }) => {
        kimi.pluginMarketplace({ plugins: [publishPlugin(kimi, RELEASE_BOARD)] });
        await product.signIn();
        await expect(product.installPlugin(RELEASE_BOARD.displayName, { grants: RELEASE_BOARD_GRANTS.slice(0, 1) })).rejects.toThrow('but it asks for ["Add \\"Release Board\\" page to the left navigation rail","Fill drafts');
        await expect(product.installPlugin(RELEASE_BOARD.displayName)).rejects.toThrow('asks for permissions the scenario did not grant');
        await product.expectPluginPages([]);
      },
    },
  },
  negative: {
    'fails for a page no plugin brought, and for none while one is listed': {
      ...IN_THE_APP,
      run: async ({ product, kimi }) => {
        kimi.pluginMarketplace({ plugins: [publishPlugin(kimi, RELEASE_BOARD)] });
        await product.signIn();
        await expect(product.expectPluginPages(['Release Board'])).rejects.toThrow('but it lists []');
        await product.installPlugin(RELEASE_BOARD.displayName, { grants: RELEASE_BOARD_GRANTS });
        await expect(product.expectPluginPages([])).rejects.toThrow('but it lists ["Release Board"]');
        await product.expectPluginPages(['Release Board']);
      },
    },
  },
});

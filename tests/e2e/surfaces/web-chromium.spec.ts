import { chromium, expect, test } from '@playwright/test';

import { OFFLINE_NAMES } from './page-driver';

const DISABLE_FEATURES = '--disable-features=';

test('the Web surface Chromium keeps Windows random local ports off without losing the Playwright defaults', async () => {
  const server = await chromium.launchServer({ args: [OFFLINE_NAMES] });
  try {
    const lists = server
      .process()
      .spawnargs.filter((arg) => arg.startsWith(DISABLE_FEATURES))
      .map((arg) => arg.slice(DISABLE_FEATURES.length).split(','));
    const effective = lists.at(-1) ?? [];
    expect(effective).toContain('TcpPortRandomizationWin');
    expect(effective).toContain('HttpsUpgrades');
  } finally {
    await server.close();
  }
});

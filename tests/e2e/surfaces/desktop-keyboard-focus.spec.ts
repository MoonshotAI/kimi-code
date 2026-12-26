import { createTestHome, TIMEOUTS, writeKimiConfig } from '@moonshot-ai/testkit/fixtures';
import { fakeModelConfig, startFakeModel } from '@moonshot-ai/testkit/model';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';

import { startDesktop } from './desktop';

const HIDDEN_PAGES = ['app://renderer/browser-overlay.html', 'app://renderer/browser-overlay.html?surface=toast'];
const TYPED = 'typed while hidden pages load';

function focusedUrl(app: ElectronApplication): Promise<string | undefined> {
  return app.evaluate(({ webContents }) => webContents.getFocusedWebContents()?.getURL());
}

test('the pages Desktop loads in the background leave the keyboard with the message input', async () => {
  test.skip(process.platform === 'darwin' && process.env['E2E_HEADED'] !== '1', 'quiet macOS windows never become active, so no page holds the keyboard');
  const home = await createTestHome('desktop-focus');
  const model = await startFakeModel();
  await writeKimiConfig(home.dataDir, fakeModelConfig(model));
  const driver = await startDesktop({ home, model });
  try {
    const { app, page } = driver as unknown as { app: ElectronApplication; page: Page };
    const input = page.getByRole('combobox', { name: 'Message input' });
    await input.click();
    await app.evaluate(({ BaseWindow, webContents }, url) => {
      const main = webContents.getAllWebContents().find((contents) => contents.getURL() === url)!;
      BaseWindow.getAllWindows().find((window) => window.isVisible())!.focus();
      main.focus();
    }, page.url());
    await expect.poll(() => focusedUrl(app), { message: 'the main page has the keyboard first' }).toBe(page.url());
    await expect.poll(() => app.windows().map((window) => window.url()), { message: 'both hidden pages have loaded', timeout: TIMEOUTS.server }).toEqual(expect.arrayContaining(HIDDEN_PAGES));
    for (const hidden of app.windows().filter((window) => HIDDEN_PAGES.includes(window.url()))) await hidden.waitForLoadState('load');

    await app.evaluate(({ webContents }, text) => {
      for (const keyCode of text) webContents.getFocusedWebContents()?.sendInputEvent({ type: 'char', keyCode });
    }, TYPED);

    await expect(input, 'the keys reach the message input').toHaveText(TYPED, { timeout: TIMEOUTS.wait });
  } finally {
    await driver.kill();
    await model.close();
    await home.remove();
  }
});

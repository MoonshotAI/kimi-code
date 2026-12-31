import { createTestHome, mergeKimiConfig, startBrowserSite, TIMEOUTS, writeKimiConfig, type KimiConfig } from '@moonshot-ai/testkit/fixtures';
import { fakeModelConfig, held, say, startFakeModel, type FakeModel } from '@moonshot-ai/testkit/model';
import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test';

import { BROWSER_PERMISSION, browse, openBrowserPage } from '../support/browser';
import { startDesktop } from './desktop';
import { EXCLUSIONS } from '../support/record-data';
import type { SurfaceDriver } from '../support/verbs';

const MENU_PAGE = 'app://renderer/browser-overlay.html';
const NOTICE_PAGE = 'app://renderer/browser-overlay.html?surface=toast';
const CONTROL_PAGE = 'app://renderer/browser-control.html';
const TYPED = 'typed while a hidden page loads';
const QUIET_MACOS = 'quiet macOS windows never become active, so no page holds the keyboard';
const EXCEPT_QUIET_MACOS = { annotation: { type: EXCLUSIONS.platform, description: `darwin: ${QUIET_MACOS}` } };
const RENAMED_SETTING: KimiConfig = { extra: { loop_control: { max_retries_per_step: 3 } } };

interface Desktop {
  readonly app: ElectronApplication;
  readonly page: Page;
  readonly input: Locator;
  readonly model: FakeModel;
  readonly driver: SurfaceDriver<'desktop'>;
}

test.beforeEach(() => {
  test.skip(process.platform === 'darwin' && process.env['E2E_HEADED'] !== '1', QUIET_MACOS);
});

async function withDesktop(extra: KimiConfig, run: (desktop: Desktop) => Promise<void>): Promise<void> {
  const home = await createTestHome('desktop-focus');
  const model = await startFakeModel();
  await writeKimiConfig(home.dataDir, mergeKimiConfig(fakeModelConfig(model), { promptPrediction: { enabled: false }, ...extra }));
  const driver = await startDesktop({ home });
  try {
    const { app, page } = driver as unknown as { app: ElectronApplication; page: Page };
    await run({ app, page, model, driver, input: page.getByRole('combobox', { name: 'Message input' }) });
    model.verify();
  } finally {
    await driver.kill();
    await model.close();
    await home.remove();
  }
}

async function giveKeyboardToInput({ app, page, input }: Desktop): Promise<void> {
  await input.click();
  await app.evaluate(({ BaseWindow, webContents }, url) => {
    const main = webContents.getAllWebContents().find((contents) => contents.getURL() === url)!;
    BaseWindow.getAllWindows().find((window) => window.isVisible())!.focus();
    main.focus();
  }, page.url());
  await expect.poll(() => app.evaluate(({ webContents }) => webContents.getFocusedWebContents()?.getURL()), { message: 'the main page has the keyboard first' }).toBe(page.url());
}

async function hiddenPagesLoaded({ app }: Desktop, ...urls: readonly string[]): Promise<void> {
  const loaded = () => app.windows().filter((window) => urls.includes(window.url()));
  await expect.poll(() => loaded().map((window) => window.url()).toSorted(), { message: 'the hidden pages have loaded', timeout: TIMEOUTS.server }).toEqual(urls.toSorted());
  for (const hidden of loaded()) await hidden.waitForLoadState('load');
}

async function expectKeysReachInput({ app, input }: Desktop): Promise<void> {
  await app.evaluate(({ webContents }, text) => {
    for (const keyCode of text) webContents.getFocusedWebContents()?.sendInputEvent({ type: 'char', keyCode });
  }, TYPED);
  await expect(input, 'the keys reach the message input').toHaveText(TYPED, { timeout: TIMEOUTS.wait });
}

test('the pages Desktop loads in the background leave the keyboard with the message input', EXCEPT_QUIET_MACOS, async () => {
  await withDesktop({}, async (desktop) => {
    await hiddenPagesLoaded(desktop, MENU_PAGE, NOTICE_PAGE);
    await giveKeyboardToInput(desktop);
    await desktop.app.evaluate(async ({ webContents }, urls) => {
      for (const contents of webContents.getAllWebContents()) {
        if (urls.includes(contents.getURL())) await contents.loadURL(contents.getURL());
      }
    }, [MENU_PAGE, NOTICE_PAGE]);
    await expectKeysReachInput(desktop);
  });
});

test('a notice that opens in a second corner leaves the keyboard with the message input', EXCEPT_QUIET_MACOS, async () => {
  await withDesktop(RENAMED_SETTING, async (desktop) => {
    await hiddenPagesLoaded(desktop, MENU_PAGE, NOTICE_PAGE);
    await desktop.driver.expectNotice('Configuration warning (loopControl)');
    await giveKeyboardToInput(desktop);
    await desktop.page.keyboard.type('/swarm on');
    await desktop.page.keyboard.press('Enter');
    await desktop.driver.expectNotice('Swarm mode is on');
    await hiddenPagesLoaded(desktop, MENU_PAGE, NOTICE_PAGE, NOTICE_PAGE);
    await expectKeysReachInput(desktop);
  });
});

test('closing a notice with the mouse gives the keyboard back to the message input', EXCEPT_QUIET_MACOS, async () => {
  await withDesktop(RENAMED_SETTING, async (desktop) => {
    const { app, page, driver } = desktop;
    await hiddenPagesLoaded(desktop, MENU_PAGE, NOTICE_PAGE);
    await driver.expectNotice('Configuration warning (loopControl)');
    await giveKeyboardToInput(desktop);
    const focused = () => app.evaluate(({ webContents }) => webContents.getFocusedWebContents()?.getURL());
    await app.evaluate(({ webContents }, url) => webContents.getAllWebContents().find((contents) => contents.getURL() === url)!.focus(), NOTICE_PAGE);
    await expect.poll(focused, { message: 'a mouse press on the notice gives it the keyboard' }).toBe(NOTICE_PAGE);
    await app.windows().find((window) => window.url() === NOTICE_PAGE)!.getByRole('button', { name: 'Close', exact: true }).click();
    await expect.poll(focused, { message: 'the keyboard goes back to the main page', timeout: TIMEOUTS.wait }).toBe(page.url());
    await expectKeysReachInput(desktop);
  });
});

test('the agent opening the built-in browser leaves the keyboard with the message input', EXCEPT_QUIET_MACOS, async () => {
  const site = await startBrowserSite();
  try {
    await withDesktop(BROWSER_PERMISSION, async (desktop) => {
      const { app, driver, model } = desktop;
      const url = `${site.origin}/form`;
      const [load, , ...rest] = openBrowserPage(url);
      model.script(load!, held('open', browse('browser.create_tab', { url })), ...rest, say('Opened.'));
      await driver.send('Open the form.');
      await model.hold('open').reached();
      await giveKeyboardToInput(desktop);
      await app.evaluate(({ app: electron }) => {
        const taken: Electron.WebContents[] = [];
        electron.on('web-contents-created', (_event, contents) => contents.on('focus', () => taken.push(contents)));
        Object.assign(globalThis, { keyboardTakenBy: taken });
      });
      model.hold('open').release();
      await driver.waitIdle();
      await hiddenPagesLoaded(desktop, CONTROL_PAGE);
      expect(await app.evaluate(() => (globalThis as unknown as { keyboardTakenBy: Electron.WebContents[] }).keyboardTakenBy.map((contents) => contents.getURL())), 'no page that opened took the keyboard').toEqual([]);
      await expectKeysReachInput(desktop);
    });
  } finally {
    await site.close();
  }
});

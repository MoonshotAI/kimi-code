import { expect, test, type Page } from '@playwright/test';

import { MissingPlugin, readPlugins } from '../surfaces/plugin-list';
import { allRatingRowsVisible, RendererSurface, type RendererBrowser } from '../surfaces/renderer';
import { answeredMessage, screenOf } from '../surfaces/tui';

const installed = '<button role="tab" aria-selected="true">My plugins</button>';
const marketplace = '<button role="tab" aria-selected="true">Marketplace</button>';
const empty = '<div class="pp-view">No plugins installed</div>';
const listed = '<div class="pp-view"><article class="plugin-row"><span class="plugin-row__name">Release Kit</span></article></div>';

test('plugin absence needs the right loaded view and a readable list or explicit empty state', async ({ page }) => {
  const panel = page.locator('main');
  for (const html of [
    installed, installed + '<div class="pp-view">Loading</div>', installed + '<div class="pp-loading">Loading</div>' + empty,
    marketplace + empty, installed + '<div class="pp-view"><article class="plugin-row">Unknown</article></div>',
  ]) {
    await page.setContent(`<main>${html}</main>`);
    expect(await readPlugins(panel, 'installed')).toBeUndefined();
  }
  await page.setContent(`<main>${installed}${empty}</main>`);
  expect(await readPlugins(panel, 'installed')).toEqual({ names: [] });
  await page.setContent(`<main>${marketplace}${listed}</main>`);
  expect(await readPlugins(panel, 'marketplace')).toEqual({ names: ['Release Kit'] });
  for (const notice of ['pp-load-error', 'pp-notice']) {
    await page.setContent(`<main>${marketplace}<p class="${notice}">Unavailable</p>${listed}</main>`);
    expect(await readPlugins(panel, 'marketplace')).toEqual({ error: 'Unavailable' });
  }
});

test('a marketplace refresh may show an empty view before it publishes the fixture catalog', async ({ page }) => {
  const panel = page.locator('main');
  await page.setContent(`<main>${marketplace}<div class="pp-loading">Loading</div></main>`);
  expect(await readPlugins(panel, 'marketplace')).toBeUndefined();
  await page.setContent(`<main>${marketplace}<div class="pp-view">No plugins found</div></main>`);
  expect(await readPlugins(panel, 'marketplace')).toBeUndefined();
  await page.setContent(`<main>${marketplace}${listed}</main>`);
  expect(await readPlugins(panel, 'marketplace')).toEqual({ names: ['Release Kit'] });
});

test('plugin names in a diagnostic cannot stand in for a list the driver read', () => {
  const observed = { view: 'marketplace', plugin: 'Ghost Kit', offered: ['Release Kit'] };
  const timeout = new Error('Timed out waiting for the marketplace to list "Ghost Kit"\nPage: Release Kit');
  expect(timeout).not.toMatchObject(observed);
  expect(new MissingPlugin('installPlugin()', 'marketplace', 'Ghost Kit', [], 'Page: Release Kit')).not.toMatchObject(observed);
  expect(new MissingPlugin('installPlugin()', 'marketplace', 'Ghost Kit', ['Release Kit'], '')).toMatchObject(observed);
});

function renderer(page: Page, browser?: RendererBrowser): RendererSurface {
  return new RendererSurface(page, '/project', async () => page, undefined, browser);
}

test('the wrong authorization title cannot close a page, and a matching older tab still wins', async ({ page }) => {
  const closed: string[] = [];
  const tracker = 'https://example.test/tracker';
  const docs = 'https://example.test/docs';
  const pages = [tracker];
  const driver = renderer(page, {
    opened: () => pages,
    title: async url => url === tracker ? 'Authorize tracker' : 'Authorize docs',
    approve: async () => { throw new Error('unexpected approval'); },
    close: async url => { closed.push(url); },
  });
  await expect(driver.closeAuthorizationPage('docs')).rejects.toThrow(/^closeAuthorizationPage\(\) expected "Authorize docs", but the browser shows \["Authorize tracker"\]\./);
  expect(closed).toEqual([]);
  pages.push(docs);
  await driver.closeAuthorizationPage('tracker');
  expect(closed).toEqual([tracker]);
});

test('an unreadable authorization page must be retried, never treated as another app', async ({ page }) => {
  const closed: string[] = [];
  const docs = 'https://example.test/docs';
  const tracker = 'https://example.test/tracker';
  const pending = [undefined, '', 'Authorize docs'];
  const driver = renderer(page, {
    opened: () => [docs, tracker],
    title: async url => {
      if (url === tracker) return 'Authorize tracker';
      const title = pending.shift();
      if (title === undefined) throw new Error('navigation in progress');
      return title;
    },
    approve: async () => { throw new Error('unexpected approval'); },
    close: async url => { closed.push(url); },
  });
  await driver.closeAuthorizationPage('docs');
  expect(closed).toEqual([docs]);
});

test('the terminal needs an answer to the exact latest prompt, not a tool, input echo or older reply', () => {
  const prompt = 'Are you there?';
  const answered = (...lines: string[]) => answeredMessage(screenOf(lines, lines), prompt);
  expect(answered('', ' ❯ older', ' ● old answer', ' ❯ Are you there?')).toBe(false);
  expect(answered('', ' ❯ Are you there?', ' ● Used Read (a.txt)')).toBe(false);
  expect(answered('', ' ❯ Are you there? extra', ' ● Answered')).toBe(false);
  expect(answered('', ' ❯ Are you there?', ' ● Answered')).toBe(true);
});

test('a complete conversation with rating controls can disprove the requested reply', async ({ page }) => {
  await page.setContent(`<input role="combobox" aria-label="Message input">
    <div role="list">
      <div role="listitem" aria-posinset="1" aria-setsize="2">Question<button aria-label="Copy"></button></div>
      <div role="listitem" aria-posinset="2" aria-setsize="2">Actual reply<button aria-label="Good response"></button></div>
    </div>`);
  await expect(renderer(page).rateReply('Missing', 'up')).rejects.toThrow(/^rateReply\("Missing", "up"\) found no such reply/);
});

test('an incomplete conversation cannot rule out a reply in earlier history', () => {
  const first = { position: 1, size: 2, top: 0 };
  const last = { position: 2, size: 2, top: 20 };
  const complete = { count: 2, first, last, earlier: 'none' as const };
  expect(allRatingRowsVisible(complete)).toBe(true);
  expect(allRatingRowsVisible(undefined)).toBe(false);
  expect(allRatingRowsVisible({ count: 0, earlier: 'none' })).toBe(false);
  expect(allRatingRowsVisible({ ...complete, earlier: 'loading' })).toBe(false);
  expect(allRatingRowsVisible({ ...complete, earlier: 'button' })).toBe(false);
  expect(allRatingRowsVisible({ ...complete, first: { ...first, position: 2 } })).toBe(false);
  expect(allRatingRowsVisible({ ...complete, last: { ...last, size: 10 } })).toBe(false);
});

import { TIMEOUTS, WaitTimeoutError } from '@moonshot-ai/testkit/fixtures';
import { expect, test, type Page } from '@playwright/test';

import { readSidebar, RendererSurface } from '../surfaces/renderer';
import { waitForSessionTitles } from '../surfaces/session-list';

const session = (id: string, title: string, mark = '') =>
  `<div data-session-id="${id}"><span class="t">${title}</span>${mark}</div>`;
const unread = '<span data-testid="session-unread">Unread</span>';

async function render(page: Page, rows: string): Promise<void> {
  await page.setContent(`<aside><button>New Session</button>${rows}</aside><input role="combobox" aria-label="Message input">`);
}

async function sidebar(page: Page, rows: string): Promise<RendererSurface> {
  await page.goto('about:blank#/sessions/A');
  await render(page, rows);
  return new RendererSurface(page, '/project', async () => page, undefined, undefined);
}

test('a turn can be idle before the current session gets its title, without making it deletable', async ({ page }) => {
  const driver = await sidebar(page, session('A', ''));
  await driver.waitIdle();
  const deletion = driver.deleteSession('Ask the only question.').then(() => 'deleted', String);
  await driver.waitIdle();
  await render(page, session('A', 'Ask the only question.'));
  expect(await deletion).toContain('it is the open session');
  await expect(driver.deleteSession('A title nobody wrote')).rejects.toThrow('no session has that title');
  await driver.expectSessions(['Ask the only question.']);
});

test('a delayed title on the background session still requires its own unread mark', async ({ page }) => {
  const driver = await sidebar(page, session('A', 'Here') + session('B', '', unread));
  const badge = driver.expectSessionBadge('There', 'unread').then(() => 'seen', String);
  await driver.waitIdle();
  await render(page, session('A', 'Here') + session('B', 'There', unread));
  expect(await badge).toBe('seen');
});

test('a menu opening cannot authorize archiving the session that just became active', async ({ page }) => {
  const driver = await sidebar(page, session('A', 'Here') + `
    <div id="target" data-session-id="B" oncontextmenu="location.hash='/sessions/B'; menu.hidden=false; return false">
      <span class="t">There</span>
    </div>
    <div id="menu" role="menu" hidden><button role="menuitem" onclick="target.remove()">Archive</button></div>`);
  await expect(driver.archiveSession('There')).rejects.toThrow(/changed|open session/);
  await driver.expectSessions(['Here', 'There']);
});

test('identical empty reads cannot establish absence, even after the sidebar has mounted', async () => {
  const here = { id: 'A', title: 'Here' };
  const empty = { id: 'B', title: '' };
  const named = { id: 'B', title: 'There' };
  const frames = [undefined, [here, empty], [here, empty], [here, named]];
  const result = await waitForSessionTitles('There', async () => frames.shift(), () => 'A', TIMEOUTS.wait);
  expect(result).toEqual({ current: 'A', rows: [here, named] });
});

test('missing, incomplete or unreadable titles cannot prove that a name is absent', async () => {
  for (const rows of [undefined, [{ id: 'A', title: '' }], [{ id: '', title: 'There' }]]) {
    await expect(waitForSessionTitles('There', async () => rows, () => 'A', 0)).rejects.toBeInstanceOf(WaitTimeoutError);
  }
  await expect(waitForSessionTitles('There', async () => 'closed', () => 'A', 0)).rejects.toThrow('page closed');
});

test('the title on a replacement row does not identify the original session', async () => {
  const frames = [[{ id: 'B', title: '' }], [{ id: 'C', title: 'There' }]];
  await expect(waitForSessionTitles('There', async () => frames.shift(), () => 'A', TIMEOUTS.wait)).rejects.toThrow('B disappeared');
});

test('a duplicate name on different sessions cannot supply a badge or a deletion target', async ({ page }) => {
  const driver = await sidebar(page, session('A', 'Here') + session('B', 'There', unread) + session('C', 'There'));
  await expect(driver.expectSessionBadge('There', 'unread')).rejects.toThrow('2 sessions have that title');
  await expect(driver.deleteSession('There')).rejects.toThrow('2 sessions have that title');
  await driver.expectSessions(['Here', 'There', 'There']);
});

test('two copies of one session with inconsistent titles cannot be collapsed into a single result', async ({ page }) => {
  await sidebar(page, session('A', 'First') + session('A', 'Second'));
  expect(await readSidebar(page.getByRole('complementary'))).toBeUndefined();
});

test('a session replacement during delete confirmation cannot receive the original confirmation', async ({ page }) => {
  const driver = await sidebar(page, session('A', 'Here') + `
    <div id="target" data-session-id="B" oncontextmenu="menu.hidden=false; return false">
      <span class="t">There</span>
    </div>
    <div id="menu" role="menu" hidden>
      <button role="menuitem" onclick="target.dataset.sessionId='C'; confirmation.hidden=false">Delete</button>
    </div>
    <div id="confirmation" role="dialog" aria-label="Delete session" hidden>
      <button onclick="target.remove()">Permanently delete</button>
    </div>`);
  await expect(driver.deleteSession('There')).rejects.toThrow('identity changed');
  await expect(page.locator('[data-session-id=C]')).toBeVisible();
});

test('a title cannot move onto another id while the remaining rows are loading', async () => {
  const frames = [
    [{ id: 'A', title: '' }, { id: 'B', title: 'There' }],
    [{ id: 'A', title: 'Here' }, { id: 'C', title: 'There' }],
  ];
  await expect(waitForSessionTitles('There', async () => frames.shift(), () => 'A', TIMEOUTS.wait)).rejects.toThrow('identity changed');
});

test('an active row contradicting the current URL is not ready for a destructive action', async () => {
  const rows = [{ id: 'A', title: 'Here' }, { id: 'B', title: 'There', active: true }];
  await expect(waitForSessionTitles('There', async () => rows, () => 'A', 0)).rejects.toBeInstanceOf(WaitTimeoutError);
});

test('a switch during the title read cannot turn an active-session refusal into a different action', async () => {
  let current = 'A';
  await expect(waitForSessionTitles('Here', async () => {
    current = 'B';
    return [{ id: 'A', title: 'Here' }, { id: 'B', title: 'There' }];
  }, () => current, 0)).rejects.toThrow('open session changed');
});

test('reading the session badge moves the pointer off the row to reveal its unread mark', async ({ page }) => {
  const driver = await sidebar(page, session('A', 'Here') + session('B', 'There', unread));
  const mark = page.getByTestId('session-unread');
  await page.addStyleTag({ content: '[data-session-id]:hover [data-testid="session-unread"] { visibility: hidden }' });
  await page.getByText('There').hover();
  await expect(mark).toBeHidden();
  await driver.expectSessionBadge('There', 'unread');
  await expect(mark).toBeVisible();
});

test('an unread mark that stays hidden does not count as visible', async ({ page }) => {
  const driver = await sidebar(page, session('A', 'Here', unread));
  await page.addStyleTag({ content: '[data-testid="session-unread"] { visibility: hidden }' });
  await expect(driver.expectSessionBadge('Here', 'unread')).rejects.toThrow('but it shows no mark');
});

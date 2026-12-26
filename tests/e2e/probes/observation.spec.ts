import { TIMEOUTS, WaitTimeoutError } from '@moonshot-ai/testkit/fixtures';
import { expect, test } from '@playwright/test';

import { observe, ObservedMismatch, sameRows } from '../surfaces/observation';
import { diffChanges, RendererSurface } from '../surfaces/renderer';
import { waitForSidebarSessions } from '../surfaces/session-list';

const actual = ['ready', 'done'];
const wanted = ['never printed'];
const difference = (rows: string[]) => `wanted never printed, saw ${JSON.stringify(rows)}`;
const check = {
  matches: (rows: string[]) => sameRows(rows, wanted),
  alternative: (rows: string[]) => sameRows(rows, actual),
  difference,
};

test('only a complete, ordered alternative can explain a rejection', async () => {
  for (const rows of [[], ['ready'], ['done', 'ready'], ['ready', 'done', 'done'], ['ready', 'unavailable']]) {
    await expect(observe('output', { ...check, read: async () => rows, timeoutMs: 0 })).rejects.not.toBeInstanceOf(ObservedMismatch);
  }
  await expect(observe('output', { ...check, read: async () => actual, timeoutMs: 0 })).rejects.toMatchObject({
    name: 'ObservedMismatch', message: difference(actual),
  });
});

test('the requested value wins even if the control also matches', async () => {
  await observe('output', { ...check, read: async () => wanted, alternative: () => true, timeoutMs: 0 });
});

test('a known mismatch can finish on its first reading without consuming a second event', async () => {
  const frames = [actual, wanted];
  await expect(observe('output', { ...check, read: async () => frames.shift() })).rejects.toBeInstanceOf(ObservedMismatch);
  expect(frames).toEqual([wanted]);
});

test('loading, partial output and a transient read error cannot preempt the next complete reading', async () => {
  const frames = [undefined, [], ['ready'], new Error('detached'), actual, wanted];
  await expect(observe('output', {
    ...check,
    read: async () => {
      const frame = frames.shift();
      if (frame instanceof Error) throw frame;
      return frame;
    },
  })).rejects.toBeInstanceOf(ObservedMismatch);
  expect(frames).toEqual([wanted]);
});

test('repeated stale readings cannot end an ordinary wait or a Git refresh', async () => {
  for (const refreshing of [true, false]) {
    const frames = [actual, actual, actual, wanted, ['later']];
    await observe('output', {
      ...check,
      read: async () => frames.shift(),
      alternative: refreshing ? check.alternative : undefined,
      waitForRefresh: refreshing,
    });
    expect(frames).toEqual([['later']]);
  }
});

test('Git needs the final reading to match the control even at the deadline', async () => {
  await expect(observe('diff', { ...check, waitForRefresh: true, timeoutMs: 0, read: async () => actual })).rejects.toBeInstanceOf(ObservedMismatch);
  await expect(observe('diff', { ...check, waitForRefresh: true, timeoutMs: 0, read: async () => undefined })).rejects.toBeInstanceOf(WaitTimeoutError);
});

test('a locator failure cannot count as missing output even if the exception quotes the target', async () => {
  const error = new Error(difference(actual));
  await expect(observe('output', {
    ...check,
    read: async () => { throw error; },
    timeoutMs: 0,
  })).rejects.toMatchObject({ name: 'WaitTimeoutError', cause: error });
});

test('refresh can replace a complete stale view with loading and then the requested contents', async () => {
  const frames = [actual, undefined, wanted, ['later']];
  await observe('diff', { ...check, waitForRefresh: true, read: async () => frames.shift() });
  expect(frames).toEqual([['later']]);
});

for (const titles of [['A'], ['A', 'B', 'C']]) {
  test(`the rejection of ${JSON.stringify(titles)} needs both actual sessions`, async () => {
    const control = ['A', 'B'];
    for (const rows of [undefined, [], ['A', 'A'], ['A', 'B', 'B'], ['A', 'C'], 'closed'] as const) {
      await expect(waitForSidebarSessions(titles, async () => rows, 0, control)).rejects.not.toBeInstanceOf(ObservedMismatch);
    }
    await expect(waitForSidebarSessions(titles, async () => ['B', 'A'], 0, control)).rejects.toMatchObject({
      name: 'ObservedMismatch', message: expect.stringContaining('but it lists ["A","B"]'),
    });
    const frames = [control, control, control, titles];
    await waitForSidebarSessions(titles, async () => frames.shift(), TIMEOUTS.wait);
    expect(frames).toEqual([]);
  });
}

test('the session control cannot turn a closed page or an exception into a list', async () => {
  await expect(waitForSidebarSessions(['A'], async () => 'closed', 0, ['A', 'B'])).rejects.toThrow(/^The page closed/);
  await expect(waitForSidebarSessions(['A'], async () => { throw new Error('expectSessions() wanted'); }, 0, ['A', 'B']))
    .rejects.toBeInstanceOf(WaitTimeoutError);
});

test('a renderer reads both sessions before rejecting either incorrect list', async ({ page }) => {
  await page.setContent(`<aside><button>New Session</button>
    <div data-session-id="a"><span class="t">A</span></div>
    <div data-session-id="b"><span class="t">B</span></div></aside>`);
  const driver = new RendererSurface(page, '/project', async () => page, undefined, undefined);
  for (const wanted of [['A'], ['A', 'B', 'C']]) {
    await expect(driver.expectSessions(wanted, { against: ['A', 'B'] })).rejects.toBeInstanceOf(ObservedMismatch);
  }
  await driver.expectSessions(['B', 'A']);
});

test('task evidence excludes hidden panels and never reads the command as an output line', async ({ page }) => {
  await page.setContent(`<aside aria-label="Detail panel">
    <button role="tab" aria-selected="true">Build</button>
    <div data-panel-content inert><div class="bp-output-inner"><div>never printed</div></div></div>
    <div data-panel-content>never printed<div class="bp-output-inner"><div>ready</div><div>done</div></div></div>
  </aside>`);
  const driver = new RendererSurface(page, '/project', async () => page, undefined, undefined);
  await expect(driver.expectTaskPanel({ description: 'Build', output: wanted }, { against: actual })).rejects.toMatchObject({
    name: 'ObservedMismatch', message: expect.stringContaining('but the open tab shows ["ready","done"]'),
  });
  await driver.expectTaskPanel({ description: 'Build', output: actual });
});

test('a diff pairs each sign with its own text and ignores inactive or refreshing panels', async ({ page }) => {
  const row = (sign: string, text: string) => `<div class="hl-row"><span class="hl-sign">${sign}</span><span class="hl-text">${text}</span></div>`;
  const panel = page.locator('main');
  for (const state of ['inert', 'class="dim"']) {
    await page.setContent(`<main><div data-panel-content ${state}>${row('+', 'stale')}</div></main>`);
    expect(await diffChanges(panel)).toBeUndefined();
  }
  await page.setContent(`<main><div data-panel-content>${row('+', 'new')}<div class="hl-row"><span class="hl-sign">-</span></div></div></main>`);
  expect(await diffChanges(panel)).toBeUndefined();
  await page.setContent(`<main><div data-panel-content>${row('-', 'old')}${row(' ', 'context')}${row('+', 'new')}${row('+', '')}</div></main>`);
  expect(await diffChanges(panel)).toEqual({ added: ['new', ''], removed: ['old'] });
});

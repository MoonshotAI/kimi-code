import type { Page } from '@playwright/test';
import { expect, it } from 'vitest';

import { input, withRenderer } from './browser';
import { appendTurn, seed, withSession } from './fixture';
import { paired } from './paired';

const end = 'Review complete for exports.';
const short = 'Ready for changes.';

async function scroll(page: Page) {
  const panel = page.locator('.panes.chat-scroll');
  await panel.hover();
  const samples: number[] = [];
  const offsets: number[] = [];
  for (let i = 0; i < 16; i++) {
    const before = await panel.evaluate(el => el.scrollTop);
    const start = performance.now();
    await page.mouse.wheel(0, -31);
    await page.waitForFunction(y => (document.querySelector('.panes.chat-scroll')?.scrollTop ?? y) < y, before);
    samples.push(performance.now() - start);
    offsets.push(await panel.evaluate(el => el.scrollTop));
  }
  const anchor = await panel.evaluate(async el => {
    const y = el.scrollTop;
    const rect = el.getBoundingClientRect();
    const row = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 4)?.closest('[data-row-key]');
    const before = row?.getBoundingClientRect().top;
    for (let i = 0; i < 10; i++) await new Promise<number>(resolve => requestAnimationFrame(resolve));
    return {
      mounted: el.querySelectorAll('[data-row-key]').length,
      drift: row?.isConnected && before !== undefined ? Math.abs(before - row.getBoundingClientRect().top) : null,
      rebound: el.scrollTop - y,
    };
  });
  expect(anchor.mounted).toBeGreaterThan(0);
  expect(anchor.drift).not.toBeNull();
  return { samples, offsets, anchor };
}

async function switchTo(page: Page, id: string, message: string) {
  const row = page.locator(`[data-session-id="${id}"] .t`);
  await row.waitFor();
  const start = performance.now();
  await row.click();
  await page.waitForURL(url => url.pathname.includes(id) || url.hash.includes(id));
  await page.getByText(message, { exact: false }).last().waitFor();
  return performance.now() - start;
}

it('reads a long review, scrolls up and comes back to the draft after switching sessions', async () => {
  await paired('reading', {
    open: { extraMs: 350, ratio: 1.5 },
    scroll: { extraMs: 150, ratio: 1.5 },
    restore: { extraMs: 300, ratio: 1.5 },
  }, entry => withSession(entry, async session => {
    const long = await session.server.createSession({ title: 'Review exports' });
    for (let turn = 0; turn < 9; turn++) {
      const text = Array.from({ length: 27 }, (_, i) =>
        `### Component ${turn + 1}.${i + 1}\n\n${'Check focus, keyboard input, saved text and error messages. '.repeat(8)}`).join('\n\n');
      await appendTurn(session, long.id, `Check file ${turn + 1}`, text + (turn === 8 ? `\n\n${end}` : ''));
    }
    const small = await seed(session, 'Next steps', short);
    await session.server.restart();
    return withRenderer(session, async page => {
      await page.getByText(short, { exact: true }).first().waitFor();
      const open = await switchTo(page, long.id, end);
      const details = await scroll(page);
      const text = 'Please add these notes';
      await input(page).click();
      await page.keyboard.insertText(text);
      await switchTo(page, small, short);
      expect((await input(page).innerText()).trim()).toBe('');
      const restore = await switchTo(page, long.id, end);
      await expect.poll(async () => (await input(page).innerText()).trim()).toBe(text);
      return { durations: { open, scroll: Math.max(...details.samples), restore }, details };
    });
  }));
});

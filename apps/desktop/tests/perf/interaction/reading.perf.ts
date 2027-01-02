import type { Page } from '@playwright/test';
import { expect, it } from 'vitest';

import { input, switchTo, withRenderer } from './browser';
import { holdConversation, lastLine as end } from './conversation';
import { seed, withSession } from './fixture';
import { paired } from './paired';
import { extraPauses, pageThrough } from './paging';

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

it('reads a long review, scrolls up, comes back to the draft after switching sessions and pages through the history', async () => {
  await paired('reading', {
    open: { extraMs: 350, ratio: 1.5 },
    scroll: { extraMs: 150, ratio: 1.5 },
    restore: { extraMs: 300, ratio: 1.5 },
    page: { extraMs: 100, ratio: 1.5 },
  }, entry => withSession(entry, async session => {
    const long = await session.server.createSession({ title: 'Review exports' });
    const tokens = await holdConversation(session.server, session.model, session.home.workspace, long.id);
    expect(tokens).toBeGreaterThan(750_000);
    const small = await seed(session, 'Next steps', short);
    await session.server.restart();
    return withRenderer(session, async page => {
      await page.getByText(short, { exact: true }).first().waitFor();
      const open = await switchTo(page, long.id, end);
      const details = await scroll(page);
      const text = 'Please add these notes';
      await input(page).click();
      await page.keyboard.insertText(text);
      await switchTo(page, small, short, '');
      const restore = await switchTo(page, long.id, end, text);
      const paging = await pageThrough(page);
      return {
        durations: { open, scroll: Math.max(...details.samples), restore, page: paging.work },
        counters: { mounted_rows: details.anchor.mounted, drift_pixels: details.anchor.drift!, rebound_pixels: details.anchor.rebound, long_pauses: paging.pauses },
        details: { ...details, paging },
      };
    });
  }), { long_pauses: extraPauses });
});

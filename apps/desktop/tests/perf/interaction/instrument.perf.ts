import { chromium } from '@playwright/test';
import { expect, it } from 'vitest';

import { switchTo } from './browser';
import { compare, orders } from './compare';
import { observe, typeDraft } from './sampling';

it('detects feedback deferred until a later frame even when each key has returned', async () => {
  const browser = await chromium.launch();
  try {
    const pairs = [];
    for (const order of orders) {
      const pair = { reference: 0, candidate: 0 };
      for (const side of order) {
        const page = await browser.newPage();
        await page.setContent('<div role="combobox" aria-label="Message input" tabindex="0"></div>');
        await page.evaluate(slow => {
          const field = document.querySelector('[role="combobox"]')!;
          document.addEventListener('keydown', e => {
            if (e.key.length !== 1) return;
            const show = () => { field.textContent += e.key; };
            if (slow) setTimeout(show, 400);
            else show();
          });
        }, side === 'candidate');
        const finish = await observe(page);
        const sample = await finish(await typeDraft(page));
        pair[side] = sample.worst;
        if (side === 'candidate') {
          expect(sample.keys.filter(key => key.render - key.roundTrip > 200).length).toBeGreaterThan(8);
        }
        await page.close();
      }
      pairs.push(pair);
    }
    const result = compare(pairs, { extraMs: 150, ratio: 1.5 });
    process.stdout.write(`Deferred render comparison: ${JSON.stringify({ pairs, result })}\n`);
    expect(result.suspect).toBe(true);
  } finally {
    await browser.close();
  }
});

it('includes a late draft when timing the return to a conversation with an already visible transcript', async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.setContent('<div data-session-id="review"><a class="t" href="#review">Review</a></div><p>Review complete</p><div role="combobox" aria-label="Message input"></div>');
    await page.evaluate(() => {
      document.querySelector('a')!.addEventListener('click', () => {
        setTimeout(() => { document.querySelector('[role="combobox"]')!.textContent = 'Saved notes'; }, 400);
      });
    });
    const elapsed = await switchTo(page, 'review', 'Review complete', 'Saved notes');
    expect(elapsed).toBeGreaterThanOrEqual(390);
  } finally {
    await browser.close();
  }
});

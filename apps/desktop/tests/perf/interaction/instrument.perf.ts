import { chromium } from '@playwright/test';
import { expect, it } from 'vitest';

import { measureAction } from './action';
import { switchTo } from './browser';
import { codingVisible } from './coding-view';
import { compare, orders } from './compare';
import { typeFollowUp } from './continue';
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

it('counts the blocking card and waits for a usable send button even with an editor in the DOM', async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.setContent('<div data-worktree-invalid>Restoring</div><div role="combobox" aria-label="Message input" contenteditable></div><button disabled>Send ↵</button>');
    const start = performance.now();
    await page.evaluate(() => {
      setTimeout(() => document.querySelector('[data-worktree-invalid]')!.remove(), 400);
      document.addEventListener('input', () => {
        setTimeout(() => { document.querySelector('button')!.disabled = false; }, 300);
      }, { once: true });
    });
    const { key, echoed } = await typeFollowUp(page, 'check the file');
    expect(key - start).toBeGreaterThanOrEqual(390);
    expect(echoed).toBeGreaterThanOrEqual(key);
    expect(performance.now() - key).toBeGreaterThanOrEqual(290);
    expect(await page.getByRole('combobox').innerText()).toBe('check the file');
  } finally {
    await browser.close();
  }
});

it.each([
  { panel: 'current', names: { row: 'cdl-row', sign: 'cdl-marker', text: 'cdl-code' }, minus: '−' },
  { panel: 'reference', names: { row: 'hl-row', sign: 'hl-sign', text: 'hl-text' }, minus: '-' },
])('requires both changed lines to be readable together in the open panel of the $panel build', async ({ names, minus }) => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const lines = { previous: 'Price before', changed: 'Price after' };
    const removed = `<div class="${names.row}"><span class="${names.sign}">${minus}</span><span class="${names.text}">Price before</span></div>`;
    const added = `<div class="${names.row}"><span class="${names.sign}">+</span><span class="${names.text}">Price after</span></div>`;
    await page.setContent(`<div data-panel-content>${removed}</div><div data-panel-content>${added}</div>`);
    expect(await page.evaluate(codingVisible, lines)).toBe(false);
    await page.setContent(`<div data-panel-content>${removed}${added}</div><div id="cover" style="position:fixed;inset:0"></div>`);
    expect(await page.evaluate(codingVisible, lines)).toBe(false);
    await page.locator('#cover').evaluate(el => el.remove());
    const panel = page.locator('[data-panel-content]');
    await panel.evaluate(el => { el.style.opacity = '0.1'; });
    expect(await page.evaluate(codingVisible, lines)).toBe(false);
    await panel.evaluate(el => { el.style.opacity = '1'; });
    expect(await page.evaluate(codingVisible, { previous: lines.changed, changed: lines.previous })).toBe(false);
    expect(await page.evaluate(codingVisible, lines)).toBe(true);
    await page.locator(`.${names.text}`).last().evaluate(el => { el.innerHTML = 'Price <span hidden>after</span>'; });
    expect(await page.evaluate(codingVisible, lines)).toBe(false);
    await page.locator(`.${names.text}`).last().evaluate(el => {
      el.textContent = 'Price after';
      el.style.cssText = 'display:inline-block;width:10px;overflow:hidden;white-space:nowrap';
    });
    expect(await page.evaluate(codingVisible, lines)).toBe(false);
  } finally {
    await browser.close();
  }
});

it('does not time a hidden first message or a different command as ready for review', async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const prompt = 'Check the change.';
    const command = 'sh check.sh';
    await page.setContent(`
      <div class="chat-scroll"><div class="u-text" style="opacity:0">${prompt}</div></div>
      <div class="appr"><div class="shell-cmd">$ bash check.sh --force</div><button class="amain">Approve</button></div>`);
    expect(await page.evaluate(codingVisible, { prompt })).toBe(false);
    expect(await page.evaluate(codingVisible, { command })).toBe(false);
    await page.evaluate(command => {
      document.querySelector<HTMLElement>('.u-text')!.style.opacity = '1';
      document.querySelector<HTMLElement>('.appr')!.style.opacity = '0';
      document.querySelector('.shell-cmd')!.textContent = '$ ' + command;
    }, command);
    expect(await page.evaluate(codingVisible, { prompt })).toBe(true);
    expect(await page.evaluate(codingVisible, { command })).toBe(false);
    await page.evaluate(() => {
      document.querySelector<HTMLElement>('.appr')!.style.opacity = '1';
      document.querySelector('button')!.disabled = true;
    });
    expect(await page.evaluate(codingVisible, { command })).toBe(false);
    await page.locator('button').evaluate(el => { (el as HTMLButtonElement).disabled = false; });
    expect(await page.evaluate(codingVisible, { command })).toBe(true);
  } finally {
    await browser.close();
  }
});

it('keeps focus delay, key feedback and a late driver acknowledgement separate', async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.setContent(`
      <button>Resume</button>
      <div class="chat-scroll"><div role="listitem">Receipt ready</div></div>
      <div role="combobox" aria-label="Message input" contenteditable>cost</div>
    `);
    const target = { session: 'receipts', message: 'Receipt ready', draft: 'cost' };
    await page.evaluate(() => { location.hash = 'plan'; });
    expect(await page.evaluate(codingVisible, target)).toBe(false);
    await page.evaluate(() => { location.hash = 'receipts'; });
    expect(await page.evaluate(codingVisible, { ...target, draft: 'other' })).toBe(false);
    expect(await page.evaluate(codingVisible, { ...target, focused: true })).toBe(false);
    const editor = page.getByRole('combobox');
    await editor.evaluate(field => {
      document.querySelector('button')!.onclick = () => {
        setTimeout(() => field.focus(), 320);
      };
      field.addEventListener('input', () => {
        field.style.opacity = '0';
        setTimeout(() => {
          field.style.opacity = '1';
          requestAnimationFrame(() => {
            setTimeout(() => { field.dataset['saved'] = 'true'; }, 400);
          });
        }, 350);
      });
    });
    const sample = await measureAction(page, { key: '.' }, { ...target, draft: 'cost.', focused: true }, async () => {
      await page.getByRole('button', { name: 'Resume' }).click();
      await page.waitForFunction(() => document.activeElement?.getAttribute('role') === 'combobox');
      await page.keyboard.press('End');
      await page.keyboard.press('.');
      await page.locator('[data-saved="true"]').waitFor();
    });
    expect(sample.before).toBeGreaterThanOrEqual(300);
    expect(sample.feedback).toBeGreaterThanOrEqual(340);
    expect(sample.after).toBeGreaterThanOrEqual(300);
  } finally {
    await browser.close();
  }
});

it('requires the selected file and readable content in the same panel', async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const target = { path: 'total.ts', line: 'export const total = 51;' };
    const row = '<button data-file-path="total.ts" class="is-selected">total.ts</button>';
    const line = '<div data-panel-content><div data-line="1"><span class="hl-text">export const total = 51;</span></div></div>';
    await page.setContent(`<div class="files-panel">${row}</div><div class="files-panel">${line}</div>`);
    expect(await page.evaluate(codingVisible, target)).toBe(false);
    await page.setContent(`<div class="files-panel">${row}${line}</div><div id="cover" style="position:fixed;inset:0"></div>`);
    expect(await page.evaluate(codingVisible, target)).toBe(false);
    await page.locator('#cover').evaluate(el => el.remove());
    expect(await page.evaluate(codingVisible, { ...target, line: 'old text' })).toBe(false);
    expect(await page.evaluate(codingVisible, target)).toBeGreaterThan(0);
    await page.locator('button').evaluate(el => el.classList.remove('is-selected'));
    expect(await page.evaluate(codingVisible, target)).toBe(false);
  } finally {
    await browser.close();
  }
});

it('requires a decoded, visible thumbnail for the selected screenshot', async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const target = { thumbnail: 'layout.png' };
    await page.setContent(`
      <div role="list" aria-label="Media rail">
        <button aria-label="layout.png"><img width="80" height="50"></button>
      </div>
    `);
    expect(await page.evaluate(codingVisible, target)).toBe(false);
    await page.locator('img').evaluate(async img => {
      if (!(img instanceof HTMLImageElement)) throw new Error('Expected a thumbnail');
      img.src = 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" width="80" height="50"><rect width="80" height="50"/></svg>';
      await img.decode();
    });
    expect(await page.evaluate(codingVisible, { thumbnail: 'other.png' })).toBe(false);
    const button = page.locator('button');
    await button.evaluate(el => el.setAttribute('aria-busy', 'true'));
    expect(await page.evaluate(codingVisible, target)).toBe(false);
    await button.evaluate(el => el.removeAttribute('aria-busy'));
    expect(await page.evaluate(codingVisible, target)).toBeGreaterThan(0);
    await button.evaluate(el => { el.style.visibility = 'hidden'; });
    expect(await page.evaluate(codingVisible, target)).toBe(false);
  } finally {
    await browser.close();
  }
});

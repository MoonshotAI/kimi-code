import type { Page } from '@playwright/test';
import { expect, it } from 'vitest';

import { input, switchTo, withRenderer } from './browser';
import { seed, withSession } from './fixture';
import { screenshots, review, lastLine, imageCount } from './images';
import { paired } from './paired';
import { resources } from './resources';

async function echo(page: Page) {
  const editor = input(page);
  await editor.click();
  const start = performance.now();
  await page.keyboard.press('x');
  await page.waitForFunction(() => document.querySelector('[aria-label="Message input"]')?.textContent === 'x');
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve())));
  const elapsed = performance.now() - start;
  await page.keyboard.press('Backspace');
  await expect.poll(async () => (await editor.innerText()).trim()).toBe('');
  return elapsed;
}

it('recovers after repeatedly opening and leaving an image review', async () => {
  const files = screenshots(true);
  await paired('recovery', {
    input: { extraMs: 150, ratio: 1.5 },
    switch: { extraMs: 300, ratio: 1.5 },
  }, entry => withSession(entry, async session => {
    const reviewId = await review(session, files);
    const welcome = 'Ready for new notes.';
    const short = await seed(session, 'Quick notes', welcome);
    await session.server.restart();
    return withRenderer(session, async page => {
      await page.getByText(welcome, { exact: true }).first().waitFor();
      const devtools = await page.context().newCDPSession(page);
      await devtools.send('Performance.enable');
      try {
        const rendererUsage = async () => {
          const { metrics } = await devtools.send('Performance.getMetrics');
          const values = Object.fromEntries(metrics.filter(m => ['JSHeapUsedSize', 'TaskDuration', 'Nodes'].includes(m.name)).map(m => [m.name, m.value]));
          if (!values['JSHeapUsedSize'] || !values['Nodes']) throw new Error('Missing renderer heap and node counts');
          return { heap: values['JSHeapUsedSize'], nodes: values['Nodes'], taskSeconds: values['TaskDuration'] };
        };
        const sample = async (iteration: number, switchMs: number) => {
          const feedback = await echo(page);
          return { iteration, switchMs, feedback, renderer: await rendererUsage(), server: await resources(session.server.pid) };
        };
        const usage = [await sample(0, 0)];
        for (let i = 1; i <= 10; i++) {
          await switchTo(page, reviewId, lastLine);
          await page.waitForFunction(n => Array.from(document.querySelectorAll('.panes img'))
            .filter(el => el instanceof HTMLImageElement && el.complete && el.naturalWidth === 1936).length === n, imageCount);
          const back = await switchTo(page, short, welcome);
          if (i === 1 || i === 5 || i === 10) usage.push(await sample(i, back));
        }
        const last = usage.at(-1)!;
        await devtools.send('HeapProfiler.collectGarbage');
        const retained = await rendererUsage();
        return {
          durations: { input: last.feedback, switch: last.switchMs },
          counters: { heap_bytes: last.renderer.heap, retained_bytes: retained.heap, retained_nodes: retained.nodes },
          details: { usage, retained },
        };
      } finally {
        await devtools.detach();
      }
    });
  }));
});

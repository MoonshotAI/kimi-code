import type { Page } from '@playwright/test';

const painted = (page: Page) => page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));

/**
 * Pages up through many screens of the conversation and back. What makes reading stutter is the style and layout work
 * for the content that scrolls in, so that work is what two versions are compared on. How many pauses it causes
 * depends on how fast the machine is, and a fast runner shows none, so the pauses are only reported.
 */
export async function pageThrough(page: Page) {
  const panel = page.locator('.panes.chat-scroll');
  await panel.hover();
  const devtools = await page.context().newCDPSession(page);
  try {
    await devtools.send('Performance.enable');
    const work = async () => {
      const { metrics } = await devtools.send('Performance.getMetrics');
      const seconds = ['RecalcStyleDuration', 'LayoutDuration'].map(name => metrics.find(metric => metric.name === name)!.value);
      return seconds.reduce((sum, value) => sum + value, 0) * 1000;
    };
    await page.evaluate(() => {
      const gaps: number[] = [];
      let last = performance.now();
      const look = (now: number) => {
        gaps.push(now - last);
        last = now;
        requestAnimationFrame(look);
      };
      requestAnimationFrame(look);
      Object.assign(window, { pagingGaps: gaps });
    });
    const before = await work();
    let moved = 0;
    for (const delta of [-240, 240]) {
      const from = await panel.evaluate(el => el.scrollTop);
      for (let i = 0; i < 80; i++) {
        await page.mouse.wheel(0, delta);
        await painted(page);
      }
      moved += Math.abs(await panel.evaluate(el => el.scrollTop) - from);
    }
    if (moved < 30_000) throw new Error(`Paging moved only ${moved} px`);
    const gaps = await page.evaluate(() => (window as unknown as { pagingGaps: number[] }).pagingGaps);
    return { work: await work() - before, moved, pauses: gaps.filter(ms => ms >= 100).length, longest: Math.max(...gaps) };
  } finally {
    await devtools.detach();
  }
}

import { expect, test } from '@playwright/test';

import { PageObserver } from './page-observer';

for (const painted of [true, false]) {
  test(`the page observer ${painted ? 'reports a title painted for only one frame' : 'ignores a title restored during layout'} when posted messages arrive late`, async ({ page }) => {
    const observer = await PageObserver.attach(page.context());
    await page.goto('data:text/html,<header class="chat-header">Trip plan</header>');
    await expect.poll(() => observer.readings()).toContain('Trip plan');

    await page.evaluate(async (showFrame) => {
      const header = document.querySelector('header')!;
      const frame = () => new Promise<void>((done) => requestAnimationFrame(() => done()));
      const pending: (() => void)[] = [];
      const post = MessagePort.prototype.postMessage;
      MessagePort.prototype.postMessage = function (this: MessagePort, ...args: unknown[]) {
        pending.push(() => Reflect.apply(post, this, args));
      };
      try {
        await frame();
        header.textContent = 'New session';
        if (!showFrame) {
          const layout = new ResizeObserver(() => {
            layout.disconnect();
            header.textContent = 'Trip plan';
          });
          layout.observe(header);
        }
        await frame();
        if (showFrame) header.textContent = 'Trip plan';
        await frame();
      } finally {
        MessagePort.prototype.postMessage = post;
        for (const send of pending) send();
      }
      header.textContent = 'Done';
    }, painted);

    await expect.poll(() => observer.readings()).toContain('Done');
    const problems = observer.problems();
    expect(problems, observer.readings()).toHaveLength(painted ? 1 : 0);
    if (painted) {
      expect(problems[0]).toContain('(flash)');
      expect(problems[0]).toContain('Trip plan');
    }
  });
}

import { expect, test, type Page } from '@playwright/test';

import { PageObserver } from './page-observer';

async function watchTitle(page: Page, extra = ''): Promise<PageObserver> {
  const observer = await PageObserver.attach(page.context());
  await page.goto('data:text/html,<header class="chat-header">Trip plan</header>' + extra);
  await expect.poll(() => observer.readings()).toContain('Trip plan');
  return observer;
}

async function expectTitleFlash(observer: PageObserver, painted: boolean): Promise<void> {
  await expect.poll(() => observer.readings()).toContain('Done');
  const problems = observer.problems();
  expect(problems, observer.readings()).toHaveLength(painted ? 1 : 0);
  if (painted) {
    expect(problems[0]).toContain('(flash)');
    expect(problems[0]).toContain('Trip plan');
  }
}

for (const painted of [true, false]) {
  test(`the page observer ${painted ? 'reports a title painted for only one frame' : 'ignores a title restored during layout'} when posted messages arrive late`, async ({ page }) => {
    const observer = await watchTitle(page);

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

    await expectTitleFlash(observer, painted);
  });
}

test('the page observer sees a one-frame title while the page adjusts another element during layout', async ({ page }) => {
  const observer = await watchTitle(page, '<aside style="width:100px">Details</aside>');

  const adjusted = await page.evaluate(async () => {
    const header = document.querySelector('header')!;
    const details = document.querySelector('aside')!;
    const frame = () => new Promise<void>((done) => requestAnimationFrame(() => done()));
    const layout = new ResizeObserver(([entry]) => {
      if (entry && entry.contentRect.width > 100) details.style.setProperty('--panel-width', entry.contentRect.width + 'px');
    });
    layout.observe(details);
    await frame();
    await frame();
    header.textContent = 'New session';
    details.style.width = '101px';
    await frame();
    header.textContent = 'Trip plan';
    await frame();
    layout.disconnect();
    header.textContent = 'Done';
    return details.style.getPropertyValue('--panel-width');
  });

  expect(adjusted).toBe('101px');
  await expectTitleFlash(observer, true);
});

test('the page observer sees a title restored by a message posted during the frame', async ({ page }) => {
  const observer = await watchTitle(page);
  await page.evaluate(async () => {
    const header = document.querySelector('header')!;
    const frame = () => new Promise<void>((done) => requestAnimationFrame(() => done()));
    const channel = new MessageChannel();
    await frame();
    header.textContent = 'New session';
    await new Promise<void>((done) => {
      channel.port1.onmessage = () => {
        header.textContent = 'Trip plan';
        done();
      };
      channel.port2.postMessage(null);
    });
    await frame();
    await frame();
    header.textContent = 'Done';
  });

  await expectTitleFlash(observer, true);
});

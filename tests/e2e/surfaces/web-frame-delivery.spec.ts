import { expect, test } from '@playwright/test';

import { PageObserver } from './page-observer';

const delayed = (restoreDuringLayout: boolean) => `
  const pending = [];
  const post = MessagePort.prototype.postMessage;
  MessagePort.prototype.postMessage = function (...args) {
    pending.push(() => post.apply(this, args));
  };
  try {
    await frame();
    change();
    ${restoreDuringLayout ? `
      const layout = new ResizeObserver(() => {
        layout.disconnect();
        restore();
      });
      layout.observe(header);
    ` : ''}
    await frame();
    ${restoreDuringLayout ? '' : 'restore();'}
    await frame();
  } finally {
    MessagePort.prototype.postMessage = post;
    for (const send of pending) send();
  }`;

const resizePanel = `
  const panel = document.querySelector('aside');
  const layout = new ResizeObserver(([entry]) => {
    if (entry.contentRect.width > 100) panel.style.setProperty('--panel-width', entry.contentRect.width + 'px');
  });
  layout.observe(panel);
  await frame();
  await frame();
  change();
  panel.style.width = '101px';
  await frame();
  restore();
  await frame();
  layout.disconnect();
  result = panel.style.getPropertyValue('--panel-width');`;

const restoreByMessage = `
  const channel = new MessageChannel();
  await frame();
  change();
  await new Promise((done) => {
    channel.port1.onmessage = () => {
      restore();
      done();
    };
    channel.port2.postMessage(null);
  });`;

function titlePage(steps: string): string {
  return `
    <header class="chat-header">Trip plan</header>
    <aside style="width:100px">Details</aside>
    <button>Replay</button>
    <output></output>
    <script>
      const header = document.querySelector('header');
      const change = () => { header.textContent = 'New session'; };
      const restore = () => { header.textContent = 'Trip plan'; };
      const frame = () => new Promise((done) => requestAnimationFrame(() => done()));
      document.querySelector('button').onclick = async () => {
        let result = 'Done';
        await frame();
        await frame();
        ${steps}
        await frame();
        await frame();
        header.textContent = 'Done';
        document.querySelector('output').textContent = result;
      };
    </script>`;
}

for (const [title, steps, result, painted] of [
  ['reports a title painted for only one frame when posted messages arrive late', delayed(false), 'Done', true],
  ['ignores a title restored during layout when posted messages arrive late', delayed(true), 'Done', false],
  ['sees a one-frame title while the page adjusts another element during layout', resizePanel, '101px', true],
  ['sees a title restored by a message posted during the frame', restoreByMessage, 'Done', true],
] as const) {
  test(`the page observer ${title}`, async ({ page }) => {
    const observer = await PageObserver.attach(page.context());
    await page.goto(`data:text/html,${encodeURIComponent(titlePage(steps))}`);
    await expect.poll(() => observer.readings()).toContain('Trip plan');
    await page.getByRole('button', { name: 'Replay' }).click();
    await expect(page.getByRole('status')).toHaveText(result);
    await expect.poll(() => observer.readings()).toContain('Done');

    const problems = observer.problems();
    expect(problems, observer.readings()).toHaveLength(painted ? 1 : 0);
    if (painted) {
      expect(problems[0]).toContain('(flash)');
      expect(problems[0]).toContain('Trip plan');
    }
  });
}

for (const [input, request] of [
  ['keyboard', 'Point 1 of a long request that wraps. '.repeat(56)],
  ['direct text', '请仔细比较这一段文字的版本差异。'.repeat(100)],
] as const) {
  test(`typing via ${input} while frame reports are delayed does not count as a layout loop`, async ({ page }) => {
    const observer = await PageObserver.attach(page.context());
    const editor = `
      <header class="chat-header">Trip plan</header>
      <div contenteditable="true" role="textbox" style="height:80px;overflow:auto"></div>
      <button>Finish</button>
      <script>
        const pending = [];
        const post = MessagePort.prototype.postMessage;
        MessagePort.prototype.postMessage = function (...args) {
          pending.push(() => post.apply(this, args));
        };
        document.querySelector('button').onclick = () => {
          MessagePort.prototype.postMessage = post;
          for (const send of pending) send();
          document.querySelector('header').textContent = 'Done';
        };
      </script>`;
    await page.goto(`data:text/html,${encodeURIComponent(editor)}`);
    await expect.poll(() => observer.readings()).toContain('Trip plan');
    await page.getByRole('textbox').pressSequentially(request, { delay: 1 });
    await expect(page.getByRole('textbox')).toHaveText(request);
    await page.getByRole('button', { name: 'Finish' }).click();
    await expect.poll(() => observer.readings()).toContain('Done');
    expect(observer.problems(), observer.readings()).toHaveLength(0);
  });
}

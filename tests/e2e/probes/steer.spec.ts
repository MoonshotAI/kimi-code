import { expect, test, type Page } from '@playwright/test';

import { RendererSurface } from '../surfaces/renderer';

const TEXT = 'Only show file names.';
const QUEUE = `<section><span>1 waiting to send</span><button>${TEXT}</button><button>Remove</button></section>`;
type Action = 'steer' | 'steerQueued';

function receipt(phase: string): string {
  return `<span role="status" class="u-steer-receipt is-${phase}">${phase === 'injected' ? 'Read' : 'Unread'}</span>`;
}

function row(html: string, position = 2): string {
  return `<div role="listitem" aria-posinset="${position}">${html}<button>Copy</button></div>`;
}

function message(id: string, status = ''): string {
  return row(`<span data-turn-id="${id}">${TEXT}</span>${status}`);
}

async function submit(
  page: Page,
  action: Action,
  next: string,
  options: { running?: boolean; driver?: RendererSurface } = {},
): Promise<void> {
  const queued = action === 'steerQueued';
  const driver = options.driver ?? new RendererSurface(page, '/project', async () => page, undefined, undefined);
  await page.setContent(`
    <input role="combobox" aria-label="Message input">
    <button id="interrupt">Interrupt</button>
    ${queued ? QUEUE : ''}
    <main role="list">${row(`<span>${TEXT}</span>${receipt('injected')}`, 1)}</main>
    <template>${next}</template>
    <script>
      document.querySelector('input').onkeydown = event => {
        if (${queued ? "event.key !== 's' || !(event.ctrlKey || event.metaKey)" : "event.key !== 'Enter'"}) return;
        event.preventDefault();
        document.querySelector('section')?.remove();
        document.querySelector('main').append(document.querySelector('template').content);
        if (${!options.running}) document.querySelector('#interrupt').remove();
      };
    </script>`);
  if (queued) await driver.steerQueued();
  else await driver.steer(TEXT);
}

for (const action of ['steer', 'steerQueued'] as const) {
  for (const [reason, next] of [
    ['a local Unread receipt still sending', message('msg_opt_new', receipt('sending'))],
    ['an optimistic message without a receipt', message('msg_opt_new')],
    ['a following row without acknowledgement', message('msg_opt_new') + row('Other activity', 3)],
    ['a missing message identity and no receipt', row(`<span>${TEXT}</span>`)],
    ['a sending receipt after the optimistic bubble was replaced', message('saved', receipt('sending'))],
    ['an unrecognised phase', message('msg_opt_new', receipt('unknown'))],
    ['a hidden acknowledgement', message('msg_opt_new', `<div hidden>${receipt('accepted')}</div>`)],
    ['a receipt on an earlier copy of the same message', row('Other text')],
    ['an unrelated status that also reads Unread', message('msg_opt_new', '<span role="status">Unread</span>')],
  ] as const) {
    test(`${action} rejects ${reason}`, async ({ page }) => {
      await expect(submit(page, action, next)).rejects.toThrow(`${action}() did not see`);
    });
  }

  for (const [reason, next] of [
    ['a confirmed steer while a tool is still running', message('msg_opt_new', receipt('accepted'))],
    ['a read steer before the next reply', message('saved', receipt('injected'))],
    ['a committed message after its receipt disappeared', message('saved')],
  ] as const) {
    test(`${action} accepts ${reason}`, async ({ page }) => {
      await submit(page, action, next, { running: true });
      await expect(page.getByRole('button', { name: 'Interrupt' })).toBeVisible();
    });
  }

  for (const [reason, next] of [
    ['the sending phase to end even though the receipt already says Unread',
      message('msg_opt_new', receipt('sending')) +
      `<button onclick="document.querySelector('.is-sending').classList.replace('is-sending', 'is-accepted'); this.remove()">Confirm delivery</button>`],
    ['the message to leave the queue even with an accepted receipt',
      message('msg_opt_new', receipt('accepted')) + QUEUE +
      `<button onclick="document.querySelector('section').remove(); this.remove()">Confirm delivery</button>`],
  ] as const) {
    test(`${action} waits for ${reason}`, async ({ page }) => {
      const confirm = page.getByRole('button', { name: 'Confirm delivery' });
      class DelayedRenderer extends RendererSurface {
        override async idle(): Promise<boolean> {
          if (await confirm.isVisible()) await confirm.click();
          return super.idle();
        }
      }
      const driver = new DelayedRenderer(page, '/project', async () => page, undefined, undefined);
      await submit(page, action, next, { running: true, driver });
      expect(await confirm.count()).toBe(0);
    });
  }
}

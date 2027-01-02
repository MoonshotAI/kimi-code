import { expect, test, type ConsoleMessage, type Page } from '@playwright/test';

import { ApprovalCardWaitError, RendererSurface } from '../surfaces/renderer';
import { SecondTab } from '../surfaces/second-tab';

function pending(command = 'make build', turn = 'turn-1', held = false): string {
  return `<div role="list"><div role="listitem" aria-posinset="1" aria-setsize="1">
      <span data-turn-id="${turn}">Build</span><button>Copy</button>
    </div></div>
    <section>
      <button>Minimize</button><p>Run command?</p><p>$ ${command}</p>
      <button>Approve for session</button><button>Reject</button><button>Approve</button>
    </section><output></output>
    <input role="combobox" aria-label="Message input">
    <button onclick="document.querySelector('section').remove()">Deliver decision</button>
    <button onclick="const old = document.querySelector('section'); old.replaceWith(old.cloneNode(true))">Next request</button>
    <button onclick="location.hash = '/sessions/B'; document.querySelector('section').remove()">Switch session</button>
    <script>
      const card = document.querySelector('section');
      card.onclick = event => {
        const output = document.querySelector('output');
        const trusted = event.isTrusted && event.target.tagName === 'BUTTON';
        output.textContent += trusted ? event.target.textContent : 'unexpected';
        output.dataset.clicks = String(Number(output.dataset.clicks || 0) + 1);
        ${held ? '' : 'card.remove();'}
      };
    </script>`;
}

async function tabs(first: Page, content = pending(), session = 'A', firstContent = pending()) {
  await first.goto('about:blank#/sessions/A');
  await first.setContent(firstContent);
  const original = new RendererSurface(first, '/project', () => Promise.resolve(first), undefined, undefined);
  const second = await first.context().newPage();
  const address = `data:text/html,${encodeURIComponent(content)}#/sessions/${session}`;
  const other = await SecondTab.open(second, address, '/project', 1, original);
  return { original, second, other };
}

test('an answer in another tab cannot clear a pending approval in a different session', async ({ page }) => {
  const { second, other } = await tabs(page, pending(), 'B');
  await expect(other.approve()).rejects.toThrow(/same session/);
  await expect(second.locator('output')).toBeEmpty();
});

test('identical commands in different turns are not the same approval', async ({ page }) => {
  const { second, other } = await tabs(page, pending('make build', 'turn-2'));
  await expect(other.approve()).rejects.toThrow(/same turn/);
  await expect(second.locator('output')).toBeEmpty();
});

test('different requests in one turn must not be answered as a pair', async ({ page }) => {
  const { second, other } = await tabs(page, pending('make test'));
  await expect(other.reject()).rejects.toThrow(/same approval/);
  await expect(second.locator('output')).toBeEmpty();
});

async function deliverAfterClick(second: Page, label: string, deliver: () => Promise<void>): Promise<void> {
  await expect(second.locator('output')).toHaveText(label);
  await deliver();
}

for (const label of ['Approve', 'Approve for session', 'Reject']) {
  test(`${label} waits for the original tab to receive the decision`, async ({ page }) => {
    const { original, second, other } = await tabs(page);
    const answer = label === 'Reject' ? other.reject() : other.approve(label === 'Approve' ? undefined : { for: 'session' });
    await Promise.all([
      answer.then(() => original.waitIdle()),
      deliverAfterClick(second, label, () => page.getByRole('button', { name: 'Deliver decision' }).click()),
    ]);
    await expect(page.locator('section')).toHaveCount(0);
    await expect(second.locator('output')).toHaveText(label);
  });
}

test('leaving the session while the decision propagates is not confirmation', async ({ page }) => {
  const { second, other } = await tabs(page);
  await Promise.all([
    expect(other.approve()).rejects.toThrow(/same session/),
    deliverAfterClick(second, 'Approve', () => page.getByRole('button', { name: 'Switch session' }).click()),
  ]);
});

test('a new approval remains visible even when its command is identical', async ({ page }) => {
  const { original, second, other } = await tabs(page);
  await Promise.all([
    other.approve(),
    deliverAfterClick(second, 'Approve', () => page.getByRole('button', { name: 'Next request' }).click()),
  ]);
  await expect(original.waitIdle()).rejects.toThrow('found a pending approval');
});

type Decision = 'Approve' | 'Approve for session' | 'Reject';
type CloseCase = 'overlap' | 'held' | 'replacement' | 'duplicate' | 'foreign';

const watchOriginal = `<script>
  const panel = document.querySelector('section');
  const turn = document.querySelector('[data-turn-id]');
  const buttons = Array.from(panel.querySelectorAll('button'));
  const removed = n => [panel, turn, ...buttons].some(el => n.contains(el));
  const visible = el => el.checkVisibility({ visibilityProperty: true }) && el.getClientRects().length > 0;
  const snapshot = () => JSON.stringify([
    turn.dataset.turnId, turn.innerText, panel.innerText, visible(panel),
    buttons.map(b => [b.innerText, b.disabled, b.getAttribute('aria-disabled'), visible(b)]),
  ]);
  const before = snapshot();
  const monitor = new MutationObserver(changes => {
    const lost = changes.some(r => Array.from(r.removedNodes).some(removed) ||
      (r.target === turn && r.attributeName === 'data-turn-id' && r.oldValue !== turn.dataset.turnId));
    if (lost || snapshot() !== before) {
      monitor.disconnect();
      console.debug('approval-card-changed');
    }
  });
  monitor.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeOldValue: true, characterData: true });
  if (visible(panel)) console.debug('approval-card-ready');
</script>`;

async function closeDuringApproval(page: Page, button: Decision, timing: CloseCase) {
  let ready = false;
  let changed = false;
  const notice = (message: ConsoleMessage) => {
    if (message.text() === 'approval-card-ready') ready = true;
    if (message.text() === 'approval-card-changed') changed = true;
  };
  const held = timing !== 'overlap';
  page.on('console', notice);
  const { second, other } = await tabs(page, pending('make build', 'turn-1', held), 'A', pending() + watchOriginal)
    .catch((error: unknown) => {
      page.off('console', notice);
      throw error;
    });
  let interfered = false;
  let settled = false;
  let requested = false;
  let reason: string | undefined;
  let interrupted = false;
  const invalidate = () => { interfered = true; };
  const closed = () => { interrupted = requested && !settled; };
  const close = (options?: { reason: string }) => {
    requested = true;
    reason = options?.reason;
    return page.close(options);
  };
  page.once('close', closed);
  second.once('close', invalidate);
  for (const tab of [page, second]) {
    tab.on('crash', invalidate);
    tab.on('framenavigated', invalidate);
  }
  try {
    const action = button === 'Reject' ? other.reject() : other.approve(button === 'Approve' ? undefined : { for: 'session' });
    const [answer, trigger] = await Promise.allSettled([
      action.finally(() => { settled = true; }),
      deliverAfterClick(second, button, async () => {
        if (timing === 'replacement') await page.getByRole('button', { name: 'Next request' }).click();
        if (timing === 'duplicate') await second.getByRole('button', { name: button, exact: true }).click();
        await close(timing === 'foreign' ? { reason: 'Unrelated channel closed' } : undefined);
        if (held) await second.getByRole('button', { name: 'Deliver decision' }).click();
      }),
    ]);
    if (trigger.status === 'rejected') throw trigger.reason;
    if (answer.status === 'fulfilled') throw new Error('The driver confirmed an approval after losing the original tab.');
    const error: unknown = answer.reason;
    if (!(error instanceof ApprovalCardWaitError) || !error.lostOriginal(page, second)) throw error;
    if (!ready || !interrupted || interfered || !page.isClosed() || second.isClosed()) throw error;
    const cause = error.cause;
    if (!(cause instanceof Error) || cause.name !== 'Error') throw error;
    const line = cause.message.split(/\r?\n/, 1)[0];
    if (line !== 'elementHandle.waitForElementState: Target page, context or browser has been closed' &&
        line !== 'elementHandle.waitForElementState: Element is not attached to the DOM' &&
        !(reason && line === `elementHandle.waitForElementState: ${reason}`)) throw error;

    const output = second.locator('output');
    const [count, text] = await Promise.all([output.getAttribute('data-clicks'), output.textContent()]);
    if (count === '2' && text === button.repeat(2) && !changed && !reason) return 'duplicate';
    if (count !== '1' || text !== button || (changed && reason)) throw error;
    if (changed) return 'replacement';
    return reason ? 'foreign' : 'interrupted';
  } finally {
    page.off('console', notice);
    page.off('close', closed);
    second.off('close', invalidate);
    for (const tab of [page, second]) {
      tab.off('crash', invalidate);
      tab.off('framenavigated', invalidate);
    }
  }
}

test('losing the original document is not a tab closure, even if the tab is closed later', async ({ page }) => {
  const { second, other } = await tabs(page, pending('make build', 'turn-1', true));
  const [answer, trigger] = await Promise.allSettled([
    other.approve(),
    deliverAfterClick(second, 'Approve', async () => {
      await page.goto('data:text/html,' + encodeURIComponent(pending()) + '#/sessions/A');
      await second.getByRole('button', { name: 'Deliver decision' }).click();
    }),
  ]);
  if (trigger.status === 'rejected') throw trigger.reason;
  if (answer.status === 'fulfilled') throw new Error('The driver confirmed an approval after losing the original document.');
  const error: unknown = answer.reason;
  if (!(error instanceof ApprovalCardWaitError)) throw error;
  expect(page.isClosed()).toBe(false);
  await page.close();
  expect(error.lostOriginal(page, second)).toBe(false);
});

for (const button of ['Approve', 'Approve for session', 'Reject'] as const) {
  for (const timing of ['overlap', 'held'] as const) {
    test(`${button} cannot confirm an approval when the original tab closes (${timing})`, async ({ page }) => {
      expect(await closeDuringApproval(page, button, timing)).toBe('interrupted');
    });
  }

  for (const fault of ['replacement', 'duplicate', 'foreign'] as const) {
    test(`${button} does not count ${fault} as a valid closure`, async ({ page }) => {
      expect(await closeDuringApproval(page, button, fault)).toBe(fault);
    });
  }
}

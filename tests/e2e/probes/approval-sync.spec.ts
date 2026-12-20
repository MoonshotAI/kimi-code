import { expect, test, type Page } from '@playwright/test';

import { RendererSurface } from '../surfaces/renderer';
import { SecondTab } from '../surfaces/second-tab';
import { observeApproval, watchDecision, watchOriginal } from './approval-observation';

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
        document.querySelector('output').textContent = event.target.textContent;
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

test('closing the original tab cannot confirm that its approval cleared', async ({ page }) => {
  const { second, other } = await tabs(page);
  await Promise.all([
    expect(other.approve()).rejects.toThrow(/closed/i),
    deliverAfterClick(second, 'Approve', () => page.close()),
  ]);
});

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

for (const button of ['Approve', 'Approve for session', 'Reject'] as const) {
  for (const timing of ['overlap', 'held', 'replacement', 'duplicate', 'foreign'] as const) {
    test(`${button} keeps the original closure assertion during ${timing}`, async ({ page }) => {
      const observation = observeApproval(page, button);
      try {
        const held = timing !== 'overlap';
        const { second, other } = await tabs(page, pending('make build', 'turn-1', held) + watchDecision, 'A', pending() + watchOriginal);
        const answer = observation.start(second, () =>
          button === 'Reject' ? other.reject() : other.approve(button === 'Approve' ? undefined : { for: 'session' }),
        );
        const [assertion, trigger] = await Promise.allSettled([
          expect(answer).rejects.toThrow(/closed/i),
          deliverAfterClick(second, button, async () => {
            if (timing === 'replacement') await page.getByRole('button', { name: 'Next request' }).click();
            if (timing === 'duplicate') await second.getByRole('button', { name: button, exact: true }).click();
            await observation.close(page, timing === 'foreign' ? { reason: 'Unrelated channel closed' } : undefined);
            if (held) await second.getByRole('button', { name: 'Deliver decision' }).click();
          }),
        ]);
        observation.finish(timing, assertion, trigger);
        if (assertion.status === 'rejected') throw assertion.reason;
        if (trigger.status === 'rejected') throw trigger.reason;
      } finally {
        observation.dispose();
      }
    });
  }
}

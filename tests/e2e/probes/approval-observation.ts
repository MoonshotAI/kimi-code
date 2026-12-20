import type { ConsoleMessage, Page } from '@playwright/test';

import { approvalInterruption } from '../surfaces/approval-interruption';

type Decision = 'Approve' | 'Approve for session' | 'Reject';
type Timing = 'overlap' | 'held' | 'replacement' | 'duplicate' | 'foreign';

export const watchOriginal = `<script>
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

export const watchDecision = `<script>
  document.querySelector('section').addEventListener('click', event => {
    const button = event.target;
    const fresh = document.querySelector('output').textContent === '';
    console.debug('approval-click:' + (fresh && event.isTrusted && button.tagName === 'BUTTON' ? button.textContent : 'other'));
  }, true);
</script>`;

type Evidence = {
  ready: boolean;
  changed: boolean;
  clicks: number;
  wrongButton: boolean;
  pendingOnClose: boolean;
  expectedRequest: boolean;
  clicksOnClose: number;
  interrupted: boolean;
  interference: boolean;
};

const historicalCause = 'elementHandle.waitForElementState: Element is not attached to the DOM';

function reason(cause: unknown) {
  if (!(cause instanceof Error) || cause.name !== 'Error') return 'other';
  const line = cause.message.split(/\r?\n/, 1)[0];
  if (line === 'elementHandle.waitForElementState: Target page, context or browser has been closed') return 'closed';
  return line === historicalCause ? 'detached' : 'other';
}

export function observeApproval(first: Page, button: Decision) {
  const facts: Evidence = {
    ready: false, changed: false, clicks: 0, wrongButton: false, pendingOnClose: false, expectedRequest: false, clicksOnClose: 0,
    interrupted: false, interference: false,
  };
  let other: Page | undefined;
  let settled = false;
  let requested = false;
  let closed = false;
  let error: unknown;
  const original = (message: ConsoleMessage) => {
    if (message.text() === 'approval-card-ready') facts.ready = true;
    if (message.text() === 'approval-card-changed') facts.changed = true;
  };
  const press = (message: ConsoleMessage) => {
    if (!message.text().startsWith('approval-click:')) return;
    facts.clicks++;
    if (message.text() !== 'approval-click:' + button) facts.wrongButton = true;
  };
  const interfere = () => { facts.interference = true; };
  const onClose = () => { facts.interrupted = requested && !settled; };
  first.on('console', original);

  return {
    start(second: Page, decide: () => Promise<void>) {
      other = second;
      second.on('console', press);
      first.on('close', onClose);
      second.on('close', interfere);
      for (const tab of [first, second]) {
        tab.on('crash', interfere);
        tab.on('framenavigated', interfere);
      }
      const action = decide();
      void action.then(() => { settled = true; }, (failure: unknown) => {
        settled = true;
        error = failure;
      });
      return action;
    },
    async close(target: Page, options?: Parameters<Page['close']>[0]) {
      facts.expectedRequest = target === first && options?.reason === undefined && !options?.runBeforeUnload;
      facts.pendingOnClose = !settled && !requested;
      facts.clicksOnClose = facts.clicks;
      requested = true;
      await target.close(options);
      closed = true;
    },
    finish(timing: Timing, assertion: PromiseSettledResult<void>, trigger: PromiseSettledResult<void>) {
      try {
        const failure = other && approvalInterruption(error, first, other);
        const cause = reason(failure?.cause);
        const witnessed = facts.expectedRequest && facts.ready && !facts.changed && facts.clicks === 1 && facts.clicksOnClose === 1 &&
          !facts.wrongButton && facts.pendingOnClose && facts.interrupted && !facts.interference &&
          trigger.status === 'fulfilled' && closed && first.isClosed() && other !== undefined && !other.isClosed();
        const owner = failure?.originalClosed === true && !failure.answeringClosed;
        const legacy = assertion.status === 'fulfilled' && trigger.status === 'fulfilled';
        const matches = (kind: ReturnType<typeof reason>) => witnessed && owner && kind !== 'other';
        console.log('[approval-shadow]', JSON.stringify({
          button, timing, legacy, candidate: matches(cause), cause, owner, closed,
          rejected: error !== undefined, trigger: trigger.status, ...facts,
          replayWithCurrentEvidence: matches(reason(new Error(historicalCause))),
        }));
      } catch {
        console.warn('[approval-shadow] unavailable');
      }
    },
    dispose() {
      first.off('console', original);
      first.off('close', onClose);
      if (!other) return;
      other.off('console', press);
      other.off('close', interfere);
      for (const tab of [first, other]) {
        tab.off('crash', interfere);
        tab.off('framenavigated', interfere);
      }
    },
  };
}

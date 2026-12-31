import type { Page } from '@playwright/test';

import { codingVisible, type View } from './coding-view';
import { syncClock } from './sampling';

type Action = { click: string } | { key: string };

export async function measureAction(page: Page, action: Action, target: View, perform: () => Promise<void>) {
  if (await page.evaluate(codingVisible, target)) throw new Error('Target already visible before input');
  const clock = await syncClock(page);
  const events = await page.evaluateHandle(trigger => {
    const received: number[] = [];
    const controller = new AbortController();
    const options = { capture: true, signal: controller.signal };
    let hidden = document.hidden;
    document.addEventListener('visibilitychange', () => { hidden ||= document.hidden; }, options);
    if ('click' in trigger) {
      document.addEventListener('click', event => {
        if (event.isTrusted && event.target instanceof Element && event.target.closest(trigger.click)) received.push(performance.now());
      }, options);
    } else {
      document.addEventListener('keydown', event => {
        if (event.isTrusted && event.key.toLowerCase() === trigger.key) received.push(performance.now());
      }, options);
    }
    return () => {
      controller.abort();
      return { received, hidden };
    };
  }, action);
  const start = performance.now();
  const [frame] = await Promise.all([page.waitForFunction(codingVisible, target), perform()]);
  const confirmed = performance.now();
  const shown = await frame.jsonValue();
  await frame.dispose();
  const { received, hidden } = await events.evaluate(stop => stop());
  await events.dispose();
  const end = await syncClock(page);
  const uncertainty = Math.max(clock.uncertainty, end.uncertainty, Math.abs(end.offset - clock.offset));
  if (hidden || received.length !== 1 || typeof shown !== 'number' || shown <= received[0]!) {
    throw new Error(`Expected one visible transition for ${JSON.stringify(action)}: ${JSON.stringify({ received, shown, hidden })}`);
  }
  const before = received[0]! + clock.offset - start;
  const after = confirmed - (shown + clock.offset);
  if (uncertainty > 25 || Math.min(before, after) < -uncertainty - 1) throw new Error('Unreliable browser clock alignment');
  return { received: received[0]!, shown, shownAt: shown + clock.offset, feedback: shown - received[0]!, before, after, uncertainty };
}

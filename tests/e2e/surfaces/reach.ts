/// <reference lib="dom" />
import { TIMEOUTS } from '@moonshot-ai/testkit/fixtures';
import type { ElementHandle, Locator } from '@playwright/test';

export const DRIVER_SCROLL = 'e2e-scroll';
const TRIES = 10;
const TRIAL_MS = TIMEOUTS.wait / 5;

async function bringIntoView(node: Node, { event, tries, center }: { readonly event: string; readonly tries: number; readonly center: boolean }): Promise<void> {
  const element = node instanceof Element ? node : node.parentElement;
  if (element === null) return;
  const nextFrame = (): Promise<void> => new Promise((resolve) => { requestAnimationFrame(() => { resolve(); }); });
  const offsets = (): string => {
    const tops: number[] = [];
    for (let area = element.parentElement; area !== null; area = area.parentElement) tops.push(area.scrollTop, area.scrollLeft);
    return tops.join();
  };
  for (let round = 0; round < tries; round += 1) {
    const before = offsets();
    if (center) element.scrollIntoView({ block: 'center', behavior: 'instant' });
    else (element as Element & { scrollIntoViewIfNeeded(center: boolean): void }).scrollIntoViewIfNeeded(true);
    if (offsets() === before) return;
    window.dispatchEvent(new Event(event));
    await nextFrame();
    await nextFrame();
  }
}

export async function reach<Target extends Locator | ElementHandle>(target: Target): Promise<Target> {
  if ('count' in target && (await target.count()) === 0) return target;
  const element: ElementHandle | null = 'count' in target ? await target.elementHandle({ timeout: TIMEOUTS.wait }).catch(() => null) : target;
  await element?.waitForElementState('stable', { timeout: TIMEOUTS.wait }).catch(() => undefined);
  await element?.evaluate(bringIntoView, { event: DRIVER_SCROLL, tries: TRIES, center: false }).catch(() => undefined);
  return target;
}

export async function press(target: ElementHandle): Promise<void> {
  const deadline = Date.now() + TIMEOUTS.wait;
  for (;;) {
    await reach(target);
    try {
      await target.click({ trial: true, scroll: 'none', timeout: TRIAL_MS });
      break;
    } catch (error) {
      if (Date.now() >= deadline || !(await target.evaluate((node) => node.isConnected).catch(() => false))) throw error;
      await target.evaluate(bringIntoView, { event: DRIVER_SCROLL, tries: TRIES, center: true }).catch(() => undefined);
    }
  }
  await target.click({ scroll: 'none', timeout: TIMEOUTS.wait });
}

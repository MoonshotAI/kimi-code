import { scheduler } from 'node:timers/promises';

import type { Page } from '@playwright/test';
import { expect } from 'vitest';

import { input } from './browser';

export const draft = 'Check the layout.';

export async function typeDraft(page: Page) {
  const start = performance.now();
  const keys = [];
  for (const [index, ch] of Array.from(draft).entries()) {
    const due = start + index * 92;
    const remaining = due - performance.now();
    if (remaining > 0) await scheduler.wait(remaining);
    const sent = performance.now();
    await page.keyboard.press(ch === ' ' ? 'Space' : ch);
    keys.push({ due, sent, done: performance.now() });
  }
  expect((await input(page).innerText()).trim()).toBe(draft);
  return keys;
}

export async function observe(page: Page, markers: string[] = []) {
  const samples = await Promise.all(Array.from({ length: 4 }, async () => {
    const before = performance.now();
    const now = await page.evaluate(() => performance.now());
    const after = performance.now();
    return { offset: (before + after) / 2 - now, uncertainty: (after - before) / 2 };
  }));
  const clock = samples.toSorted((a, b) => a.uncertainty - b.uncertainty)[0]!;
  const observer = await page.evaluateHandle(({ text, milestones }) => {
    const output: number[] = [];
    const times: number[] = [];
    const keys: number[] = [];
    const loads: number[] = [];
    const longTasks: number[] = [];
    let lastFrame = performance.now();
    let maxGap = 0;
    const tasks = PerformanceObserver.supportedEntryTypes.includes('longtask')
      ? new PerformanceObserver(list => { for (const event of list.getEntries()) longTasks.push(event.duration); })
      : undefined;
    tasks?.observe({ type: 'longtask' });
    const key = (event: KeyboardEvent) => {
      if (event.key.length === 1) keys.push(performance.now());
    };
    const loaded = (event: Event) => {
      const image = event.target;
      if (image instanceof HTMLImageElement && image.naturalWidth === 1936 && image.naturalHeight === 1048) loads.push(performance.now());
    };
    function frame() {
      const now = performance.now();
      maxGap = Math.max(maxGap, now - lastFrame);
      lastFrame = now;
      if (output.length < milestones.length) {
        const content = document.querySelector('.panes.chat-scroll')?.textContent ?? '';
        while (output.length < milestones.length && content.includes(milestones[output.length]!)) output.push(now);
      }
      const value = document.querySelector('[role="combobox"][aria-label="Message input"]')?.textContent ?? '';
      while (times.length < text.length && value.startsWith(text.slice(0, times.length + 1))) times.push(now);
      token = requestAnimationFrame(frame);
    }
    document.addEventListener('keydown', key, true);
    document.addEventListener('load', loaded, true);
    let token = requestAnimationFrame(frame);
    return () => {
      document.removeEventListener('keydown', key, true);
      document.removeEventListener('load', loaded, true);
      cancelAnimationFrame(token);
      tasks?.disconnect();
      return { times, output, keys, loads, maxGap, longestTask: tasks ? Math.max(0, ...longTasks) : null, visible: document.visibilityState };
    };
  }, { text: draft, milestones: markers });
  return async (strokes: Awaited<ReturnType<typeof typeDraft>>) => {
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    const snapshot = await observer.evaluate(stop => stop());
    await observer.dispose();
    expect(snapshot.visible).toBe('visible');
    expect(snapshot.keys).toHaveLength(draft.length);
    expect(snapshot.times).toHaveLength(draft.length);
    expect(snapshot.output).toHaveLength(markers.length);
    const keys = strokes.map(({ sent, due, done }, index) => {
      const frame = snapshot.times[index]! + clock.offset;
      return { sent, late: sent - due, roundTrip: done - sent, feedback: frame - sent, scheduled: frame - due };
    });
    return {
      keys, maxGap: snapshot.maxGap, longestTask: snapshot.longestTask, uncertainty: clock.uncertainty,
      output: snapshot.output.map(t => t + clock.offset),
      loads: snapshot.loads.map(t => t + clock.offset),
      worst: Math.max(...keys.map(k => k.feedback)),
    };
  };
}

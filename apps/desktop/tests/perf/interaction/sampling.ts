import { scheduler } from 'node:timers/promises';

import type { Page } from '@playwright/test';
import { expect } from 'vitest';

import { input } from './browser';
import { feedbackTimes } from './compare';

export const draft = 'Check the layout.';

export async function typeDraft(page: Page) {
  const start = performance.now();
  const pending = new AbortController();
  const strokes = Array.from(draft, async (ch, index) => {
    const due = start + index * 92;
    const remaining = due - performance.now();
    if (remaining > 0) await scheduler.wait(remaining, { signal: pending.signal });
    const sent = performance.now();
    await page.keyboard.press(ch === ' ' ? 'Space' : ch);
    return { due, sent, done: performance.now() };
  });
  const keys = await Promise.all(strokes).catch(async (error: unknown) => {
    pending.abort();
    await Promise.allSettled(strokes);
    throw error;
  });
  await expect.poll(async () => (await input(page).innerText()).trim()).toBe(draft);
  return keys;
}

export async function syncClock(page: Page) {
  const samples = [];
  for (let i = 0; i < 4; i++) {
    const before = performance.now();
    const now = await page.evaluate(() => performance.now());
    const after = performance.now();
    samples.push({ offset: (before + after) / 2 - now, uncertainty: (after - before) / 2 });
  }
  return samples.toSorted((a, b) => a.uncertainty - b.uncertainty)[0]!;
}

export async function observe(page: Page, markers: string[] = []) {
  const clock = await syncClock(page);
  const observer = await page.evaluateHandle(({ text, milestones }) => {
    const output: number[] = [];
    const times: number[] = [];
    const keys: number[] = [];
    const loads: number[] = [];
    const longTasks: number[] = [];
    const started = performance.now();
    let hidden = document.hidden;
    const changed = () => { hidden ||= document.hidden; };
    document.addEventListener('visibilitychange', changed);
    let lastFrame = performance.now();
    let maxGap = 0;
    const tasks = PerformanceObserver.supportedEntryTypes.includes('longtask')
      ? new PerformanceObserver(list => { for (const event of list.getEntries()) if (event.startTime >= started) longTasks.push(event.duration); })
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
      document.removeEventListener('visibilitychange', changed);
      document.removeEventListener('keydown', key, true);
      document.removeEventListener('load', loaded, true);
      cancelAnimationFrame(token);
      tasks?.disconnect();
      return { times, output, keys, loads, hidden, maxGap, longestTask: tasks ? Math.max(0, ...longTasks) : null, visible: document.visibilityState };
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
    expect(snapshot.hidden).toBe(false);
    const end = await syncClock(page);
    const uncertainty = Math.max(clock.uncertainty, end.uncertainty, Math.abs(clock.offset - end.offset));
    const timing = feedbackTimes(strokes, snapshot.keys.map(t => t + clock.offset), snapshot.times.map(t => t + clock.offset), uncertainty);
    return {
      ...timing, maxGap: snapshot.maxGap, longestTask: snapshot.longestTask, uncertainty,
      output: snapshot.output.map(t => t + clock.offset),
      loads: snapshot.loads.map(t => t + clock.offset),
    };
  };
}

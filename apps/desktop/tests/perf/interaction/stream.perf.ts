import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { edit, held, paced, say, unitsOf } from '@moonshot-ai/testkit/model';
import type { Page } from '@playwright/test';
import { expect, it } from 'vitest';

import { input, waitForFeedback, withRenderer } from './browser';
import { seed, withSession, type Session } from './fixture';
import { paired } from './paired';
import { draft, observe, typeDraft } from './sampling';

const interrupt = (page: Page) => page.getByRole('button', { name: /^(?:Interrupt|Press Esc again to interrupt)$/ });

async function submit(page: Page, text: string) {
  await input(page).click();
  await page.keyboard.insertText(text);
  const start = performance.now();
  await page.keyboard.press('Enter');
  return start;
}

async function stream(page: Page, { model, emitted }: Session) {
  const markers = Array.from({ length: 12 }, (_, i) => `Checkpoint ${100 + i}`);
  const chunks = markers.flatMap(marker => [
    `\n\n### ${marker}\n\n`,
    ...Array.from({ length: 9 }, (_, i) => `- Review module ${i + 1} and verify the keyboard shortcuts.\n`),
  ]);
  const before = model.requests('main').length;
  model.script(paced(40, say(chunks)));
  const prompt = 'Write a review checklist.';
  const finish = await observe(page, [prompt, ...markers]);
  const start = await submit(page, prompt);
  await page.getByText(markers[0]!, { exact: false }).first().waitFor();
  await input(page).click();
  const keys = await typeDraft(page);
  await page.getByText(markers.at(-1)!, { exact: false }).first().waitFor();
  await interrupt(page).waitFor({ state: 'hidden' });
  const sample = await finish(keys);
  const sent = sample.output[0]! - start;
  const shown = sample.output.slice(1);
  const first = shown[0]! - start;
  const requests = model.requests('main').slice(before);
  expect(requests).toHaveLength(1);
  const request = requests[0]!;
  expect(request.state).toBe('finished');
  const stamps = emitted.get(request.index)!;
  expect(stamps).toHaveLength(chunks.length);
  const overlap = shown.filter(t => t > keys[0]!.sent && t < keys.at(-1)!.done).length;
  expect(overlap).toBeGreaterThan(0);
  const delays = shown.map((t, i) => t - stamps[i * 10]!);
  expect(delays.every(t => Number.isFinite(t) && t >= -sample.uncertainty)).toBe(true);
  return {
    durations: { sent, first, dispatch: request.receivedAt - start, feedback: sample.worst, output: Math.max(...delays) },
    details: { ...sample, overlap, delays, stamps },
  };
}

async function stop(page: Page, { model, home, server }: Session, id: string) {
  const path = join(home.workspace, 'notes.txt');
  await writeFile(path, 'draft\n');
  const step = edit({ path: 'notes.txt', old_string: 'draft', new_string: 'done' }, { text: 'Preparing notes.' });
  const before = model.requests('main').length;
  model.script(held('editing', step, unitsOf(step)), say('Ready for another review.'));
  const gate = model.hold('editing');
  const sent = performance.now();
  await page.keyboard.press('Enter');
  const request = await gate.reached();
  expect(request.userTextsSinceReply.at(-1)).toBe(draft);
  await page.getByText('Preparing notes.', { exact: false }).last().waitFor();
  const click = performance.now();
  let ready: number;
  try {
    await interrupt(page).click();
    await waitForFeedback(page.getByText('Manually stopped', { exact: true }).last());
    await waitForFeedback(interrupt(page), 'hidden');
    ready = performance.now();
    await expect.poll(() => request.state).toBe('aborted');
  } finally {
    gate.release();
  }
  await submit(page, 'Are you ready?');
  await page.getByText('Ready for another review.', { exact: true }).last().waitFor();
  expect((await server.waitIdle(id)).last_turn_outcome).toBe('completed');
  const requests = model.requests('main').slice(before);
  expect(requests.map(item => item.state)).toEqual(['aborted', 'finished']);
  expect(requests[1]!.userTextsSinceReply.at(-1)).toBe('Are you ready?');
  expect(await readFile(path, 'utf8')).toBe('draft\n');
  return { stop: ready - click, abort: request.settledAt! - click, resume: requests[1]!.receivedAt - ready, draft_dispatch: request.receivedAt - sent };
}

it('keeps up with streamed text, accepts typing and stops before a pending edit', async () => {
  await paired('stream', {
    sent: { extraMs: 200, ratio: 1.5 },
    first: { extraMs: 300, ratio: 1.5 },
    ready: { extraMs: 500, ratio: 1.4 },
    dispatch: { extraMs: 200, ratio: 1.5 },
    feedback: { extraMs: 150, ratio: 1.5 },
    output: { extraMs: 250, ratio: 1.5 },
    stop: { extraMs: 250, ratio: 1.5 },
    abort: { extraMs: 250, ratio: 1.5 },
    draft_dispatch: { extraMs: 200, ratio: 1.5 },
    resume: { extraMs: 250, ratio: 1.5 },
  }, entry => withSession(entry, async session => {
    const id = await seed(session, 'Get started', 'Ready for review.');
    const start = performance.now();
    return withRenderer(session, async page => {
      await waitForFeedback(page.getByText('Ready for review.', { exact: true }).first());
      const ready = performance.now() - start;
      const sample = await stream(page, session);
      const stopped = await stop(page, session, id);
      return { ...sample, durations: { ...sample.durations, ...stopped, ready } };
    });
  }));
});

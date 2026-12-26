import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { agent, bash, batch, held, paced, say, unitsOf } from '@moonshot-ai/testkit/model';
import type { Page } from '@playwright/test';
import { expect, it } from 'vitest';

import { input, waitForFeedback, withRenderer } from './browser';
import { seed, withSession, type Session } from './fixture';
import { paired } from './paired';
import { draft, observe, typeDraft } from './sampling';

async function start(session: Session, page: Page, text: string) {
  await page.getByText('Begin the audit.', { exact: true }).first().waitFor();
  await input(page).click();
  await page.keyboard.insertText(text);
  await page.keyboard.press('Enter');
  await session.model.waitForRequest(r => r.lane === 'main' && r.userTextsSinceReply.at(-1) === text);
}

async function finish({ model, server }: Session, page: Page, id: string) {
  const before = model.requests('main').length;
  expect((await input(page).innerText()).trim()).toBe(draft);
  model.script(say('Draft received.'));
  await input(page).press('Enter');
  await page.getByText('Draft received.', { exact: true }).last().waitFor();
  expect((await server.waitIdle(id)).last_turn_outcome).toBe('completed');
  const sent = model.requests('main').slice(before);
  expect(sent).toHaveLength(1);
  expect(sent[0]!.userTextsSinceReply.at(-1)).toBe(draft);
}

const limits = { feedback: { extraMs: 150, ratio: 1.5 }, panel: { extraMs: 300, ratio: 1.5 } };

it('keeps the draft responsive while two background agents write their reviews', async () => {
  await paired('agents', limits, entry => withSession(entry, async session => {
    const { model, server } = session;
    const id = await seed(session, 'Review files', 'Begin the audit.');
    const first = { prompt: 'Check the layout', description: 'Layout review', run_in_background: true };
    const second = { prompt: 'Check shortcuts', description: 'Key review', run_in_background: true };
    model.script(batch(agent(first), agent(second)), say('Two reviewers started.'), say('Layout checked.'), say('Shortcuts checked.'));
    const lanes = [first, second].map(task => {
      const reply = say(Array.from({ length: 80 }, (_, j) => `Component ${j}: ${task.description} complete.\n`));
      return model.scriptFor(task.prompt, held(task.description, paced(60, reply), unitsOf(reply)));
    });
    return withRenderer(session, async page => {
      await start(session, page, 'Review the project with two helpers.');
      await page.getByText('Two reviewers started.', { exact: true }).first().waitFor();
      const gates = [model.hold(first.description), model.hold(second.description)];
      const pill = page.getByRole('button', { name: /^Background Agent\b/ }).first();
      const clicked = performance.now();
      await pill.click();
      for (const task of [first, second]) await waitForFeedback(page.getByRole('button', { name: task.description, exact: true }));
      const panel = performance.now() - clicked;
      await pill.click();
      await input(page).click();
      const read = await observe(page);
      await expect.poll(() => lanes.every(lane => lane.requests()[0]?.state === 'streaming')).toBe(true);
      const strokes = await typeDraft(page);
      const sample = await read(strokes);
      expect(lanes.map(lane => lane.requests()[0]?.state)).toEqual(['streaming', 'streaming']);
      await Promise.all(gates.map(gate => gate.reached()));
      gates[0]!.release();
      await page.getByText('Layout checked.', { exact: true }).last().waitFor();
      gates[1]!.release();
      await page.getByText('Shortcuts checked.', { exact: true }).last().waitFor();
      await server.waitIdle(id);
      await finish(session, page, id);
      return { durations: { feedback: sample.worst, panel }, details: sample };
    });
  }));
});

it('keeps typing responsive while a background command fills its output panel', async () => {
  await paired('output', limits, entry => withSession(entry, async session => {
    const { home, server, model } = session;
    const id = await seed(session, 'Review tests', 'Begin the audit.');
    const description = 'Build output';
    const command = [
      "printf 'Build %s\\n' starting",
      'until test -e begin; do sleep 0.1; done',
      'for i in {1..60}; do for j in {1..12}; do printf "passed module-%s check-%s\\n" "$i" "$j"; done; sleep 0.05; done',
      "printf 'Build %s\\n' complete",
    ].join('; ');
    model.script(bash({ command, description }), say('Building in background.'), say('Build finished.'));
    return withRenderer(session, async page => {
      await start(session, page, 'Run the build.');
      await page.getByRole('button', { name: 'Approve', exact: true }).click();
      await page.getByRole('button', { name: 'To background', exact: true }).click();
      await page.getByText('Building in background.', { exact: true }).last().waitFor();
      const clicked = performance.now();
      await page.getByRole('button', { name: /^(?:Bash|Background tasks)\b/ }).first().click();
      const task = page.getByRole('button', { name: description, exact: true }).last();
      await waitForFeedback(task);
      await task.click();
      const detail = page.getByRole('complementary', { name: 'Detail panel' });
      await waitForFeedback(detail.getByText('Build starting', { exact: false }).first());
      const panel = performance.now() - clicked;
      await input(page).click();
      const read = await observe(page);
      await writeFile(join(home.workspace, 'begin'), '');
      await detail.getByText('passed module-1 check-1', { exact: false }).first().waitFor();
      const strokes = await typeDraft(page);
      const sample = await read(strokes);
      expect(await detail.getByText('Build complete', { exact: false }).isVisible()).toBe(false);
      await detail.getByText('passed module-60 check-12', { exact: false }).first().waitFor();
      await detail.getByText('Build complete', { exact: false }).first().waitFor();
      await page.getByText('Build finished.', { exact: true }).last().waitFor();
      await server.waitIdle(id);
      await finish(session, page, id);
      return { durations: { feedback: sample.worst, panel }, details: sample };
    });
  }));
});

it('interrupts a running build without losing its earlier output or blocking the next question', async () => {
  await paired('command', {
    stop: { extraMs: 300, ratio: 1.5 },
    resume: { extraMs: 300, ratio: 1.5 },
  }, entry => withSession(entry, async session => {
    const { model, server } = session;
    const id = await seed(session, 'Review build', 'Begin the audit.');
    model.script(bash({ command: "printf 'worker-%s\\n' online; sleep 60", description: 'Launch worker' }), say('The worker started.'));
    return withRenderer(session, async page => {
      await start(session, page, 'Check the running worker.');
      await page.getByRole('button', { name: 'Approve', exact: true }).click();
      await page.getByText('worker-online', { exact: false }).first().waitFor();
      const click = performance.now();
      await page.getByRole('button', { name: /^Interrupt$/ }).click();
      await waitForFeedback(page.getByText('Manually stopped', { exact: true }).last());
      const ready = performance.now();
      await input(page).click();
      await page.keyboard.insertText('What did it print?');
      await page.keyboard.press('Enter');
      await page.getByText('The worker started.', { exact: true }).last().waitFor();
      expect((await server.waitIdle(id)).last_turn_outcome).toBe('completed');
      const requests = model.requests('main');
      expect(requests).toHaveLength(3);
      const next = requests.at(-1)!;
      expect(next.userTextsSinceReply.at(-1)).toBe('What did it print?');
      expect(next.texts('tool').join('\\n')).toContain('worker-online');
      return { durations: { stop: ready - click, resume: next.receivedAt - ready } };
    });
  }));
});

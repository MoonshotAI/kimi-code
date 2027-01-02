import { paced, say, think } from '@moonshot-ai/testkit/model';
import type { Page } from '@playwright/test';
import { expect, it } from 'vitest';

import { input, switchTo, waitForFeedback } from './browser';
import { codingVisible } from './coding-view';
import { beforeAnswering, holdConversation, lastLine } from './conversation';
import { openDraft } from './draft';
import { withWorkload, type Workload } from './fixture';
import { embeddedServer, keepData, withPackagedApp } from './packaged';
import { paired } from './paired';
import { extraPauses, pageThrough } from './paging';
import { observe, typeDraft } from './sampling';

const short = 'Ready for changes.';

/** Asks in a new conversation, then types the next prompt while the model thinks and answers. */
async function ask(page: Page, { model }: Workload) {
  const { begin, ready } = await openDraft(page, lastLine);
  const prompt = 'Write a review checklist.';
  const markers = Array.from({ length: 8 }, (_, i) => `Checkpoint ${100 + i}`);
  const thinking = beforeAnswering.match(/[\S\s]{1,40}/g)!;
  model.script(paced(60, think(thinking, say(markers.map(marker => `\n\n### ${marker}\n\n${'- Review the module and verify the keyboard shortcuts.\n'.repeat(9)}`)))));
  await page.keyboard.insertText(prompt);
  await waitForFeedback(page.getByRole('button', { name: 'Send ↵', exact: true, disabled: false }));
  const start = performance.now();
  await page.keyboard.press('Enter');
  await page.waitForFunction(codingVisible, { prompt });
  const sent = performance.now() - start;
  await input(page).click();
  const finish = await observe(page, markers);
  const keys = await typeDraft(page);
  await page.getByText(markers.at(-1)!, { exact: false }).first().waitFor();
  const sample = await finish(keys);
  const request = model.requests('main').at(-1)!;
  return { fresh: ready - begin, sent, dispatch: request.receivedAt - start, feedback: sample.worst };
}

it('opens, reads, switches and asks in the installed app of two versions', async () => {
  await withWorkload('', async workload => {
    const { home, model } = workload;
    const reference = process.env['PERF_REFERENCE_ENTRY'] || process.env['PERF_CANDIDATE_ENTRY'];
    if (!reference) throw new Error('Set PERF_REFERENCE_ENTRY and PERF_CANDIDATE_ENTRY to installed apps');
    const ids = { long: '', small: '' };
    // The older version writes the conversations, as it did for users who update.
    await withPackagedApp(reference, workload, 'profile-seed', async packaged => {
      const server = await embeddedServer(packaged, home.workspace);
      ids.small = (await server.createSession({ title: 'Next steps' })).id;
      model.script(say(short));
      await server.prompt(ids.small, 'What is next?');
      await server.waitIdle(ids.small);
      ids.long = (await server.createSession({ title: 'Review exports' })).id;
      expect(await holdConversation(server, model, home.workspace, ids.long)).toBeGreaterThan(750_000);
      await switchTo(packaged.page, ids.long, lastLine);
    });
    const restore = await keepData(workload);
    const warm = new Set<string>();
    const visit = async (entry: string, side: string) => {
      await restore();
      return withPackagedApp(entry, workload, `profile-${side}`, async ({ app, page, started }) => {
        await page.getByText('Next steps', { exact: true }).first().waitFor();
        const start = performance.now() - started;
        const small = await switchTo(page, ids.small, short);
        const open = await switchTo(page, ids.long, lastLine);
        const paging = await pageThrough(page);
        const asked = await ask(page, workload);
        const version = await app.evaluate(({ app: main }) => main.getVersion());
        return {
          durations: { start, switch: small, open, page: paging.work, ...asked },
          counters: { long_pauses: paging.pauses },
          details: { paging },
          version,
        };
      });
    };
    await paired('packaged', {
      start: { extraMs: 1500, ratio: 1.5 },
      switch: { extraMs: 300, ratio: 1.5 },
      open: { extraMs: 350, ratio: 1.5 },
      page: { extraMs: 150, ratio: 1.5 },
      fresh: { extraMs: 300, ratio: 1.5 },
      sent: { extraMs: 200, ratio: 1.5 },
      dispatch: { extraMs: 200, ratio: 1.5 },
      feedback: { extraMs: 150, ratio: 1.5 },
    }, async (entry, side) => {
      if (!warm.has(side)) {
        await visit(entry, side);
        warm.add(side);
      }
      return visit(entry, side);
    }, { long_pauses: extraPauses });
  });
});

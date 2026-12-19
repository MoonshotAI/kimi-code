import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { say } from '@moonshot-ai/testkit/model';
import { expect, it } from 'vitest';

import { input, withWeb } from './browser';
import { compare, orders } from './compare';
import { current, seed, withSession } from './fixture';
import { imageCount, lastLine, review, screenshots } from './images';
import { draft, observe, typeDraft } from './sampling';

async function measure(entry: string, files: Buffer[]) {
  return withSession(entry, async session => {
    const { server, model } = session;
    const id = await review(session, files);
    await seed(session, 'Check project', 'Welcome note.');
    await server.restart();
    return withWeb(session, async page => {
      const welcome = page.getByText('Welcome note.', { exact: true }).first();
      if (!(await welcome.isVisible())) await page.getByText('Check project', { exact: true }).first().click();
      await welcome.waitFor();
      const row = page.locator(`[data-session-id="${id}"] .t`);
      await row.waitFor();
      const pos = await input(page).boundingBox();
      if (!pos) throw new Error('No composer on the warm page');
      const reads: number[] = [];
      page.on('response', res => { if (res.url().includes('/fs:read') && res.ok()) reads.push(performance.now()); });
      const finish = await observe(page);
      const open = performance.now();
      await row.click();
      await page.waitForURL(url => url.pathname.includes(id) || url.hash.includes(id));
      await page.mouse.click(pos.x + 24, pos.y + pos.height / 2);
      const keys = await typeDraft(page);
      await page.waitForFunction(count => Array.from(document.querySelectorAll('.panes img'))
        .filter(img => img instanceof HTMLImageElement && img.complete && img.naturalWidth === 1936).length === count, imageCount);
      const sample = await finish(keys);
      expect(sample.loads).toHaveLength(imageCount);
      expect(reads).toHaveLength(imageCount);
      await page.getByText(lastLine, { exact: false }).first().waitFor();
      const before = model.requests('main').length;
      model.script(say('All titles verified.'));
      await page.keyboard.press('Enter');
      await page.getByText('All titles verified.', { exact: true }).last().waitFor();
      expect((await server.waitIdle(id)).last_turn_outcome).toBe('completed');
      const requests = model.requests('main').slice(before);
      expect(requests).toHaveLength(1);
      expect(requests[0]!.texts('user').filter(value => value.includes(draft))).toHaveLength(1);
      expect(requests[0]!.texts('assistant').some(value => value.includes(lastLine))).toBe(true);
      expect(await server.turns(id)).toHaveLength(2);
      const overlap = sample.keys.filter(key => key.sent + key.feedback >= reads[0]! && key.sent < sample.loads.at(-1)!).length;
      return { ...sample, overlap, first: sample.keys[0]!.sent + sample.keys[0]!.feedback - open };
    });
  });
}

it('shows the draft while a conversation loads seven screenshots and sends it once', async () => {
  const reference = process.env['PERF_REFERENCE_ENTRY'] ?? current;
  const candidate = process.env['PERF_CANDIDATE_ENTRY'] ?? current;
  const entries = { reference, candidate };
  const files = screenshots(true);
  const dir = process.env['PERF_SAMPLES_DIR'];
  if (dir) await mkdir(dir, { recursive: true });
  const pairs = [];
  for (const sides of orders) {
    const pair = { reference: 0, candidate: 0 };
    for (const side of sides) {
      const sample = await measure(entries[side], files);
      if (dir) await writeFile(join(dir, `history-${pairs.length}-${side}.json`), JSON.stringify(sample));
      process.stdout.write(`history ${side} overlap=${sample.overlap} first=${sample.first} worst=${sample.worst} frame=${sample.maxGap}\n`);
      pair[side] = sample.worst;
    }
    pairs.push(pair);
  }
  const result = compare(pairs, { extraMs: 150, ratio: 1.5 });
  process.stdout.write(`paired ${JSON.stringify(result)}\n`);
  if (dir) await writeFile(join(dir, 'history.json'), JSON.stringify({ pairs, result }));
});

import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { httpError, read, requestCost, say, withUsage, type ModelRequest } from '@moonshot-ai/testkit/model';
import { expect, test as base } from 'vitest';

import { scenarioFixtures, type ScenarioFixtures } from './support/scenario';

const test = base.extend<ScenarioFixtures>(scenarioFixtures());

const ROUNDS = 11;
const REFUSED_BEFORE = 6;
const RESTARTED_AFTER = 7;
const NEARLY_FULL = { input: 900_000, cacheRead: 0, output: 5 };

const ledger = (batch: number, lines: number) =>
  Array.from({ length: lines }, (_, line) => `batch ${batch} item ${line}: ${(batch * 7919 + line * 104_729) % 100_000} units checked at the north gate`).join('\n');

// Ten of these are more than a compaction keeps word for word, so the middle ones live on only in the summary.
const requirement = (round: number) => `Rule ${round}: call batch ${round} lot-${round * 37}.\n${ledger(round, 120)}`;
const rounds = Array.from({ length: ROUNDS }, (_, index) => index + 1);
const rulesIn = (request: ModelRequest) => rounds.filter((round) => request.texts('user').includes(requirement(round)));
const summary = (compaction: number) => `Summary ${compaction} of the ledger.`;
const summariesIn = (request: ModelRequest) => request.view.messages.flatMap(({ text }) => [...text.matchAll(/Summary (\d+) of the ledger\./g)].map(([, number]) => Number(number)));

test('loses no requirement and does not grow over ten compactions with a refusal and a restart in between', { timeout: 60_000 }, async ({ kap, model }) => {
  for (const round of rounds) await writeFile(join(kap.home.workspace, `batch-${round}.txt`), ledger(100 + round, 300));
  const { id } = await kap.createSession();
  const outcome = async () => (await kap.turns(id)).at(-1)?.['outcome'];
  const outcomes: unknown[] = [];

  for (const round of rounds) {
    if (round === REFUSED_BEFORE) {
      model.lane('compaction').script(httpError(400, { message: 'Invalid request Error' }));
      await kap.prompt(id, requirement(round));
      await kap.waitIdle(id);
      outcomes.push(await outcome());
    }
    if (round > 1) model.lane('compaction').script(say(summary(round - 1)));
    model.script(read(`batch-${round}.txt`), withUsage(NEARLY_FULL, say(`Batch ${round} is checked.`)));
    await kap.prompt(id, round === REFUSED_BEFORE ? 'Try again.' : requirement(round));
    await kap.waitIdle(id);
    outcomes.push(await outcome());
    if (round === RESTARTED_AFTER) await kap.restart();
  }

  expect(outcomes, 'only the turn whose compaction was refused fails').toEqual(rounds.flatMap((round) => (round === REFUSED_BEFORE ? ['failed', 'completed'] : ['completed'])));
  const compactions = model.requests('compaction').filter(({ state }) => state === 'finished');
  expect(compactions).toHaveLength(ROUNDS - 1);
  const resumed = compactions.map(({ index }) => model.requests('main').find((request) => request.index > index)!);
  for (const [index, request] of resumed.entries()) {
    const round = index + 2;
    expect(summariesIn(request), `round ${round} carries only the newest summary`).toEqual([index + 1]);
    expect(summariesIn(compactions[index]!), `compaction ${index + 1} builds on the summary before it`).toEqual(index === 0 ? [] : [index]);
    expect(rulesIn(request), `round ${round} keeps the first and the newest rule`).toEqual(expect.arrayContaining([1, round]));
    const before = index === 0 ? [1] : rulesIn(resumed[index - 1]!);
    expect(rulesIn(compactions[index]!), `compaction ${index + 1} reads every rule before one is left out`).toEqual(before);
  }
  expect(rulesIn(resumed.at(-1)!).length, 'some rules are left to the summary').toBeLessThan(ROUNDS);
  expect(resumed.at(-1)!.texts('user').filter((text) => text.includes('omitted here during compaction')), 'one note about what was left out').toHaveLength(1);
  const sizes = resumed.map((request) => requestCost(request).messageBytes);
  expect(sizes.at(-1)!, `sizes after each compaction: ${sizes.join(', ')}`).toBeLessThan(sizes[6]! * 1.05);
});

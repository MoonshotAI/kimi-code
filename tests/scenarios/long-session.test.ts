import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { LONG_SESSION_NOTES, longSessionNotes, longSessionTurn, runTurns } from '@moonshot-ai/testkit/kap';
import { expect, test as base } from 'vitest';

import { scenarioFixtures, type ScenarioFixtures } from './support/scenario';

const test = base.extend<ScenarioFixtures>(scenarioFixtures());

test('runs reading turns one after another in a session and times when each reached the model', async ({ kap, model }) => {
  await writeFile(join(kap.home.workspace, LONG_SESSION_NOTES), longSessionNotes());
  const { id } = await kap.createSession();

  const timings = await runTurns(kap, model, { sessionId: id, from: 1, to: 3 });

  expect(timings.map(({ turn, requests }) => ({ turn, requests }))).toEqual([1, 2, 3].map((turn) => ({ turn, requests: 2 })));
  for (const { requestMs, turnMs } of timings) {
    expect(requestMs).toBeGreaterThan(0);
    expect(turnMs).toBeGreaterThan(requestMs);
  }
  const requests = model.requests('main');
  expect(requests.map((request) => request.userTextsSinceReply)).toEqual([1, 2, 3].flatMap((turn) => [[longSessionTurn(turn).prompt], []]));
  expect(requests[1]?.texts('tool').join('\n')).toContain(longSessionNotes().trim().split('\n').at(-1));
  expect(requests.map((request) => request.receivedAt)).toEqual(requests.map((request) => request.receivedAt).toSorted((a, b) => a - b));
  await expect(kap.turns(id)).resolves.toHaveLength(3);
});

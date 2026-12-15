import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { read, reply, say } from '@moonshot-ai/testkit/model';
import { expect, test as base } from 'vitest';

import { scenarioFixtures, type ScenarioFixtures } from './support/scenario';

const test = base.extend<ScenarioFixtures>(scenarioFixtures({
  config: {
    models: { testkit: { provider: 'testkit', model: 'testkit-model', maxContextSize: 40_000 } },
    loopControl: { compaction_trigger_ratio: 0.7 },
  },
}));

const logLines = (count: number): string =>
  Array.from({ length: count }, (_, index) => `line ${index} ${'x'.repeat(30)}`).join('\n');

test('applies an automatic compaction that starts below the block ratio after tool continuations consume results', async ({ kap, model }) => {
  await writeFile(join(kap.home.workspace, 'a.log'), logLines(850));
  await writeFile(join(kap.home.workspace, 'b.log'), logLines(500));
  await writeFile(join(kap.home.workspace, 'c.log'), logLines(10));
  model.lane('compaction').script(say('Summary: all three logs were read.'));
  model.script(
    read('a.log'),
    say('Read the first log.'),
    read('b.log'),
    reply(say('Read the second log.'), read('c.log')),
    say('All three logs were read.'),
    say('Follow-up after compaction.'),
  );
  const session = await kap.createSession();

  await kap.prompt(session.id, 'Read a.log.');
  await kap.waitIdle(session.id);
  await kap.prompt(session.id, 'Read b.log and c.log.');
  await kap.waitIdle(session.id);
  await kap.prompt(session.id, 'Follow up after compaction.');
  await kap.waitIdle(session.id);

  const turns = await kap.turns(session.id);
  expect(turns.map((turn) => turn['outcome'])).toEqual(['completed', 'completed', 'completed', 'completed']);
  expect(turns[2]?.items).toContainEqual(expect.objectContaining({ type: 'system', kind: 'compaction' }));
  const compaction = model.requests('compaction');
  expect(compaction).toHaveLength(1);
  const beforeCompaction = model.requests('main').filter((request) => request.index < compaction[0]!.index);
  expect(beforeCompaction.some((request) => request.texts('tool').some((text) => text.includes('line 499')))).toBe(true);
  const afterCompaction = model.requests('main').filter((request) => request.index > compaction[0]!.index);
  expect(afterCompaction).toHaveLength(1);
  const texts = afterCompaction[0]!.view.messages.map((message) => message.text);
  expect(texts).toEqual(expect.arrayContaining([expect.stringContaining('Summary: all three logs were read.')]));
  expect(texts.some((text) => text.includes('line 849'))).toBe(false);
});

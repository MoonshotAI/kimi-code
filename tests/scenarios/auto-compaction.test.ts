import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { read, reply, say } from '@moonshot-ai/testkit/model';
import { describe, expect, test as base } from 'vitest';

import { scenarioFixtures, type ScenarioFixtures, type ScenarioOptions } from './support/scenario';

const MODEL_CONFIG = {
  models: { testkit: { provider: 'testkit', model: 'testkit-model', maxContextSize: 40_000 } },
} as const;

const test = base.extend<ScenarioFixtures>(scenarioFixtures({
  config: {
    ...MODEL_CONFIG,
    loopControl: { compaction_trigger_ratio: 0.7 },
  },
}));

const logLines = (count: number): string =>
  Array.from({ length: count }, (_, index) => `line ${index} ${'x'.repeat(30)}`).join('\n');

async function expectCompactionBelowBlockRatio({ kap, model }: Pick<ScenarioFixtures, 'kap' | 'model'>) {
  await writeFile(join(kap.home.workspace, 'a.log'), logLines(850));
  await writeFile(join(kap.home.workspace, 'b.log'), logLines(500));
  await writeFile(join(kap.home.workspace, 'c.log'), logLines(10));
  model.lane('compaction').script(say('Summary: all three logs were read.'));
  model.script(
    read({ path: 'a.log', max_chars: 100_000 }),
    say('Read the first log.'),
    read('b.log'),
    reply(say('Read the second log.'), read('c.log')),
    say('All three logs were read.'),
  );
  const session = await kap.createSession();

  await kap.prompt(session.id, 'Read a.log.');
  await kap.waitIdle(session.id);
  await kap.prompt(session.id, 'Read b.log and c.log.');
  await kap.waitIdle(session.id);

  const turns = await kap.turns(session.id);
  expect(turns.map((turn) => turn['outcome'])).toEqual(['completed', 'completed']);
  expect(turns[1]?.items).toContainEqual(expect.objectContaining({ type: 'system', kind: 'compaction' }));
  const compaction = model.requests('compaction');
  expect(compaction).toHaveLength(1);
  const afterCompaction = model.requests('main').filter((request) => request.index > compaction[0]!.index);
  expect(afterCompaction).toHaveLength(1);
  const texts = afterCompaction[0]!.view.messages.map((message) => message.text);
  expect(texts).toEqual(expect.arrayContaining([expect.stringContaining('Summary: all three logs were read.')]));
  expect(texts.some((text) => text.includes('line 849'))).toBe(false);
}

test('applies an automatic compaction that starts below the block ratio before the next step', async ({ kap, model }) => {
  await expectCompactionBelowBlockRatio({ kap, model });
});

const ENV_CASES: readonly { name: string; options: ScenarioOptions }[] = [
  {
    name: 'with KIMI_LOOP_COMPACTION_TRIGGER_RATIO=0.7 overriding config 0.9',
    options: {
      config: { ...MODEL_CONFIG, loopControl: { compaction_trigger_ratio: 0.9 } },
      env: { KIMI_LOOP_COMPACTION_TRIGGER_RATIO: '0.7' },
    },
  },
  {
    name: 'with out-of-range KIMI_LOOP_COMPACTION_TRIGGER_RATIO=1 falling back to config 0.7',
    options: {
      config: { ...MODEL_CONFIG, loopControl: { compaction_trigger_ratio: 0.7 } },
      env: { KIMI_LOOP_COMPACTION_TRIGGER_RATIO: '1' },
    },
  },
];

describe.each(ENV_CASES)('$name', ({ options }) => {
  const envTest = base.extend<ScenarioFixtures>(scenarioFixtures(options));

  envTest('compacts at the effective trigger ratio', async ({ kap, model }) => {
    await expectCompactionBelowBlockRatio({ kap, model });
  });
});

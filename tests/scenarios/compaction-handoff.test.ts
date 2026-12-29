import { call, finishWith, held, say } from '@moonshot-ai/testkit/model';
import { expect, test as base } from 'vitest';

import { scenarioFixtures, type ScenarioFixtures } from './support/scenario';

const test = base.extend<ScenarioFixtures>(scenarioFixtures());

test('reports background activity until an immediately accepted manual compaction finishes', async ({ kap, model }) => {
  const { id } = await kap.createSession();
  model.script(say('Noted.'));
  await kap.prompt(id, 'Plan a trip to Norwich.');
  await kap.waitIdle(id);

  const summary = 'Travel plan: arrive at Norwich.';
  model.lane('compaction').script(held('summary', say(summary)));
  const hold = model.hold('summary');
  try {
    expect((await kap.compact(id)).accepted_as).toBe('compact');
    await hold.reached();
    expect((await kap.session(id)).activity).toBe('background');
  } finally {
    hold.release();
  }

  expect((await kap.waitIdle(id)).activity).toBe('idle');
  const turn = (await kap.turns(id)).at(-1)!;
  expect(turn.items).toContainEqual(expect.objectContaining({ kind: 'compaction', outcome: 'completed', summary }));
});

test.for(['tool call', 'truncated summary'] as const)(
  'keeps the previous summary and later correction across a failed compaction (%s), restart and retry',
  async (failure, { kap, model }) => {
    const { id } = await kap.createSession();
    const original = 'Travel plan: arrive at Norwich.';
    const change = 'The meeting moved to York.';
    const fragment = 'Let me read the itinerary first.';
    const updated = 'Revised itinerary: arrive at York instead.';
    const summaries = model.lane('compaction');

    async function ask(question: string) {
      model.script(say('Noted.'));
      const index = model.requests('main').length;
      await kap.prompt(id, question);
      await kap.waitIdle(id);
      const requests = model.requests('main');
      expect(requests).toHaveLength(index + 1);
      return requests[index]!;
    }

    async function compact() {
      await kap.compact(id);
      await kap.waitIdle(id);
      const turn = (await kap.turns(id)).at(-1)!;
      const items = turn.items.filter(item => item.type === 'system' && item['kind'] === 'compaction');
      expect(items).toHaveLength(1);
      return items[0]!;
    }

    await ask('Plan a trip to Norwich.');
    summaries.script(say(original));
    expect(await compact()).toMatchObject({ outcome: 'completed', summary: original });
    expect((await ask(change)).rawBody).toContain(original);

    const invalid = failure === 'tool call'
      ? call('Read', { path: 'itinerary.txt' }, { text: fragment })
      : finishWith('truncated', say('<summary>\n' + fragment));
    summaries.unscripted({ reply: invalid });
    const failed = await compact();
    summaries.unscripted('fail');
    expect(summaries.requests().at(-1)!.rawBody).toContain(change);
    expect(failed).toMatchObject({ outcome: 'failed', error: { code: 'compaction.failed' } });
    expect(failed).not.toHaveProperty('summary');

    await kap.restart();
    const resumed = await ask('What is the current destination?');
    expect(resumed.rawBody).toContain(original);
    expect(resumed.rawBody).toContain(change);
    expect(resumed.rawBody).not.toContain(fragment);

    summaries.script(say(updated));
    expect(await compact()).toMatchObject({ outcome: 'completed', summary: updated });
    const next = await ask('Where should we go?');
    expect(next.rawBody).toContain(updated);
    expect(next.rawBody).not.toContain(original);
    expect(next.rawBody).not.toContain(fragment);
  },
);

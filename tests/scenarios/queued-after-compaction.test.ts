import { finishWith, held, say } from '@moonshot-ai/testkit/model';
import { expect, test as base } from 'vitest';

import { scenarioFixtures, type ScenarioFixtures } from './support/scenario';

const test = base.extend<ScenarioFixtures>(scenarioFixtures());

test.for(['completed', 'truncated'] as const)(
  'waits for the end of a streamed compaction before answering a queued question (%s)',
  async (finish, { kap, model }) => {
    const { id } = await kap.createSession();
    const other = await kap.createSession();
    const first = 'Plan the ferry trip.';
    const original = 'Board at the old pier, gate six.';
    const summary = 'Take the morning ferry. Collect tickets at kiosk 17.';
    const question = 'Where should we meet?';
    const answer = 'By the pier.';
    const independent = 'List the supplies.';

    model.script(say(original), say('The list is ready.'), say(answer));
    await kap.prompt(id, first);
    await kap.waitIdle(id);

    const response = finishWith(finish, say('<summary>\n' + summary));
    const lane = model.lane('compaction');
    lane.script(held('before-finish', response, 1));
    lane.unscripted({ reply: response });
    try {
      await kap.compact(id);
      const pending = await model.hold('before-finish').reached();
      expect(pending.view.stream).toBe(true);
      const queued = await kap.prompt(id, question);
      expect(queued.accepted_as).toBe('queue');

      await kap.prompt(other.id, independent);
      await kap.waitIdle(other.id);
      expect((await kap.prompts(id)).queued.map(p => p.prompt_id)).toEqual([queued.prompt_id]);
      expect(model.requests('main').map(r => r.userTextsSinceReply.at(-1))).toEqual([first, independent]);
    } finally {
      model.hold('before-finish').release();
    }

    await kap.waitIdle(id);
    lane.unscripted('fail');
    const accepted = finish === 'completed';
    const operations = (await kap.turns(id)).flatMap(turn => turn.items)
      .filter(item => item.type === 'system' && item['kind'] === 'compaction');
    expect(operations).toHaveLength(1);
    if (accepted) {
      expect(operations[0]).toMatchObject({ outcome: 'completed', summary });
    } else {
      expect(operations[0]).toMatchObject({ outcome: 'failed', error: { code: 'compaction.failed' } });
      expect(operations[0]).not.toHaveProperty('summary');
    }
    const answered = model.requests('main');
    expect(answered).toHaveLength(3);
    expect(answered[2]!.userTextsSinceReply.at(-1)).toBe(question);

    await kap.restart();
    model.script(say('All set.'));
    await kap.prompt(id, 'What about the return trip?');
    await kap.waitIdle(id);
    const main = model.requests('main');
    expect(main).toHaveLength(4);
    for (const request of main.slice(2)) {
      expect(request.texts('user').filter(text => text === question)).toHaveLength(1);
      expect(request.rawBody).toContain(accepted ? summary : original);
      expect(request.rawBody).not.toContain(accepted ? original : summary);
      expect(request.rawBody).not.toContain(independent);
    }
    expect(main[3]!.texts('assistant').at(-1)).toBe(answer);
  },
);

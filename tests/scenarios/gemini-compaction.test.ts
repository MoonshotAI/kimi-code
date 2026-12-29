import { held, rawResponse, say } from '@moonshot-ai/testkit/model';
import { expect, test as base } from 'vitest';

import { scenarioFixtures, type ScenarioFixtures } from './support/scenario';

const test = base.extend<ScenarioFixtures>(scenarioFixtures({
  provider: 'google-genai',
  modelOptions: {
    roleOf: ({ view }) => view.messages.at(-1)?.text.includes('<summary>') ? 'compaction' : undefined,
  },
}));

test.for(['STOP', 'FINISH_REASON_UNSPECIFIED'] as const)(
  'uses only the finished Gemini summary when the stream ends with an error (%s)',
  async (finishReason, { kap, model }) => {
    const { id } = await kap.createSession();
    const original = 'The meeting location has not been set.';
    const first = 'Meet at the west entrance.';
    const retry = 'Use the east entrance instead.';
    const question = 'Where should we meet?';
    model.script(say(original), say('Noted.'), say('Confirmed.'));
    await kap.prompt(id, 'Plan the visit.');
    await kap.waitIdle(id);

    const content = { role: 'model', parts: [{ text: '<summary>\n' + first }] };
    const error = { code: 503, status: 'UNAVAILABLE', message: 'Interrupted' };
    const reply = rawResponse({
      chunks: [
        'data: ' + JSON.stringify({ candidates: [{ index: 0, content, finishReason }] }) + '\n\n',
        'data: ' + JSON.stringify({ error }) + '\n\n',
      ],
    });
    const lane = model.lane('compaction');
    lane.script(held('summary', reply));
    lane.unscripted({ reply: say('<summary>\n' + retry + '\n</summary>') });
    const hold = model.hold('summary');
    try {
      await kap.compact(id);
      const request = await hold.reached();
      expect(request.view.stream).toBe(true);
      expect((await kap.prompt(id, question)).accepted_as).toBe('queue');
    } finally {
      hold.release();
    }
    await kap.waitIdle(id);
    lane.unscripted('fail');

    await kap.restart();
    await kap.prompt(id, 'Remind me of the location.');
    await kap.waitIdle(id);

    const finished = finishReason === 'STOP';
    const main = model.requests('main');
    expect(main).toHaveLength(3);
    for (const request of main.slice(1)) {
      expect(request.texts('user').join('\n')).toContain(question);
      const locations = [original, first, retry].filter(text => request.rawBody.includes(text));
      expect(locations).toEqual([finished ? first : retry]);
    }
    const attempts = model.requests('compaction');
    expect(attempts).toHaveLength(finished ? 1 : 2);
    for (const attempt of attempts) {
      expect(attempt.rawBody).toContain(original);
      expect(attempt.rawBody).not.toContain(first);
    }
  },
);

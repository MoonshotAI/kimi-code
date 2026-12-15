import { held, say } from '@moonshot-ai/testkit/model';
import { test as base, describe, expect } from 'vitest';

import { scenarioFixtures, type ScenarioFixtures } from './support/scenario';

const test = base.extend<ScenarioFixtures>(scenarioFixtures());

describe('loop quiescence and prompt settlement over KAP', () => {
  test('closes and archives unasked side chats cleanly over KAP', async ({ kap }) => {
    const session = await kap.createSession();

    const first = await kap.rest.post<{ readonly agent_id: string }>(`/api/v1/sessions/${session.id}:btw`, {});
    const closed = await kap.rest.post<{ readonly closed: boolean }>(
      `/api/v1/sessions/${session.id}/agents/${encodeURIComponent(first.agent_id)}:close`,
      {},
    );
    expect(closed).toEqual({ closed: true });

    await kap.rest.post<{ readonly agent_id: string }>(`/api/v1/sessions/${session.id}:btw`, {});
    await kap.rest.post(`/api/v1/sessions/${session.id}:archive`, {});
    expect(await kap.session(session.id)).toMatchObject({ archived: true, activity: 'idle' });
  });

  test('settles an aborted queued prompt without sending it to the model or truncating later queued prompts', async ({ kap, model }) => {
    model.script(held('holder', say('holder answer')), say('tail answer'));
    const session = await kap.createSession();

    await kap.prompt(session.id, 'hold the active turn', { promptId: 'p_holder' });
    await model.hold('holder').reached();
    try {
      expect(await kap.prompt(session.id, 'abort me in queue', { promptId: 'p_queued_abort' })).toMatchObject({ status: 'queued' });
      expect(await kap.prompt(session.id, 'run me after the abort', { promptId: 'p_tail' })).toMatchObject({ status: 'queued' });

      const aborted = await kap.rest.post<{ readonly aborted: boolean }>(
        `/api/v1/sessions/${session.id}/prompts/p_queued_abort:abort`,
        {},
      );
      expect(aborted).toEqual({ aborted: true });
    } finally {
      model.hold('holder').release();
    }
    await kap.waitIdle(session.id);

    const requests = model.requests('main');
    expect(requests).toHaveLength(2);
    expect(requests[0]?.userTextsSinceReply.at(-1)).toBe('hold the active turn');
    expect(requests[1]?.userTextsSinceReply.at(-1)).toBe('run me after the abort');
    expect(JSON.stringify(requests)).not.toContain('abort me in queue');

    const turns = await kap.turns(session.id);
    expect(turns.map((turn) => [turn['turn_number'], turn['outcome']])).toEqual([
      [0, 'completed'],
      [1, 'completed'],
    ]);
  });

  test('reports idle to a client that subscribes mid-turn once the in-flight turn ends', async ({ kap, model }) => {
    model.script(held('mid-turn', say(['chunk one ', 'chunk two']), 1));
    const early = await kap.connect();
    const session = await kap.createSession();
    await early.subscribe(session.id);

    await kap.prompt(session.id, 'stream a reply');
    await model.hold('mid-turn').reached();
    const late = await kap.connect();
    try {
      await late.subscribe(session.id);
      expect(late.turns(session.id)[0]).toMatchObject({ status: 'running' });
    } finally {
      model.hold('mid-turn').release();
    }
    await kap.waitIdle(session.id);

    await late.waitFor(
      (frame) => frame.type === 'agent' && frame['session_id'] === session.id && frame['agent_id'] === 'main' && frame['status'] === 'idle',
    );
    expect(late.turns(session.id)).toEqual(await kap.turns(session.id));
  });
});

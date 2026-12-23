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

  test('mirrors a prompt-only WS queue with PUT accepted_as, prompt_id move/abort, and canceled_prompt_ids', async ({ kap, model }) => {
    model.script(held('queue-holder', say('A answer')), say('C answer'));
    const session = await kap.createSession();
    const socket = await kap.connect();
    await socket.subscribe(session.id);

    try {
      expect(await kap.prompt(session.id, 'Prompt A', { promptId: 'p_a' })).toMatchObject({ accepted_as: 'turn' });
      await model.hold('queue-holder').reached();

      expect(await kap.prompt(session.id, 'Prompt B', { promptId: 'p_b' })).toMatchObject({ accepted_as: 'queue', prompt_id: 'p_b' });
      expect(await kap.prompt(session.id, 'Prompt C', { promptId: 'p_c' })).toMatchObject({ accepted_as: 'queue', prompt_id: 'p_c' });
      const queued = await socket.waitFor((frame) =>
        frame.type === 'queue' && frame['session_id'] === session.id && (frame['inputs'] as unknown[]).length === 2,
      );
      expect(queued['inputs']).toMatchObject([{ prompt_id: 'p_b' }, { prompt_id: 'p_c' }]);
      expect(JSON.stringify(queued)).not.toContain('command_id');

      await kap.rest.post(`/api/v1/sessions/${session.id}/agents/main/queue/p_c:move`, { before_prompt_id: 'p_b' });
      const moved = await socket.waitFor((frame) =>
        frame.type === 'queue' &&
        frame['session_id'] === session.id &&
        (frame['inputs'] as { prompt_id: string }[]).map((item) => item.prompt_id).join(',') === 'p_c,p_b',
      );
      expect(moved['inputs']).toMatchObject([{ prompt_id: 'p_c' }, { prompt_id: 'p_b' }]);

      await kap.rest.post(`/api/v1/sessions/${session.id}/agents/main/queue/p_b:abort`, {});
      const withdrawn = await socket.waitFor((frame) =>
        frame.type === 'queue' && frame['session_id'] === session.id && Array.isArray(frame['canceled_prompt_ids']),
      );
      expect(withdrawn['inputs']).toMatchObject([{ prompt_id: 'p_c' }]);
      expect(withdrawn['canceled_prompt_ids']).toEqual(['p_b']);

      const reload = await kap.rest.raw(`/api/v1/sessions/${session.id}:reload`, { method: 'POST', body: {} });
      expect(reload.status).toBe(200);
      expect(((await reload.json()) as { code: number }).code).toBe(40901);
    } finally {
      model.hold('queue-holder').release();
    }
    await kap.waitIdle(session.id);

    const requests = model.requests('main');
    expect(requests).toHaveLength(2);
    expect(requests[0]?.userTextsSinceReply.at(-1)).toBe('Prompt A');
    expect(requests[1]?.userTextsSinceReply.at(-1)).toBe('Prompt C');
  });

  test('schedules :compact at the turn boundary with prompt_id, mirrors pending_compaction, and runs before queued prompts', async ({ kap, model }) => {
    model.script(held('compact-turn', say('A answer')), say('B answer'));
    model.lane('compaction').script(say('Compacted A summary.'));
    const session = await kap.createSession();
    const socket = await kap.connect();
    await socket.subscribe(session.id);

    try {
      await kap.prompt(session.id, 'Prompt A', { promptId: 'p_a' });
      await model.hold('compact-turn').reached();
      expect(await kap.prompt(session.id, 'Prompt B', { promptId: 'p_b' })).toMatchObject({ accepted_as: 'queue' });

      const compactResp = await kap.compact(session.id, 'keep facts');
      expect(compactResp).toMatchObject({ accepted_as: 'queue' });
      const scheduled = await socket.waitFor((frame) =>
        frame.type === 'agent' && frame['session_id'] === session.id && frame['pending_compaction'] !== undefined,
      );
      const pending = scheduled['pending_compaction'] as { prompt_id: string; instruction?: string };
      expect(pending.instruction).toBe('keep facts');

      expect(await kap.compact(session.id)).toEqual({ accepted_as: 'queue', prompt_id: pending.prompt_id });
      const queueFrames = socket.frames.filter((frame) => frame.type === 'queue' && frame['session_id'] === session.id);
      expect(queueFrames.at(-1)?.['inputs']).toMatchObject([{ prompt_id: 'p_b' }]);

      await kap.rest.post(`/api/v1/sessions/${session.id}/prompts/${encodeURIComponent(pending.prompt_id)}:abort`, {});
      await socket.waitFor((frame) =>
        frame.type === 'agent' && frame['session_id'] === session.id && frame['pending_compaction'] === undefined,
      );

      await kap.rest.post(`/api/v1/sessions/${session.id}:compact`, { prompt_id: 'p_cmp_2' });
      await socket.waitFor((frame) =>
        frame.type === 'agent' &&
        frame['session_id'] === session.id &&
        (frame['pending_compaction'] as { prompt_id?: string } | undefined)?.prompt_id === 'p_cmp_2',
      );
    } finally {
      model.hold('compact-turn').release();
    }
    await kap.waitIdle(session.id);

    const compactionRequests = model.requests('compaction');
    expect(compactionRequests).toHaveLength(1);
    expect(JSON.stringify(compactionRequests[0]?.body)).toContain('Prompt A');
    expect(JSON.stringify(compactionRequests[0]?.body)).not.toContain('Prompt B');
    const mainRequests = model.requests('main');
    expect(mainRequests).toHaveLength(2);
    expect(mainRequests[1]?.userTextsSinceReply.at(-1)).toBe('Prompt B');
    expect(JSON.stringify(mainRequests[1]?.body)).toContain('Compacted A summary.');
  });
});

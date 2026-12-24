import { createTestHome, writeKimiConfig } from '@moonshot-ai/testkit/fixtures';
import { KapProcess, type KapFrame, type KapSocket } from '@moonshot-ai/testkit/kap';
import { fakeModelConfig, held, say } from '@moonshot-ai/testkit/model';
import { expect, test as base } from 'vitest';

import { scenarioFixtures, type ScenarioFixtures } from './support/scenario';

const test = base.extend<ScenarioFixtures>(scenarioFixtures());

function queueOf(frame: KapFrame, id: string): boolean {
  return frame.type === 'queue' && frame['session_id'] === id && frame['agent_id'] === 'main';
}

function queuedIds(frame: KapFrame): string[] {
  return (frame['inputs'] as { prompt_id: string }[]).map(input => input.prompt_id);
}

async function expectQueue(socket: KapSocket, id: string, ids: string[], after: number) {
  const frame = await socket.waitFor(event => queueOf(event, id) && queuedIds(event).length === ids.length, { after });
  expect(queuedIds(frame)).toEqual(ids);
  return frame;
}

test('a reconnect sees the reordered queue, and a stale withdrawal cannot cancel a prompt that has started', { timeout: 30_000 }, async ({ kap, model }) => {
  const { id } = await kap.createSession();
  const queue = `/api/v1/sessions/${id}/agents/main/queue`;
  const live = await kap.connect();
  const before = await kap.connect();
  await Promise.all([live.subscribe(id), before.subscribe(id)]);
  const first = 'Review the launch plan.';
  const tail = 'Draft the announcement.';
  const withdrawn = 'Publish immediately.';
  const priority = 'Check the schedule first.';
  model.script(held('review', say('Ready for review.')), held('check', say('Schedule checked.')), say('Announcement drafted.'));

  await kap.prompt(id, first, { promptId: 'review' });
  await model.hold('review').reached();
  try {
    for (const [promptId, text] of [['draft', tail], ['publish', withdrawn], ['check', priority]] as const) {
      expect(await kap.prompt(id, text, { promptId })).toMatchObject({ accepted_as: 'queue', prompt_id: promptId });
    }
    for (const socket of [live, before]) await expectQueue(socket, id, ['draft', 'publish', 'check'], 0);
    await before.close();
    const beforeMove = live.mark();
    await kap.rest.post(`${queue}/check:move`, { before_prompt_id: 'draft' });
    await expectQueue(live, id, ['check', 'draft', 'publish'], beforeMove);

    const late = await kap.connect();
    await late.subscribe(id);
    const snapshot = await expectQueue(late, id, ['check', 'draft', 'publish'], 0);
    expect(snapshot['inputs']).toMatchObject([priority, tail, withdrawn].map(text => ({ content: [{ type: 'text', text }] })));

    const clients = [live, late].map(socket => ({ socket, mark: socket.mark() }));
    await expect(kap.rest.post(`${queue}/publish:abort`, {})).resolves.toEqual({ aborted: true });
    for (const { socket, mark } of clients) {
      const removed = await expectQueue(socket, id, ['check', 'draft'], mark);
      expect(removed['canceled_prompt_ids']).toEqual(['publish']);
    }
    model.hold('review').release();
    await model.hold('check').reached();
    await expect(kap.rest.post(`${queue}/check:abort`, {})).rejects.toMatchObject({ code: 40402 });
    await expect(kap.rest.post(`${queue}/check:move`, {})).rejects.toMatchObject({ code: 40402 });
    expect(await kap.prompts(id)).toMatchObject({ active: { prompt_id: 'check' }, queued: [{ prompt_id: 'draft' }] });
    model.hold('check').release();

    await kap.waitIdle(id);
    const turns = await kap.turns(id);
    expect(turns.map(turn => turn['outcome'])).toEqual(['completed', 'completed', 'completed']);
    for (const { socket, mark } of clients) {
      await expectQueue(socket, id, [], mark);
      await socket.waitFor(frame => frame.type === 'turn.ended' && frame['session_id'] === id && (frame['turn'] as { turn_id: string }).turn_id === turns[2]!.turn_id);
      const canceled = socket.frames.slice(mark).filter(frame => queueOf(frame, id)).flatMap(frame => frame['canceled_prompt_ids'] ?? []);
      expect(canceled).toEqual(['publish']);
      expect(socket.turns(id)).toEqual(turns);
    }
    expect(model.requests('main').map(request => request.userTextsSinceReply)).toEqual([[first], [priority], [tail]]);
    expect(model.requests('main').map(request => request.rawBody).join('\n')).not.toContain(withdrawn);
  } finally {
    model.hold('review').release();
    model.hold('check').release();
  }
});

test('a new subscriber can distinguish scheduled compaction from queued messages and sees the queue drain after compaction is cancelled', { timeout: 30_000 }, async ({ kap, model }) => {
  const { id } = await kap.createSession();
  const prompt = 'Read the release notes.';
  const next = 'Check the dates.';
  const answer = 'The notes cover two releases.';
  const unused = 'Unused summary of the release notes.';
  model.script(held('notes', say(answer)), say('The dates match.'));
  model.lane('compaction').script(held('summary', say(unused)));
  await kap.prompt(id, prompt);
  await model.hold('notes').reached();
  try {
    const queued = await kap.prompt(id, next);
    const scheduled = await kap.compact(id, 'Keep the dates.');
    expect(scheduled.accepted_as).toBe('queue');
    const late = await kap.connect();
    await late.subscribe(id);
    const agent = (frame: KapFrame) => frame.type === 'agent' && frame['session_id'] === id && frame['agent_id'] === 'main';
    expect(await late.waitFor(agent)).toMatchObject({
      pending_compaction: { prompt_id: scheduled.prompt_id, instruction: 'Keep the dates.' },
    });
    await expectQueue(late, id, [queued.prompt_id], 0);
    const mark = late.mark();
    model.hold('notes').release();
    const summary = await model.hold('summary').reached();
    expect(summary.texts('user')).toContain(prompt);
    expect(summary.texts('user').join('\n')).not.toContain(next);
    const running = await late.waitFor(frame => agent(frame) && frame['compacting'] === true, { after: mark });
    expect(running['pending_compaction']).toBeUndefined();
    expect((await kap.prompts(id)).queued.map(p => p.prompt_id)).toEqual([queued.prompt_id]);
    expect(model.requests('main')).toHaveLength(1);

    await expect(kap.cancel(id)).resolves.toMatchObject({ cancelled: true });
    await kap.waitIdle(id);
    await model.waitForRequest(request => request.lane === 'compaction' && request.state === 'aborted');
    expect(summary.state).toBe('aborted');
    await expectQueue(late, id, [], mark);
    const followUp = model.requests('main');
    expect(followUp.map(request => request.userTextsSinceReply)).toEqual([[prompt], [next]]);
    expect(followUp[1]?.texts('assistant')).toEqual([answer]);
    expect(followUp[1]?.rawBody).not.toContain(unused);
    expect(model.requests('compaction')).toHaveLength(1);
    expect((await kap.turns(id)).filter(turn => turn['kind'] === 'agent').map(turn => turn['outcome'])).toEqual(['completed', 'completed']);
  } finally {
    model.hold('notes').release();
    model.hold('summary').release();
  }
});

test('retrying a withdrawn queued prompt does not enqueue it again or displace a later message', async ({ kap, model }) => {
  const { id } = await kap.createSession();
  const prompts = `/api/v1/sessions/${id}/prompts`;
  const first = 'Check the build.';
  const withdrawn = 'Share the draft.';
  const last = 'Save a local copy.';
  model.script(held('build', say('Build checked.')), say('Saved locally.'));

  const original = await kap.rest.post(prompts, { prompt_id: 'build', content: [{ type: 'text', text: first }] });
  expect(original).toMatchObject({ prompt_id: 'build', status: 'running' });
  expect(original).not.toHaveProperty('accepted_as');
  expect(original).not.toHaveProperty('turn_id');
  await model.hold('build').reached();
  try {
    const submit = (text: string) => kap.prompt(id, text, { promptId: 'share' });
    const receipt = await submit(withdrawn);
    expect(receipt).toMatchObject({ prompt_id: 'share', accepted_as: 'queue' });
    await kap.prompt(id, last, { promptId: 'save' });
    await expect(kap.rest.post(`${prompts}/share:abort`, {})).resolves.toEqual({ aborted: true });
    await expect(submit(withdrawn)).resolves.toEqual(receipt);
    await expect(submit('Share a different draft.')).rejects.toMatchObject({ code: 40927 });
    expect(await kap.prompts(id)).toMatchObject({ active: { prompt_id: 'build' }, queued: [{ prompt_id: 'save' }] });
  } finally {
    model.hold('build').release();
  }

  await kap.waitIdle(id);
  const requests = model.requests('main');
  expect(requests.map(request => request.userTextsSinceReply)).toEqual([[first], [last]]);
  expect(requests[1]?.texts('assistant')).toEqual(['Build checked.']);
  expect(requests[1]?.rawBody).not.toContain(withdrawn);
  expect(requests[1]?.rawBody).not.toContain('Share a different draft.');
  expect((await kap.turns(id)).flatMap(turn => turn.items.filter(item => item.type === 'user_message'))).toMatchObject([
    { text: first, prompt_ids: ['build'] },
    { text: last, prompt_ids: ['save'] },
  ]);
});

test('a prompt sent again after a restart is recognised, also once a compaction has replaced it', { timeout: 90_000 }, async ({ model }) => {
  const home = await createTestHome('prompt-ids');
  await model.listen();
  await writeKimiConfig(home.dataDir, fakeModelConfig(model));
  model.lane('main').unscripted({ reply: say('Done.') });
  model.lane('compaction').script(say('Summary: the build was checked.'));
  const kap = await KapProcess.start({ home });
  try {
    const { id } = await kap.createSession();
    const prompts = `/api/v1/sessions/${id}/prompts`;
    const submit = async (text: string, promptId: string) => {
      const receipt = await kap.prompt(id, text, { promptId });
      await kap.waitIdle(id);
      return receipt;
    };
    await submit('Check the build.', 'build');
    await kap.compact(id);
    await kap.waitIdle(id);
    await submit('Save a local copy.', 'save');
    const before = model.requests('main').length;
    await kap.restart();

    await expect(submit('Check the build.', 'build')).resolves.toMatchObject({ prompt_id: 'build', submitted: true });
    await expect(submit('Share the draft.', 'save')).rejects.toMatchObject({ code: 40927 });
    await expect(kap.rest.post(prompts, { prompt_id: 'save', content: [{ type: 'text', text: 'Save a local copy.' }] }))
      .resolves.toMatchObject({ prompt_id: 'save', status: 'running' });
    await kap.waitIdle(id);
    expect(model.requests('main')).toHaveLength(before);

    await submit('Share the draft.', 'share');
    expect(model.requests('main')).toHaveLength(before + 1);
  } finally {
    await kap.close();
    await home.remove();
  }
});

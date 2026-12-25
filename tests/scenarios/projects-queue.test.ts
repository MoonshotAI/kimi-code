import { until } from '@moonshot-ai/testkit/fixtures';
import type { KapFrame } from '@moonshot-ai/testkit/kap';
import { call, held, say } from '@moonshot-ai/testkit/model';
import { describe, expect, test as base } from 'vitest';

import { startProject } from './support/projects';
import { scenarioFixtures, type ScenarioFixtures } from './support/scenario';

const test = base.extend<ScenarioFixtures>(scenarioFixtures());

function queuedIds(frame: KapFrame): string[] {
  return (frame['inputs'] as { prompt_id: string }[]).map((input) => input.prompt_id);
}

describe('Project queues', () => {
  test('S-11 what waits for a busy thread survives a restart and arrives once, in order', async ({ kap, model }) => {
    const scenario = await startProject(kap);
    model.lane('main').unscripted({ reply: say('Noted.') });
    const lane = model.scriptFor('Pack the boxes.', held('packing', say('Never said.')));
    lane.unscripted({ reply: say('Done.') });
    const thread = await scenario.createThread({ title: 'Packer', brief: 'Pack the boxes.' });
    await model.hold('packing').reached();

    const texts = ['Use the small boxes.', 'Label every box.', 'Then call the courier.'];
    await scenario.promptThread(thread.id, texts[0]!, 'boxes');
    model.script(call('SendMessage', { to: thread.id, summary: 'Labels', content: texts[1]! }), say('Told the packer.'));
    await kap.prompt(scenario.sessionId, 'Ask the packer for labels.');
    await until('the message to wait', async () => (await scenario.listThreads()).pending_messages.length === 1);
    await scenario.waitForCoordinator();
    await scenario.promptThread(thread.id, texts[2]!, 'courier');
    const sentBefore = lane.requests().length;

    await kap.restart();
    const restored = await scenario.listThreads();
    expect(restored.threads).toMatchObject([{ id: thread.id, status: 'interrupted' }]);
    expect(restored.pending_messages).toMatchObject([{ to: thread.id, summary: 'Labels' }]);
    expect(lane.requests()).toHaveLength(sentBefore);

    await kap.rest.post(`${scenario.sessionPath}/threads:continue`, { thread_ids: [thread.id] });
    const received = () => lane.requests().slice(sentBefore).flatMap((request) => request.userTextsSinceReply).join('\n');
    await until('everything to be delivered', () => texts.every((text) => received().includes(text)));
    await scenario.waitForThreads({ Packer: 'idle' });
    await kap.waitIdle(scenario.sessionId);
    const positions = texts.map((text) => received().indexOf(text));
    expect(positions).toEqual(positions.toSorted((a, b) => a - b));
    for (const text of texts) expect(received().split(text), text).toHaveLength(2);
    expect((await scenario.listThreads()).pending_messages).toEqual([]);

    const answered = lane.requests().length;
    await kap.restart();
    await scenario.waitForThreads({ Packer: 'idle' });
    expect(lane.requests()).toHaveLength(answered);
  });

  test('S-12 send now puts the second queued prompt into the running turn and leaves the first waiting', async ({ kap, model }) => {
    const scenario = await startProject(kap);
    const socket = await kap.connect();
    await socket.subscribe(scenario.sessionId);
    model.script(held('looking', call('ThreadList', {})), say('Checked, and the date is included.'), say('The summary is ready.'));
    await kap.prompt(scenario.sessionId, 'Look at the threads.');
    await model.hold('looking').reached();
    await kap.prompt(scenario.sessionId, 'Write a summary.', { promptId: 'summary' });
    await kap.prompt(scenario.sessionId, 'Include the date.', { promptId: 'date' });
    const mark = socket.mark();

    const queue = `${scenario.sessionPath}/agents/main/queue`;
    await expect(kap.rest.post(`${queue}/date:send_now`)).resolves.toEqual({ sent: true });
    const frame = await socket.waitFor(
      (event) => event.type === 'queue' && event['session_id'] === scenario.sessionId && event['agent_id'] === 'main' && queuedIds(event).length === 1,
      { after: mark },
    );
    expect(queuedIds(frame)).toEqual(['summary']);
    await expect(kap.rest.post(`${queue}/date:send_now`)).rejects.toMatchObject({ code: 40402 });

    model.hold('looking').release();
    await until('both to be answered', () => model.requests('main').length === 3);
    await kap.waitIdle(scenario.sessionId);
    const [, second, third] = model.requests('main');
    expect(second?.userTextsSinceReply.join('\n')).toContain('Include the date.');
    expect(second?.userTextsSinceReply.join('\n')).not.toContain('Write a summary.');
    expect(third?.userTextsSinceReply.join('\n')).toContain('Write a summary.');
  });

  test('S-12 send now works for a thread too', async ({ kap, model }) => {
    const scenario = await startProject(kap);
    model.lane('main').unscripted({ reply: say('Noted.') });
    const lane = model.scriptFor('Check the invoices.', held('checking', call('TurnProgress', { intro: 'I am checking them.', items: [{ content: 'Check', status: 'in_progress' }] })), say('Checked in euros.'), say('Archived.'));
    const thread = await scenario.createThread({ title: 'Invoices', brief: 'Check the invoices.' });
    await model.hold('checking').reached();
    await scenario.promptThread(thread.id, 'Then archive them.', 'archive');
    await scenario.promptThread(thread.id, 'Use euros.', 'euros');
    await kap.rest.post(`${scenario.sessionPath}/agents/${thread.id}/queue/euros:send_now`);
    model.hold('checking').release();
    await until('the thread to finish both turns', () => lane.requests().length === 3);
    await scenario.waitForThreads({ Invoices: 'idle' });
    await kap.waitIdle(scenario.sessionId);
    expect(lane.requests()[1]?.userTextsSinceReply.join('\n')).toContain('Use euros.');
    expect(lane.requests()[2]?.userTextsSinceReply.join('\n')).toContain('Then archive them.');
  });

  test('S-13 send now hands a waiting coordinator message to the running thread', async ({ kap, model }) => {
    const scenario = await startProject(kap);
    model.lane('main').unscripted({ reply: say('Noted.') });
    const lane = model.scriptFor('Paint the fence.', held('painting', call('TurnProgress', { intro: 'I am painting it.', items: [{ content: 'Paint', status: 'in_progress' }] })), say('Painted it green.'));
    const thread = await scenario.createThread({ title: 'Painter', brief: 'Paint the fence.' });
    await model.hold('painting').reached();
    model.script(call('SendMessage', { to: thread.id, summary: 'Colour', content: 'Paint it green.' }), say('Told the painter.'));
    await kap.prompt(scenario.sessionId, 'Make it green.');
    const message = await until('the message to wait', async () => (await scenario.listThreads()).pending_messages[0]);

    await expect(kap.rest.post(`${scenario.sessionPath}/messages/${message.id}:send_now`)).resolves.toEqual({ sent: true });
    expect((await scenario.listThreads()).pending_messages).toEqual([]);
    await expect(kap.rest.post(`${scenario.sessionPath}/messages/${message.id}:send_now`)).rejects.toMatchObject({ code: 40402 });
    model.hold('painting').release();
    await scenario.waitForThreads({ Painter: 'idle' });
    await kap.waitIdle(scenario.sessionId);
    expect(lane.requests()).toHaveLength(2);
    expect(lane.requests()[1]?.texts('user').join('\n')).toContain('Paint it green.');
    expect((await scenario.projectMessages(thread.id)).filter((item) => item.summary === 'Colour')).toHaveLength(1);
  });

  test('S-13 send now without a running turn is refused and keeps what is waiting', async ({ kap, model }) => {
    const scenario = await startProject(kap, { max_concurrent_threads: 1 });
    model.lane('main').unscripted({ reply: say('Noted.') });
    model.scriptFor('Guard the door.', held('guarding', say('The door is safe.')));
    const lane = model.route('waiter', (request) => request.metadata?.agentRole !== 'main' && request.rawBody.includes('Serve table'));
    lane.unscripted({ reply: say('Served.') });
    await scenario.createThread({ title: 'Guard', brief: 'Guard the door.' });
    await model.hold('guarding').reached();
    const waiter = await scenario.createThread({ title: 'Waiter', brief: 'Wait for guests.', auto_start: false });

    await scenario.promptThread(waiter.id, 'Serve table one.', 'table-one');
    model.script(call('SendMessage', { to: waiter.id, summary: 'Table two', content: 'Serve table two.' }), say('Told the waiter.'));
    await kap.prompt(scenario.sessionId, 'Table two wants to order.');
    const message = await until('the message to wait', async () => (await scenario.listThreads()).pending_messages[0]);
    await scenario.waitForThreads({ Waiter: 'queued' });

    await expect(kap.rest.post(`${scenario.sessionPath}/agents/${waiter.id}/queue/table-one:send_now`)).rejects.toMatchObject({ code: 40901 });
    await expect(kap.rest.post(`${scenario.sessionPath}/messages/${message.id}:send_now`)).rejects.toMatchObject({ code: 40901 });
    expect((await scenario.listThreads()).pending_messages).toMatchObject([{ id: message.id }]);
    expect(lane.requests()).toEqual([]);

    model.hold('guarding').release();
    const received = () => lane.requests().flatMap((request) => request.userTextsSinceReply).join('\n');
    await until('both orders to arrive', () => received().includes('Serve table one.') && received().includes('Serve table two.'));
    await scenario.waitForThreads({ Guard: 'idle', Waiter: 'idle' });
    await kap.waitIdle(scenario.sessionId);
    expect(received().split('Serve table one.')).toHaveLength(2);
    expect(received().split('Serve table two.')).toHaveLength(2);
  });
});

import { until } from '@moonshot-ai/testkit/fixtures';
import { say } from '@moonshot-ai/testkit/model';
import { expect, test as base } from 'vitest';

import type { IAgentLoopService } from '#/agent/loop/loop';
import { MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import { getOrRestoreAgent } from '#/session/agentLifecycle/getOrRestoreAgent';

import { projectEngineFixtures, type ProjectEngine, type ProjectEngineFixtures } from './projectEngine';

const test = base.extend<ProjectEngineFixtures>(projectEngineFixtures());

const FIRST = 'the first message';

/** What the thread's queue shows: prompts from its loop, messages of the coordinator from the service. */
async function shownQueue(engine: ProjectEngine, id: string): Promise<string> {
  const { queue } = (await engine.loop(id)).snapshot();
  return JSON.stringify([queue.map((entry) => entry.content), engine.threads.pendingMessages(id)]);
}

/** Keeps the next turn from being announced. */
function holdStart(service: IAgentLoopService) {
  let starting = false;
  let release = (): void => undefined;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  const hook = service.addLoopHook({
    id: 'test-hold-start',
    point: 'turn.starting',
    hook: async () => {
      starting = true;
      await released;
      return undefined;
    },
  });
  return {
    reached: () => starting,
    release: () => {
      hook.dispose();
      release();
    },
  };
}

test.for(
  (['user', 'coordinator'] as const).flatMap((from) =>
    (['user', 'coordinator'] as const).flatMap((by) => [false, true].map((restart) => ({ from, by, restart }))),
  ),
)('a message of the $from that was about to start when the $by stopped the thread waits in its queue (restart: $restart)', async ({ from, by, restart }, { open, model }) => {
  const engine = await open();
  model.lane('main').unscripted({ reply: say('Noted.') });
  const lane = engine.lane('Alpha');
  lane.script(say('Ready.'), say('One.'), say('Two.'), say('Three.'));
  const { id } = await engine.create('Alpha');
  await engine.untilStatus(id, 'idle');

  const service = await engine.loop(id);
  const start = holdStart(service);
  const started: number[] = [];
  service.loop.subscribe((event) => {
    if (event.type === 'turn.started') started.push(event.turnId);
  });
  if (from === 'user') await engine.prompt(id, FIRST);
  else await engine.messaging.sendMessage({ fromAgentId: MAIN_AGENT_ID, to: id, summary: 'Next', content: FIRST, delivery: 'turn' });
  await until('its turn is about to start', () => start.reached());
  await engine.prompt(id, 'second');
  expect(service.loop.state.turn).toBeDefined();
  expect(started).toEqual([]);

  await engine.threads.stop(id, { by });
  start.release();
  await until('the turn is given up', () => service.loop.state.turn === undefined);
  expect(started).toEqual([]);
  expect(engine.thread(id).status).toBe('stopped');
  await until('it is shown', async () => (await shownQueue(engine, id)).includes(FIRST));
  const waiting = service.loop.state.inbox.normal;
  expect(waiting.map((entry) => JSON.stringify(entry.content).includes(FIRST))).toEqual([true, false]);
  expect(waiting.map((entry) => service.promptSnapshot(entry.attributes!.promptId!)?.state)).toEqual(['pending', 'pending']);
  if (restart) {
    await engine.restart();
    await getOrRestoreAgent(engine.session, MAIN_AGENT_ID);
  }
  expect(await shownQueue(engine, id)).toContain(FIRST);
  expect(engine.thread(id).status).toBe('stopped');
  expect(lane.requests()).toHaveLength(1);

  await engine.prompt(id, 'later');
  await until('all have run', () => lane.requests().length === 4);
  await engine.untilStatus(id, 'idle');
  const texts = [FIRST, 'second', 'later'];
  const heard = lane.requests().slice(1).map((request) => {
    const said = request.userTextsSinceReply.join('\n');
    return texts.filter((text) => said.includes(text));
  });
  expect(heard).toEqual([[FIRST], ['second'], ['later']]);
  expect(await shownQueue(engine, id)).toBe('[[],[]]');
  expect((await engine.stored()).queueOrder?.[id]).toBeUndefined();
});

test('a message withdrawn at the start of its turn is gone, and the thread takes the next one', async ({ open, model }) => {
  const engine = await open();
  model.lane('main').unscripted({ reply: say('Noted.') });
  const lane = engine.lane('Alpha');
  lane.script(say('Ready.'), say('One.'));
  const { id } = await engine.create('Alpha');
  await engine.untilStatus(id, 'idle');
  await engine.threads.configure(id, { status: 'done' });
  const service = await engine.loop(id);
  const start = holdStart(service);
  await engine.prompt(id, FIRST);
  await until('its turn is about to start', () => start.reached());
  service.cancel({ promptId: FIRST });
  start.release();
  await until('the turn is given up', () => service.loop.state.turn === undefined);
  await engine.untilStatus(id, 'done');
  expect(await shownQueue(engine, id)).toBe('[[],[]]');
  await engine.prompt(id, 'later');
  await until('it has run', () => lane.requests().length === 2);
  await engine.untilStatus(id, 'idle');
  expect(lane.requests()[1]!.rawBody).not.toContain(FIRST);
});

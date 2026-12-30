import { until } from '@moonshot-ai/testkit/fixtures';
import { call, held, httpError, say, type FakeModel, type Lane, type ScriptedStep } from '@moonshot-ai/testkit/model';
import { describe, expect, test as base } from 'vitest';

import { ISessionManager } from '#/app/sessionManager/sessionManager';
import { IProjectStoreService } from '#/features/project/projectStore';
import { INTERACTION_TAG_AGENT_ID, INTERACTION_TAG_SESSION_ID, interactions } from '#/index';
import { MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import { getOrRestoreAgent } from '#/session/agentLifecycle/getOrRestoreAgent';

import { projectEngineFixtures, type ProjectEngine, type ProjectEngineFixtures } from './projectEngine';

const test = base.extend<ProjectEngineFixtures>(projectEngineFixtures());

interface RestingThread {
  readonly engine: ProjectEngine;
  readonly model: FakeModel;
  readonly lane: Lane;
  readonly id: string;
}

interface RestingState {
  readonly name: string;
  readonly reply: ScriptedStep;
  readonly reach: (thread: RestingThread) => Promise<unknown>;
  readonly shown: object;
  /** How the user gets the thread going again. */
  readonly goOn: 'retry' | 'message';
}

const quota = httpError(429, { type: 'exceeded_current_quota_error', message: 'You reached your usage limit' });
const broken = httpError(400, { type: 'invalid_request_error', message: 'Broken.' });

const STATES: readonly RestingState[] = [
  {
    name: 'idle',
    reply: say('Ready.'),
    reach: ({ engine, id }) => engine.untilStatus(id, 'idle'),
    shown: { status: 'idle' },
    goOn: 'message',
  },
  {
    name: 'done',
    reply: say('Ready.'),
    reach: async ({ engine, id }) => {
      await engine.untilStatus(id, 'idle');
      await engine.threads.configure(id, { status: 'done', statusNote: 'Shipped' });
    },
    shown: { status: 'done', statusNote: 'Shipped' },
    goOn: 'message',
  },
  {
    name: 'failed',
    reply: broken,
    reach: ({ engine, id }) => engine.untilStatus(id, 'failed'),
    shown: { status: 'failed', lastTurn: { outcome: 'failed' } },
    goOn: 'retry',
  },
  {
    name: 'stopped',
    reply: held('first', say('Lost.')),
    reach: async ({ engine, model, id }) => {
      await model.hold('first').reached();
      await engine.threads.stop(id, { by: 'user' });
      await (await engine.loop(id)).settled();
    },
    shown: { status: 'stopped', lastTurn: { outcome: 'stopped' } },
    goOn: 'retry',
  },
  {
    name: 'interrupted',
    reply: held('first', say('Lost.')),
    reach: async ({ engine, model, id }) => {
      await model.hold('first').reached();
      await until('it is stored', async () => (await engine.stored()).running?.includes(id) === true);
      await reopen(engine);
      await engine.untilStatus(id, 'interrupted');
    },
    shown: { status: 'interrupted', lastTurn: { outcome: 'interrupted' } },
    goOn: 'retry',
  },
  {
    name: 'waiting for a usage limit',
    reply: quota,
    reach: ({ engine, id }) => until('the limit is hit', () => engine.thread(id).waitReason?.kind === 'usage_limit'),
    shown: { status: 'queued', waitReason: { kind: 'usage_limit' } },
    goOn: 'retry',
  },
];

async function reopen(engine: ProjectEngine, whileClosed?: () => void): Promise<void> {
  await engine.restart(whileClosed);
  await getOrRestoreAgent(engine.session, MAIN_AGENT_ID);
}

async function restingThread(
  open: ProjectEngineFixtures['open'],
  model: FakeModel,
  state: RestingState,
  later: readonly ScriptedStep[] = [],
): Promise<RestingThread> {
  const engine = await open({
    project: { maxConcurrentThreads: 1 },
    config: { extra: { loop_control: { max_attempts_per_step: 1 } } },
  });
  model.lane('main').unscripted({ reply: say('Noted.') });
  const lane = engine.lane('Alpha');
  lane.script(state.reply, ...later, say('Went on.'));
  const { id } = await engine.create('Alpha');
  const thread = { engine, model, lane, id };
  await state.reach(thread);
  expect(engine.thread(id)).toMatchObject(state.shown);
  return thread;
}

/** The thread is back where it was, started nothing meanwhile, and its unfinished work can still go on. */
async function expectBack({ engine, lane, id }: RestingThread, state: RestingState, requests: number): Promise<void> {
  await engine.threads.list();
  const { status, statusNote, waitReason, lastTurn } = engine.thread(id);
  expect({ status, statusNote, waitReason, lastTurn }).toMatchObject({
    statusNote: undefined,
    waitReason: undefined,
    ...state.shown,
  });
  await until('nothing hides it in the file', async () => (await engine.stored()).resting?.[id] === undefined);
  await engine.get(IProjectStoreService).update(engine.projectId, { maxConcurrentThreads: 4 });
  expect(lane.requests()).toHaveLength(requests);
  if (state.goOn === 'retry') await engine.threads.retry(id);
  else await engine.prompt(id, 'go on');
  await until('it went on', () => lane.requests().length === requests + 1);
  await engine.untilStatus(id, 'idle');
  expect(lane.requests()).toHaveLength(requests + 1);
}

async function withdraw(engine: ProjectEngine, id: string, promptId: string): Promise<void> {
  expect((await engine.loop(id)).loop.cancel(promptId)?.canceled).toBe(true);
  await until('it is stored', async () => (await engine.stored()).queuedPrompts?.length === 0);
}

describe.for(STATES)('a thread that is $name is so again', (state) => {
  test('after a message that waited for a place was withdrawn', async ({ open, model }) => {
    const thread = await restingThread(open, model, state);
    const { engine, id } = thread;
    engine.lane('Beta').script(held('beta', say('Beta is ready.')));
    await engine.create('Beta');
    await model.hold('beta').reached();
    await engine.prompt(id, 'never mind');
    await until('it waits for a place', () => engine.thread(id).waitReason?.kind === 'slot');
    await withdraw(engine, id, 'never mind');
    await expectBack(thread, state, 1);
    model.hold('beta').release();
  });

  test('after a message that waited for a place was withdrawn after a restart', async ({ open, model }) => {
    const thread = await restingThread(open, model, state);
    const { engine, id } = thread;
    engine.lane('Beta').script(held('beta', say('Lost.')));
    engine.lane('Gamma').script(held('gamma', say('Gamma is ready.')));
    await engine.create('Beta');
    await model.hold('beta').reached();
    void engine.create('Gamma').catch(() => undefined);
    await until('Gamma waits', async () => (await engine.threads.list()).some(({ title }) => title === 'Gamma'));
    await engine.prompt(id, 'never mind');
    await until('it waits for a place', async () => {
      const stored = (await engine.stored()).threads.find((item) => item.id === id);
      return stored?.waitReason?.kind === 'slot';
    });
    await reopen(engine);
    await model.hold('gamma').reached();
    expect(engine.thread(id)).toMatchObject({ status: 'queued', waitReason: { kind: 'slot' } });
    await withdraw(engine, id, 'never mind');
    await expectBack(thread, state, 1);
    model.hold('gamma').release();
  });

  for (const restart of [false, true]) {
    test(`after a question${restart ? ' and a restart' : ' was answered'}`, async ({ open, model }) => {
      const thread = await restingThread(open, model, state);
      const { engine, id } = thread;
      const { id: question } = interactions.enqueue({
        kind: 'question',
        payload: { questions: [{ question: 'Which port?', options: [] }] },
        tags: { [INTERACTION_TAG_SESSION_ID]: engine.sessionId, [INTERACTION_TAG_AGENT_ID]: id },
      });
      const answer = () => interactions.respond(question, { answers: {} });
      await engine.untilStatus(id, 'waiting_on_you');
      expect(engine.thread(id).statusNote).toBe('Which port?');
      await until('it is stored', async () => (await engine.stored()).threads[0]!.status === 'waiting_on_you');
      if (restart) await reopen(engine, answer);
      else answer();
      await until('it is answered', () => engine.thread(id).status !== 'waiting_on_you');
      await expectBack(thread, state, 1);
    });

    test(`after a compaction and a message withdrawn meanwhile${restart ? ' and a restart' : ''}`, async ({ open, model }) => {
      const thread = await restingThread(open, model, state, [held('summary', say('Short.'))]);
      const { engine, id } = thread;
      await engine.threads.compact(id, { by: 'user' });
      await model.hold('summary').reached();
      expect(engine.thread(id)).toMatchObject(state.shown);
      await engine.prompt(id, 'never mind');
      await engine.untilStatus(id, 'queued');
      await withdraw(engine, id, 'never mind');
      if (restart) {
        await reopen(engine);
      } else {
        model.hold('summary').release();
        await until('it is compacted', () => !engine.threads.isCompacting(id));
      }
      await expectBack(thread, state, 2);
    });
  }
});

test('a message withdrawn while the thread asks leaves the question, and its answer brings the thread back', async ({ open, model }) => {
  const state = STATES.find(({ name }) => name === 'failed')!;
  const thread = await restingThread(open, model, state);
  const { engine, id } = thread;
  engine.lane('Beta').script(held('beta', say('Beta is ready.')));
  await engine.create('Beta');
  await model.hold('beta').reached();
  await engine.prompt(id, 'never mind');
  await engine.untilStatus(id, 'queued');
  const { id: question } = interactions.enqueue({
    kind: 'question',
    payload: { questions: [{ question: 'Which port?', options: [] }] },
    tags: { [INTERACTION_TAG_SESSION_ID]: engine.sessionId, [INTERACTION_TAG_AGENT_ID]: id },
  });
  await engine.untilStatus(id, 'waiting_on_you');
  await withdraw(engine, id, 'never mind');
  expect(engine.thread(id)).toMatchObject({ status: 'waiting_on_you', statusNote: 'Which port?' });
  interactions.respond(question, { answers: {} });
  await engine.untilStatus(id, 'failed');
  await expectBack(thread, state, 1);
  model.hold('beta').release();
});

test('of two messages that wake a stopped thread, one is withdrawn: the other still starts it', async ({ open, model }) => {
  const state = STATES.find(({ name }) => name === 'stopped')!;
  const { engine, lane, id } = await restingThread(open, model, state);
  engine.lane('Beta').script(held('beta', say('Beta is ready.')));
  const beta = await engine.create('Beta');
  await model.hold('beta').reached();
  await engine.prompt(id, 'never mind');
  await engine.prompt(id, 'this one');
  (await engine.loop(id)).loop.cancel('never mind');
  expect(engine.thread(id)).toMatchObject({ status: 'queued', waitReason: { kind: 'slot' } });
  model.hold('beta').release();
  await engine.untilStatus(beta.id, 'idle');
  await engine.untilStatus(id, 'idle');
  expect(lane.requests()).toHaveLength(2);
  expect(lane.requests()[1]!.rawBody).toContain('this one');
  expect(lane.requests()[1]!.rawBody).not.toContain('never mind');
});

test('what waited when a thread was stopped waits again after a later message was withdrawn', async ({ open, model }) => {
  const state = STATES.find(({ name }) => name === 'stopped')!;
  const waits = { ...state, reach: async (thread: RestingThread) => {
    await model.hold('first').reached();
    await thread.engine.prompt(thread.id, 'earlier');
    await state.reach(thread);
  } };
  const { engine, lane, id } = await restingThread(open, model, waits);
  engine.lane('Beta').script(held('beta', say('Beta is ready.')));
  const beta = await engine.create('Beta');
  await model.hold('beta').reached();
  await engine.prompt(id, 'never mind');
  await engine.untilStatus(id, 'queued');
  (await engine.loop(id)).loop.cancel('never mind');
  model.hold('beta').release();
  await engine.untilStatus(beta.id, 'idle');
  expect(engine.thread(id).status).toBe('stopped');
  expect(lane.requests()).toHaveLength(1);
  await engine.threads.retry(id);
  await engine.untilStatus(id, 'idle');
  expect(lane.requests()).toHaveLength(2);
  expect(lane.requests()[1]!.rawBody).toContain('earlier');
});

test('a file of the version before without what threads go back to is read; the last turn decides then', async ({ open, model }) => {
  const state = STATES.find(({ name }) => name === 'failed')!;
  const thread = await restingThread(open, model, state);
  const { engine, id } = thread;
  engine.lane('Beta').script(held('beta', say('Lost.')));
  engine.lane('Gamma').script(held('gamma', say('Gamma is ready.')));
  await engine.create('Beta');
  await model.hold('beta').reached();
  void engine.create('Gamma').catch(() => undefined);
  await until('Gamma waits', async () => (await engine.threads.list()).some(({ title }) => title === 'Gamma'));
  await engine.prompt(id, 'never mind');
  await until('it waits for a place', async () => {
    const stored = (await engine.stored()).threads.find((item) => item.id === id);
    return stored?.waitReason?.kind === 'slot';
  });
  await engine.restart((file) => {
    expect(file.resting?.[id]).toMatchObject({ status: 'failed', wokenBy: ['never mind'] });
    delete file.resting;
  });
  await getOrRestoreAgent(engine.session, MAIN_AGENT_ID);
  await model.hold('gamma').reached();
  await withdraw(engine, id, 'never mind');
  await expectBack(thread, state, 1);
  model.hold('gamma').release();
});

test('the status a thread chose for itself comes back when a question that was still open is answered', async ({ open, model }) => {
  const engine = await open();
  model.lane('main').unscripted({ reply: say('Noted.') });
  engine.lane('Alpha').script(call('WrapUp', { recap: 'All shipped.', status: 'done' }), held('end', say('Bye.')));
  const { id } = await engine.create('Alpha');
  await model.hold('end').reached();
  const { id: question } = interactions.enqueue({
    kind: 'question',
    payload: { questions: [{ question: 'Which port?', options: [] }] },
    tags: { [INTERACTION_TAG_SESSION_ID]: engine.sessionId, [INTERACTION_TAG_AGENT_ID]: id },
  });
  await engine.untilStatus(id, 'waiting_on_you');
  model.hold('end').release();
  await until('its turn ended', () => engine.thread(id).lastTurn?.outcome === 'completed');
  expect(engine.thread(id).status).toBe('waiting_on_you');
  interactions.respond(question, { answers: {} });
  await until('it is answered', () => engine.thread(id).status !== 'waiting_on_you');
  expect(engine.thread(id).status).toBe('done');
});

test('a usage limit behind a question is known while the project is closed', async ({ open, model }) => {
  const state = STATES.find(({ name }) => name === 'waiting for a usage limit')!;
  const thread = await restingThread(open, model, state);
  const { engine, id } = thread;
  const store = () => engine.get(IProjectStoreService);
  const { id: question } = interactions.enqueue({
    kind: 'question',
    payload: { questions: [{ question: 'Which port?', options: [] }] },
    tags: { [INTERACTION_TAG_SESSION_ID]: engine.sessionId, [INTERACTION_TAG_AGENT_ID]: id },
  });
  await until('it is stored', async () => (await engine.stored()).threads[0]!.status === 'waiting_on_you');
  expect(await store().threadCounts(engine.projectId)).toMatchObject({ waitingOnYou: 1, queued: 0 });
  await engine.shutDown();
  interactions.respond(question, { answers: {} });
  (engine as unknown as { boot(): void }).boot();
  expect(await store().threadCounts(engine.projectId)).toMatchObject({ waitingOnYou: 0, queued: 1 });
  expect(await store().usageLimitResetsAt(engine.projectId)).toBeGreaterThan(Date.now());
  engine.session = (await engine.get(ISessionManager).resume(engine.sessionId))!;
  await expectBack(thread, state, 1);
});

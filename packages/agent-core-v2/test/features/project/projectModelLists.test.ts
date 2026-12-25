import { mergeKimiConfig, until, type KimiConfig } from '@moonshot-ai/testkit/fixtures';
import {
  batch,
  call,
  disconnect,
  fakeModelConfig,
  held,
  httpError,
  networkError,
  say,
  withUsage,
  type FakeModel,
  type Lane,
  type ScriptedStep,
} from '@moonshot-ai/testkit/model';
import { describe, expect, test as base, vi } from 'vitest';

import { IProjectStoreService, type UpdateProjectInput } from '#/features/project/projectStore';
import type { ModelUse, ProjectActivity } from '#/features/project/projectTypes';
import { MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';

import { projectEngineFixtures, type ProjectEngine, type ProjectEngineFixtures } from './projectEngine';

const test = base.extend<ProjectEngineFixtures>(projectEngineFixtures());

const MINUTE = 60_000;
const quota = (retryAfterSeconds?: number) =>
  httpError(429, {
    type: 'exceeded_current_quota_error',
    message: 'You reached your usage limit',
    ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }),
  });
const FAILURES = {
  quota: () => quota(3600),
  unavailable: () => httpError(401, { message: 'Signed out' }),
  failed: () => httpError(503, { message: 'Try later' }),
} as const satisfies Record<string, () => ScriptedStep>;

/** Three models of three providers with three protocols, and a second model of the first provider. */
function config(model: FakeModel): KimiConfig {
  const efforts = { supportEfforts: ['low', 'medium', 'high'], defaultEffort: 'medium', capabilities: ['thinking'] };
  return [
    fakeModelConfig(model, { alias: 'alpha', modelName: 'alpha-model', ...efforts }),
    fakeModelConfig(model, { alias: 'beta', modelName: 'beta-model', type: 'anthropic', ...efforts }),
    fakeModelConfig(model, { alias: 'gamma', modelName: 'gamma-model', type: 'openai' }),
    { defaultModel: 'testkit', extra: { loop_control: { max_attempts_per_step: 1 } } },
  ].reduce((merged: KimiConfig, next: KimiConfig) => mergeKimiConfig(merged, next));
}

async function start(open: ProjectEngineFixtures['open'], model: FakeModel, settings: UpdateProjectInput): Promise<ProjectEngine> {
  await model.listen();
  const engine = await open({ config: config(model) });
  await update(engine, settings);
  return engine;
}

const update = (engine: ProjectEngine, settings: UpdateProjectInput) =>
  engine.get(IProjectStoreService).update(engine.projectId, settings);

const modelsOf = (lane: Lane) => lane.requests().map((request) => request.view.model?.replace('-model', ''));

const LISTS = { coordinatorModels: [{ model: 'alpha' }, { model: 'beta', to: 'low' }] } as const;

async function untilModel(engine: ProjectEngine, alias: string): Promise<void> {
  const main = await engine.loop(MAIN_AGENT_ID);
  await until(`the coordinator uses ${alias}`, () => main.data().modelAlias === alias);
}

async function mainIdle(engine: ProjectEngine): Promise<void> {
  const main = await engine.loop(MAIN_AGENT_ID);
  await until('the coordinator is idle', () => main.canDispatchImmediately());
}

async function coordinatorOf(engine: ProjectEngine): Promise<NonNullable<ProjectActivity['coordinator']>> {
  return (await engine.get(IProjectStoreService).activity(engine.projectId)).coordinator ?? {};
}

const switchesOf = (use: Pick<ModelUse, 'modelSwitches'>) =>
  (use.modelSwitches ?? []).map(({ from, to, reason }) => `${from}>${to} ${reason}`);

/** Lets the time pass for everything that compares times, but not for timers. */
function passTime(ms: number): void {
  const now = Date.now.bind(Date);
  const before = now();
  vi.spyOn(Date, 'now').mockImplementation(() => performance.now() - startedAt + before + ms);
  const startedAt = performance.now();
}

describe('threads whose role lists no models', () => {
  test('take the list of the project, with its fallback, and else that of the coordinator', async ({ open, model }) => {
    const engine = await start(open, model, {
      ...LISTS,
      defaultThreadModels: [{ model: 'gone' }, { model: 'beta', from: 'low', to: 'medium' }, { model: 'gamma' }],
    });
    model.lane(MAIN_AGENT_ID).unscripted({ reply: say('Noted.') });
    const lane = engine.lane('Alpha');
    lane.script(FAILURES.quota(), say('Finished.'));
    const { id, ...created } = await engine.create('Alpha', { thinking: 'high', role: 'writer' });
    expect(created).toMatchObject({ thinking: 'medium', movedThinking: { requested: 'high', used: 'medium' } });
    await engine.untilStatus(id, 'idle');
    expect(modelsOf(lane)).toEqual(['beta', 'gamma']);
    expect(switchesOf(engine.thread(id))).toEqual(['beta>gamma quota']);
    expect((await engine.create('By hand', { model: 'beta', autoStart: false })).roleModel).toBeNull();

    await update(engine, { defaultThreadModels: [] });
    expect(await engine.create('Beta', { autoStart: false })).toMatchObject({ model: 'alpha', roleModel: 'alpha' });
    await mainIdle(engine);
  });

  test('a level that the project sets without a model still counts', async ({ open, model }) => {
    const engine = await start(open, model, { ...LISTS, defaultThreadThinking: 'high' });
    expect(await engine.create('Alpha', { autoStart: false })).toMatchObject({ model: 'alpha', thinking: 'high' });
  });
});

describe('the coordinator', () => {
  test('takes the first model of the list that can be used, with its level', async ({ open, model }) => {
    const engine = await start(open, model, { coordinatorModels: [{ model: 'gone' }, { model: 'beta', to: 'low' }] });
    await untilModel(engine, 'beta');
    expect((await engine.loop(MAIN_AGENT_ID)).data().thinkingLevel).toBe('low');
  });

  for (const reason of ['quota', 'unavailable', 'failed'] as const) {
    test(`${reason}: the next model goes on in the same turn, and what waits in the queue waits on`, async ({ open, model }) => {
      const engine = await start(open, model, LISTS);
      await untilModel(engine, 'alpha');
      const lane = model.lane(MAIN_AGENT_ID);
      lane.script(batch(call('ThreadList', {})), held('fails', FAILURES[reason]()), held('beta', say('Here it is.')), say('And that.'));
      const ended: string[] = [];
      const main = await engine.loop(MAIN_AGENT_ID);
      main.loop.subscribe((event) => {
        if (event.type === 'turn.ended') ended.push(event.outcome.type);
      });
      await engine.prompt(MAIN_AGENT_ID, 'first-question');
      await model.hold('fails').reached();
      await engine.prompt(MAIN_AGENT_ID, 'second-question');
      model.hold('fails').release();
      await model.hold('beta').reached();
      expect(ended).toEqual([]);
      expect(main.data()).toMatchObject({ modelAlias: 'beta', thinkingLevel: 'low' });
      await until('the switch is stored', async () => switchesOf(await coordinatorOf(engine)).length === 1);
      expect(switchesOf(await coordinatorOf(engine))).toEqual([`alpha>beta ${reason}`]);
      model.hold('beta').release();
      await until('both are answered', () => ended.length === 2);
      expect(ended).toEqual(['done', 'done']);
      expect(modelsOf(lane)).toEqual(['alpha', 'alpha', 'beta', 'beta']);
      const count = (text: string) => lane.requests().map((request) => request.rawBody.split(text).length - 1);
      expect(count('first-question')).toEqual([1, 1, 1, 1]);
      expect(count('second-question')).toEqual([0, 0, 0, 1]);
      await mainIdle(engine);
    });

    test(`${reason}: a restart in the middle keeps the model, the turn and the queue`, async ({ open, model }) => {
      const engine = await start(open, model, LISTS);
      await untilModel(engine, 'alpha');
      const lane = model.lane(MAIN_AGENT_ID);
      lane.script(FAILURES[reason](), held('beta', say('Lost.')), say('Both answers.'));
      await engine.prompt(MAIN_AGENT_ID, 'first-question');
      await model.hold('beta').reached();
      await engine.prompt(MAIN_AGENT_ID, 'second-question');
      await until('all is stored', async () => {
        const file = await engine.stored();
        return file.coordinator?.model === 'beta' && file.queuedPrompts?.length === 1;
      });
      await engine.restart();
      const last = await lane.waitForRequest(2);
      await mainIdle(engine);
      expect(modelsOf(lane)).toEqual(['alpha', 'beta', 'beta']);
      for (const text of ['first-question', 'second-question']) expect(last.rawBody.split(text)).toHaveLength(2);
      expect(switchesOf(await coordinatorOf(engine))).toEqual([`alpha>beta ${reason}`]);
    });
  }

  test('an answer that breaks off is given again by the next model, and only that one is kept', async ({ open, model }) => {
    const engine = await start(open, model, LISTS);
    await untilModel(engine, 'alpha');
    const lane = model.lane(MAIN_AGENT_ID);
    lane.script(disconnect(say(['The first half ', 'of it '])), say('The whole of it.'));
    await engine.prompt(MAIN_AGENT_ID, 'question');
    await lane.waitForRequest(1);
    await mainIdle(engine);
    expect(modelsOf(lane)).toEqual(['alpha', 'beta']);
    const answers = (await engine.loop(MAIN_AGENT_ID)).history().filter(({ role }) => role === 'assistant');
    expect(answers.map(({ content }) => content)).toEqual([[{ type: 'text', text: 'The whole of it.' }]]);
  });

  test('fails like in any chat when no model is left, and works again after that', async ({ open, model }) => {
    const engine = await start(open, model, LISTS);
    await untilModel(engine, 'alpha');
    const lane = model.lane(MAIN_AGENT_ID);
    lane.script(FAILURES.failed(), FAILURES.unavailable(), say('Again.'));
    const ended: string[] = [];
    (await engine.loop(MAIN_AGENT_ID)).loop.subscribe((event) => {
      if (event.type === 'turn.ended') ended.push(event.outcome.type);
    });
    await engine.prompt(MAIN_AGENT_ID, 'question');
    await until('it failed', () => ended.length === 1);
    expect(ended).toEqual(['failed']);
    await engine.prompt(MAIN_AGENT_ID, 'again');
    await until('it answered', () => ended.length === 2);
    expect(ended[1]).toBe('done');
    expect(modelsOf(lane)).toEqual(['alpha', 'beta', 'beta']);
    await mainIdle(engine);
  });

  test('a model picked in the chat has no fallback until the project setting changes', async ({ open, model }) => {
    const engine = await start(open, model, LISTS);
    await untilModel(engine, 'alpha');
    const lane = model.lane(MAIN_AGENT_ID);
    lane.script(FAILURES.failed(), FAILURES.failed(), say('From the list.'));
    const main = await engine.loop(MAIN_AGENT_ID);
    await main.setModel('beta');
    await engine.prompt(MAIN_AGENT_ID, 'one');
    await until('it failed', () => lane.requests().length === 1);
    await mainIdle(engine);
    expect(switchesOf(await coordinatorOf(engine))).toEqual([]);

    await engine.restart();
    await mainIdle(engine);
    await update(engine, { name: 'Another name' });
    expect((await engine.loop(MAIN_AGENT_ID)).data().modelAlias).toBe('beta');
    await update(engine, { coordinatorModels: [{ model: 'alpha' }, { model: 'gamma' }] });
    await untilModel(engine, 'alpha');
    await engine.prompt(MAIN_AGENT_ID, 'two');
    await until('it answered', () => lane.requests().length === 3);
    await mainIdle(engine);
    expect(modelsOf(lane)).toEqual(['beta', 'alpha', 'gamma']);
  });
});

describe('when the conversation has to be compacted first', () => {
  const full = (text: string) => withUsage({ input: 60_000, output: 100 }, say(text));

  async function startSmall(open: ProjectEngineFixtures['open'], model: FakeModel): Promise<ProjectEngine> {
    await model.listen();
    const small = fakeModelConfig(model, { alias: 'small', modelName: 'small-model', maxContextSize: 64_000 });
    const engine = await open({ config: mergeKimiConfig(config(model), { ...small, defaultModel: 'testkit' }) });
    await update(engine, { coordinatorModels: [{ model: 'small' }, { model: 'beta' }] });
    await untilModel(engine, 'small');
    return engine;
  }

  test('the coordinator goes on with the next model when the summary fails', async ({ open, model }) => {
    const engine = await startSmall(open, model);
    const lane = model.lane(MAIN_AGENT_ID);
    const summaries = model.lane('compaction');
    lane.script(full('Much.'), say('Finished.'));
    summaries.script(FAILURES.quota());
    await engine.prompt(MAIN_AGENT_ID, 'much-text');
    await until('it is full', () => lane.requests().length === 1);
    await mainIdle(engine);
    await engine.prompt(MAIN_AGENT_ID, 'finish-it');
    const last = await lane.waitForRequest(1);
    await mainIdle(engine);
    expect([modelsOf(summaries), modelsOf(lane)]).toEqual([['small'], ['small', 'beta']]);
    expect(last.rawBody.split('finish-it')).toHaveLength(2);
    expect(switchesOf(await coordinatorOf(engine))).toEqual(['small>beta quota']);
  });

  test('a thread does so too', async ({ open, model }) => {
    const engine = await startSmall(open, model);
    model.lane(MAIN_AGENT_ID).unscripted({ reply: say('Noted.') });
    const lane = engine.lane('Alpha');
    lane.script(full('Much.'), FAILURES.quota(), say('Finished.'));
    const { id } = await engine.create('Alpha');
    await engine.untilStatus(id, 'idle');
    await engine.prompt(id, 'finish-it');
    await until('it is finished', () => lane.requests().length === 3 && engine.thread(id).status === 'idle');
    expect(modelsOf(lane)).toEqual(['small', 'small', 'beta']);
    expect(lane.requests().at(-1)!.rawBody.split('finish-it')).toHaveLength(2);
    await mainIdle(engine);
  });
});

describe('back to the preferred model', () => {
  test.afterEach(() => {
    vi.restoreAllMocks();
  });

  /** One thread and the coordinator behave alike. */
  const agents = [
    {
      name: 'a thread',
      tool: () => call('TurnProgress', { items: [] }),
      begin: async (engine: ProjectEngine, model: FakeModel) => {
        model.lane(MAIN_AGENT_ID).unscripted({ reply: say('Noted.') });
        const lane = engine.lane('Alpha');
        return { lane, first: async () => (await engine.create('Alpha')).id };
      },
      use: async (engine: ProjectEngine, id: string) => engine.thread(id),
      idle: (engine: ProjectEngine, id: string) => until('it is idle', () => engine.thread(id).status === 'idle'),
    },
    {
      name: 'the coordinator',
      tool: () => call('ThreadList', {}),
      begin: async (engine: ProjectEngine, model: FakeModel) => ({
        lane: model.lane(MAIN_AGENT_ID),
        first: async () => {
          await engine.prompt(MAIN_AGENT_ID, 'turn-0');
          return MAIN_AGENT_ID;
        },
      }),
      use: (engine: ProjectEngine) => coordinatorOf(engine),
      idle: (engine: ProjectEngine) => mainIdle(engine),
    },
  ] as const;

  for (const agent of agents) {
    test(`${agent.name}: after 15 minutes, only between turns, and with growing pauses when it fails again`, async ({ open, model }) => {
      const engine = await start(open, model, { coordinatorModels: [{ model: 'alpha' }, { model: 'beta' }] });
      await untilModel(engine, 'alpha');
      const { lane, first } = await agent.begin(engine, model);
      const turn = async (id: string, name: string, ...steps: ScriptedStep[]) => {
        const requests = lane.requests().length + steps.length;
        lane.script(...steps);
        await engine.prompt(id, name);
        await until(`${name} is answered`, () => lane.requests().length === requests);
        await agent.idle(engine, id);
        return modelsOf(lane).slice(-steps.length);
      };
      lane.script(FAILURES.failed(), say('0'));
      const id = await first();
      await until('the first turn is over', () => lane.requests().length === 2);
      await agent.idle(engine, id);

      expect(await turn(id, 'turn-1', say('1'))).toEqual(['beta']);
      passTime(16 * MINUTE);
      expect(await turn(id, 'turn-2', FAILURES.failed(), say('2'))).toEqual(['alpha', 'beta']);
      passTime(16 * MINUTE);
      expect(await turn(id, 'turn-3', say('3'))).toEqual(['beta']);
      passTime(15 * MINUTE);
      expect(await turn(id, 'turn-4', batch(agent.tool()), say('4'))).toEqual(['alpha', 'alpha']);
      const expected = ['alpha>beta failed', 'beta>alpha restored', 'alpha>beta failed', 'beta>alpha restored'];
      await until('it is stored', async () => switchesOf(await agent.use(engine, id)).length === expected.length);
      expect(switchesOf(await agent.use(engine, id))).toEqual(expected);

      // It finished a turn, so the pauses begin anew.
      expect(await turn(id, 'turn-5', FAILURES.failed(), say('5'))).toEqual(['alpha', 'beta']);
      passTime(16 * MINUTE);
      expect(await turn(id, 'turn-6', say('6'))).toEqual(['alpha']);
      await mainIdle(engine);
    });

    test(`${agent.name}: when the known reset has passed, also after a restart`, async ({ open, model }) => {
      const engine = await start(open, model, { coordinatorModels: [{ model: 'alpha' }, { model: 'beta' }] });
      await untilModel(engine, 'alpha');
      const { lane, first } = await agent.begin(engine, model);
      lane.script(quota(3600), say('0'), say('1'), say('2'));
      const id = await first();
      await until('the first turn is over', () => lane.requests().length === 2);
      await agent.idle(engine, id);
      await mainIdle(engine);
      await engine.restart();
      await engine.threads.list();
      for (const [index, minutes] of [30, 31].entries()) {
        passTime(minutes * MINUTE);
        await engine.prompt(id, `later-${String(index)}`);
        await until('it answered', () => lane.requests().length === 3 + index);
        await agent.idle(engine, id);
      }
      expect(modelsOf(lane)).toEqual(['alpha', 'beta', 'beta', 'alpha']);
      await mainIdle(engine);
    });
  }

  test('a thread that began with a later model returns too; one with a model set by hand stays', async ({ open, model }) => {
    const engine = await start(open, model, { coordinatorModels: [{ model: 'alpha' }, { model: 'beta' }] });
    model.lane(MAIN_AGENT_ID).unscripted({ reply: say('Noted.') });
    engine.lane('One').script(quota(600), say('Done.'));
    const one = await engine.create('One');
    await engine.untilStatus(one.id, 'idle');
    model.expectCacheBreak('another thread of the same chat');
    const two = engine.lane('Two');
    two.script(say('Done.'), say('Later.'));
    const { id } = await engine.create('Two');
    await engine.untilStatus(id, 'idle');
    await engine.threads.configure(one.id, { model: 'gamma' });
    passTime(11 * MINUTE);
    engine.lane('One').script(say('Later.'));
    await engine.prompt(one.id, 'more-one');
    await engine.prompt(id, 'more-two');
    await until('both answered', () => two.requests().length === 2 && engine.lane('One').requests().length === 3);
    expect(modelsOf(two)).toEqual(['beta', 'alpha']);
    expect(modelsOf(engine.lane('One')).at(-1)).toBe('gamma');
    await until('all is idle', () => [one.id, id].every((thread) => engine.thread(thread).status === 'idle'));
    await mainIdle(engine);
  });
});

describe('without a connection', () => {
  const offline = (engine: ProjectEngine, id: string) =>
    until('the thread is offline', () => engine.thread(id).waitReason?.kind === 'offline');

  test('a thread waits with the model it had, reports nothing, and goes on when the user retries', async ({ open, model }) => {
    const engine = await start(open, model, { ...LISTS, maxConcurrentThreads: 1 });
    model.lane(MAIN_AGENT_ID).unscripted({ reply: say('Noted.') });
    const lane = engine.lane('Alpha');
    lane.script(networkError(), networkError(), networkError(), networkError(), say('Finished.'));
    const { id } = await engine.create('Alpha');
    await offline(engine, id);
    expect(engine.thread(id)).toMatchObject({ status: 'queued', model: 'alpha', roleModel: 'alpha', waitReason: { retryAt: expect.any(Number) } });
    expect(engine.thread(id).lastTurn).toBeUndefined();
    expect(engine.thread(id).modelSwitches).toBeUndefined();
    expect(engine.threads.startsByItself()).toBe(true);
    await until('it is stored', async () => (await engine.stored()).threads[0]?.waitReason?.kind === 'offline');
    await expect(update(engine, { workspacePath: engine.home.home })).rejects.toThrow('while a thread is working');

    // Its place is free meanwhile, and it takes one again.
    engine.lane('Beta').script(say('Done.'));
    const other = await engine.create('Beta');
    await engine.untilStatus(other.id, 'idle');

    await engine.threads.retry(id);
    await until('it tried again', () => lane.requests().length === 4);
    await offline(engine, id);
    await engine.prompt(id, 'are-you-there');
    lane.script(say('Yes.'));
    await until('all is answered', () => lane.requests().length === 6 && engine.thread(id).status === 'idle');
    expect(modelsOf(lane)).toEqual(['alpha', 'beta', 'alpha', 'beta', 'alpha', 'alpha']);
    expect(engine.thread(id)).toMatchObject({ lastTurn: { outcome: 'completed' }, usage: { turns: 2 } });
    expect(engine.thread(id).modelPauses).toBeUndefined();
    await mainIdle(engine);
    const reports = (await engine.messaging.listMessages()).filter(({ from, report }) => from === id && report !== undefined);
    expect(reports.map(({ report }) => report?.outcome)).toEqual(['completed', 'completed']);
  });

  test('Stop ends the wait of a thread', async ({ open, model }) => {
    const engine = await start(open, model, LISTS);
    model.lane(MAIN_AGENT_ID).unscripted({ reply: say('Noted.') });
    engine.lane('Alpha').script(networkError(), networkError());
    const { id } = await engine.create('Alpha');
    await offline(engine, id);
    await engine.threads.stop(id, { by: 'user' });
    await until('the turn is over', async () => (await engine.loop(id)).snapshot().state === 'idle');
    expect(engine.thread(id)).toMatchObject({ status: 'stopped', lastTurn: { by: 'user' } });
    expect(engine.thread(id).waitReason).toBeUndefined();
    await mainIdle(engine);
    expect(engine.lane('Alpha').requests()).toHaveLength(2);
  });

  test('threads that waited when the app was closed go on by themselves, one after the other', async ({ open, model }) => {
    const engine = await start(open, model, LISTS);
    model.lane(MAIN_AGENT_ID).unscripted({ reply: say('Noted.') });
    const ids: string[] = [];
    for (const title of ['Alpha', 'Beta', 'Gamma']) {
      engine.lane(title).script(networkError(), networkError(), title === 'Alpha' ? held('first', say('Finished.')) : say('Finished.'));
      const { id } = await engine.create(title);
      ids.push(id);
      await offline(engine, id);
    }
    await mainIdle(engine);
    await until('all is stored', async () => (await engine.stored()).threads.every(({ status }) => status === 'queued'));
    await engine.restart();
    await engine.threads.list();
    await model.hold('first').reached();
    expect(engine.lane('Beta').requests()).toHaveLength(2);
    expect(ids.slice(1).map((id) => engine.thread(id).waitReason?.kind)).toEqual(['offline', 'offline']);
    model.hold('first').release();
    for (const id of ids) await engine.untilStatus(id, 'idle');
    for (const title of ['Alpha', 'Beta', 'Gamma']) {
      expect(engine.lane(title).requests()).toHaveLength(3);
      expect(engine.lane(title).requests().at(-1)!.rawBody.split(`Do ${title}.`)).toHaveLength(2);
    }
    await mainIdle(engine);
  });

  test('a thread waits also with a single model, one set by hand, or another model of the same provider only', async ({ open, model }) => {
    const engine = await start(open, model, { coordinatorModels: [{ model: 'alpha' }] });
    model.lane(MAIN_AGENT_ID).unscripted({ reply: say('Noted.') });
    engine.lane('Alpha').script(networkError());
    engine.lane('By hand').script(networkError());
    const ids = [(await engine.create('Alpha')).id, (await engine.create('By hand', { model: 'gamma' })).id];
    for (const id of ids) await offline(engine, id);
    expect(ids.map((id) => engine.thread(id).model)).toEqual(['alpha', 'gamma']);
    for (const id of ids) await engine.threads.stop(id, { by: 'user' });
    await mainIdle(engine);
  });

  test('the coordinator waits in the same turn, shows it, and goes on at a retry or a message', async ({ open, model }) => {
    const engine = await start(open, model, LISTS);
    await untilModel(engine, 'alpha');
    const lane = model.lane(MAIN_AGENT_ID);
    lane.script(networkError(), networkError(), networkError(), networkError(), say('First.'), say('Second.'));
    const ended: string[] = [];
    (await engine.loop(MAIN_AGENT_ID)).loop.subscribe((event) => {
      if (event.type === 'turn.ended') ended.push(event.outcome.type);
    });
    const told: string[] = [];
    engine.get(IProjectStoreService).onDidChangeProject(({ areas }) => told.push(...areas));
    expect(engine.threads.retryCoordinator()).toBe(false);
    const waits = async () => (await coordinatorOf(engine)).waitReason?.kind === 'offline';
    await engine.prompt(MAIN_AGENT_ID, 'first-question');
    await until('it waits', waits);
    await until('open clients hear of it', () => told.includes('threads'));
    expect((await engine.loop(MAIN_AGENT_ID)).data().modelAlias).toBe('alpha');
    expect(engine.threads.retryCoordinator()).toBe(true);
    await until('it tried again', () => lane.requests().length === 4);
    await until('it waits again', waits);
    await engine.prompt(MAIN_AGENT_ID, 'second-question');
    await until('both are answered', () => ended.length === 2);
    expect(ended).toEqual(['done', 'done']);
    expect(lane.requests().map((request) => request.rawBody.split('first-question').length - 1)).toEqual([1, 1, 1, 1, 1, 1]);
    await until('it waits no more', async () => (await coordinatorOf(engine)).waitReason === undefined);
    expect(switchesOf(await coordinatorOf(engine))).toEqual([]);
    await mainIdle(engine);
  });

  test('the coordinator can be stopped while it waits', async ({ open, model }) => {
    const engine = await start(open, model, LISTS);
    await untilModel(engine, 'alpha');
    model.lane(MAIN_AGENT_ID).script(networkError(), networkError());
    await engine.prompt(MAIN_AGENT_ID, 'question');
    await until('it waits', async () => (await coordinatorOf(engine)).waitReason?.kind === 'offline');
    (await engine.loop(MAIN_AGENT_ID)).cancel();
    await mainIdle(engine);
    await until('it waits no more', async () => (await coordinatorOf(engine)).waitReason === undefined);
    expect(engine.threads.retryCoordinator()).toBe(false);
  });

  test('the coordinator goes on with its turn after a restart', async ({ open, model }) => {
    const engine = await start(open, model, LISTS);
    await untilModel(engine, 'alpha');
    const lane = model.lane(MAIN_AGENT_ID);
    lane.script(networkError(), networkError());
    await engine.prompt(MAIN_AGENT_ID, 'unanswered-one');
    await until('it waits', async () => (await coordinatorOf(engine)).waitReason?.kind === 'offline');
    await engine.restart();
    lane.script(say('Here it is.'));
    const last = await lane.waitForRequest(2);
    await mainIdle(engine);
    expect(last.rawBody.split('unanswered-one')).toHaveLength(2);
    expect((await engine.loop(MAIN_AGENT_ID)).data().modelAlias).toBe('alpha');
    await until('it waits no more', async () => (await coordinatorOf(engine)).waitReason === undefined);
  });
});

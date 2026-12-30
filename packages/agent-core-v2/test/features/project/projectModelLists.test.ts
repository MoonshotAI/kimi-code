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
import type { ProjectActivity } from '#/features/project/projectTypes';
import { MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';

import { projectEngineFixtures, type ProjectEngine, type ProjectEngineFixtures } from './projectEngine';

const test = base.extend<ProjectEngineFixtures>(projectEngineFixtures());

const quota = (retryAfterSeconds?: number) =>
  httpError(429, {
    type: 'exceeded_current_quota_error',
    message: 'You reached your usage limit',
    ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }),
  });
const FAILURES = {
  quota: () => quota(3600),
  exhausted: () => httpError(429, { type: 'insufficient_quota', code: 'insufficient_quota', message: 'insufficient quota: plan depleted' }),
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

describe('threads whose role lists no models', () => {
  test('take the model of defaultThreadModels, else that of the coordinator, and never switch on failure', async ({ open, model }) => {
    const engine = await start(open, model, {
      ...LISTS,
      defaultThreadModels: [{ model: 'beta', from: 'low', to: 'medium' }, { model: 'gamma' }],
    });
    model.lane(MAIN_AGENT_ID).unscripted({ reply: say('Noted.') });
    const lane = engine.lane('Alpha');
    lane.script(FAILURES.exhausted());
    const { id, ...created } = await engine.create('Alpha', { thinking: 'high', role: 'writer' });
    expect(created).toMatchObject({ model: 'beta', thinking: 'medium', movedThinking: { requested: 'high', used: 'medium' } });
    await engine.untilStatus(id, 'queued');
    await until('the failed turn is recorded', () => engine.thread(id).lastTurn?.outcome === 'failed');
    expect(engine.thread(id)).toMatchObject({ model: 'beta', lastTurn: { outcome: 'failed' } });
    expect(engine.thread(id).lastTurn?.reason).toContain('insufficient quota: plan depleted');
    expect(engine.thread(id).modelSwitches).toBeUndefined();
    expect(modelsOf(lane)).toEqual(['beta']);
    expect(engine.threads.startsByItself()).toBe(false);
    expect((await engine.create('By hand', { model: 'gamma', autoStart: false })).model).toBe('gamma');

    await update(engine, { defaultThreadModels: [] });
    expect(await engine.create('Beta', { autoStart: false })).toMatchObject({ model: 'alpha' });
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
    test(`${reason}: a failing model is never switched, the turn fails with its error, and the next turn keeps it`, async ({ open, model }) => {
      const engine = await start(open, model, LISTS);
      await untilModel(engine, 'alpha');
      const lane = model.lane(MAIN_AGENT_ID);
      lane.script(batch(call('ThreadList', {})), FAILURES[reason](), say('Answered after retry.'));
      const ended: string[] = [];
      const errors: string[] = [];
      const main = await engine.loop(MAIN_AGENT_ID);
      const setModel = vi.spyOn(main, 'setModel');
      main.loop.subscribe((event) => {
        if (event.type === 'turn.ended') {
          ended.push(event.outcome.type);
          if (event.outcome.type === 'failed') errors.push(String((event.outcome.error as Error | undefined)?.message ?? ''));
        }
      });
      await engine.prompt(MAIN_AGENT_ID, 'first-question');
      await until('it failed', () => ended.length === 1);
      expect(ended).toEqual(['failed']);
      expect(main.data()).toMatchObject({ modelAlias: 'alpha' });
      expect(main.data().thinkingLevel).not.toBe('low');
      expect(setModel).not.toHaveBeenCalled();
      expect((await coordinatorOf(engine)).modelSwitches).toBeUndefined();
      if (reason === 'quota') expect(errors[0]).toBeTruthy();

      await engine.prompt(MAIN_AGENT_ID, 'second-question');
      await until('it answered on the same model', () => ended.length === 2);
      expect(ended).toEqual(['failed', 'done']);
      expect(modelsOf(lane)).toEqual(['alpha', 'alpha', 'alpha']);
      expect(setModel).not.toHaveBeenCalled();
      await mainIdle(engine);
      setModel.mockRestore();
    });
  }

  test('a restart after a failed turn keeps the model and never switches it later', async ({ open, model }) => {
    const engine = await start(open, model, LISTS);
    await untilModel(engine, 'alpha');
    const lane = model.lane(MAIN_AGENT_ID);
    lane.script(FAILURES.failed());
    const ended: string[] = [];
    (await engine.loop(MAIN_AGENT_ID)).loop.subscribe((event) => {
      if (event.type === 'turn.ended') ended.push(event.outcome.type);
    });
    await engine.prompt(MAIN_AGENT_ID, 'first-question');
    await until('it failed', () => ended.length === 1);
    expect(ended).toEqual(['failed']);
    await engine.restart();
    await mainIdle(engine);
    lane.script(say('After restart.'));
    await engine.prompt(MAIN_AGENT_ID, 'second-question');
    await until('it answered after restart', () => lane.requests().length === 2);
    await mainIdle(engine);
    expect((await engine.loop(MAIN_AGENT_ID)).data().modelAlias).toBe('alpha');
    expect(modelsOf(lane)).toEqual(['alpha', 'alpha']);
    expect((await coordinatorOf(engine)).modelSwitches).toBeUndefined();
  });

  test('an answer that breaks off on a lost connection waits on the same model and goes on with it', async ({ open, model }) => {
    const engine = await start(open, model, LISTS);
    await untilModel(engine, 'alpha');
    const lane = model.lane(MAIN_AGENT_ID);
    lane.script(disconnect(say(['The first half ', 'of it '])));
    await engine.prompt(MAIN_AGENT_ID, 'question');
    await until('it waits for a connection', async () => (await coordinatorOf(engine)).waitReason?.kind === 'offline');
    expect((await engine.loop(MAIN_AGENT_ID)).data().modelAlias).toBe('alpha');
    lane.script(say('The whole answer.'));
    expect(engine.threads.retryCoordinator()).toBe(true);
    await mainIdle(engine);
    expect((await engine.loop(MAIN_AGENT_ID)).data().modelAlias).toBe('alpha');
    expect(new Set(modelsOf(lane))).toEqual(new Set(['alpha']));
    expect((await coordinatorOf(engine)).modelSwitches).toBeUndefined();
  });

  test('fails like in any chat, keeps the model, and works again on a later prompt', async ({ open, model }) => {
    const engine = await start(open, model, LISTS);
    await untilModel(engine, 'alpha');
    const lane = model.lane(MAIN_AGENT_ID);
    lane.script(FAILURES.failed(), say('Again.'));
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
    expect(modelsOf(lane)).toEqual(['alpha', 'alpha']);
    await mainIdle(engine);
  });

  test('a model picked in the chat never falls back, and a change of the coordinator model setting applies', async ({ open, model }) => {
    const engine = await start(open, model, LISTS);
    await untilModel(engine, 'alpha');
    const lane = model.lane(MAIN_AGENT_ID);
    lane.script(FAILURES.failed());
    const ended: string[] = [];
    const main = await engine.loop(MAIN_AGENT_ID);
    main.loop.subscribe((event) => {
      if (event.type === 'turn.ended') ended.push(event.outcome.type);
    });
    await main.setModel('gamma');
    await engine.prompt(MAIN_AGENT_ID, 'one');
    await until('it failed', () => ended.length === 1);
    expect(main.data().modelAlias).toBe('gamma');
    expect((await coordinatorOf(engine)).modelSwitches).toBeUndefined();

    await engine.restart();
    await mainIdle(engine);
    await update(engine, { name: 'Another name' });
    expect((await engine.loop(MAIN_AGENT_ID)).data().modelAlias).toBe('gamma');
    await update(engine, { coordinatorModels: [{ model: 'alpha' }, { model: 'gamma' }] });
    await untilModel(engine, 'alpha');
    lane.script(say('From alpha.'));
    await engine.prompt(MAIN_AGENT_ID, 'two');
    await until('it answered', () => lane.requests().length === 2);
    expect(modelsOf(lane)).toEqual(['gamma', 'alpha']);
    await mainIdle(engine);
  });
});

describe('when compaction or usage limits fail', () => {
  const full = (text: string) => withUsage({ input: 60_000, output: 100 }, say(text));

  async function startSmall(open: ProjectEngineFixtures['open'], model: FakeModel): Promise<ProjectEngine> {
    await model.listen();
    const small = fakeModelConfig(model, { alias: 'small', modelName: 'small-model', maxContextSize: 68_000 });
    const engine = await open({ config: mergeKimiConfig(config(model), { ...small, defaultModel: 'testkit' }) });
    await update(engine, { coordinatorModels: [{ model: 'small' }, { model: 'beta' }] });
    await untilModel(engine, 'small');
    return engine;
  }

  test('a failed compaction summary on quota never moves the coordinator to another model', async ({ open, model }) => {
    const engine = await startSmall(open, model);
    const lane = model.lane(MAIN_AGENT_ID);
    const summaries = model.lane('compaction');
    lane.script(full('Much.'));
    summaries.script(FAILURES.exhausted());
    await engine.prompt(MAIN_AGENT_ID, 'much-text');
    await until('the first turn answered', () => lane.requests().length === 1);
    await mainIdle(engine);
    const ended: string[] = [];
    (await engine.loop(MAIN_AGENT_ID)).loop.subscribe((event) => {
      if (event.type === 'turn.ended') ended.push(event.outcome.type);
    });
    await engine.prompt(MAIN_AGENT_ID, 'finish-it');
    await until('the second turn ended', () => ended.length === 1);
    await mainIdle(engine);
    expect((await engine.loop(MAIN_AGENT_ID)).data().modelAlias).toBe('small');
    expect(modelsOf(lane)).toEqual(['small']);
    expect(modelsOf(summaries)).toEqual(['small']);
    expect((await coordinatorOf(engine)).modelSwitches).toBeUndefined();
  });

  test('a thread keeps its model through a failed turn and never leaves its usage-limit wait for another model', async ({ open, model }) => {
    const engine = await start(open, model, { ...LISTS, defaultThreadModels: [{ model: 'alpha' }, { model: 'beta' }] });
    model.lane(MAIN_AGENT_ID).unscripted({ reply: say('Noted.') });
    const lane = engine.lane('Alpha');
    lane.script(FAILURES.exhausted());
    const { id } = await engine.create('Alpha');
    await until('it waits for usage limit', () => engine.thread(id).waitReason?.kind === 'usage_limit');
    expect(engine.thread(id)).toMatchObject({ status: 'queued', model: 'alpha' });
    expect(engine.thread(id).lastTurn?.outcome).toBe('failed');

    await update(engine, { defaultThreadModels: [{ model: 'beta' }, { model: 'gamma' }] });
    await engine.threads.list();
    expect(engine.thread(id).waitReason?.kind).toBe('usage_limit');
    expect(engine.thread(id).model).toBe('alpha');
    expect(modelsOf(lane)).toEqual(['alpha']);
    expect(engine.thread(id).modelSwitches).toBeUndefined();
    await mainIdle(engine);
  });
});

describe('never returning to an earlier model between turns', () => {
  test('the coordinator stays on a manually chosen model on new turns even when list models are usable again', async ({ open, model }) => {
    const engine = await start(open, model, { coordinatorModels: [{ model: 'alpha' }, { model: 'beta' }] });
    await untilModel(engine, 'alpha');
    const main = await engine.loop(MAIN_AGENT_ID);
    await main.setModel('beta');
    const lane = model.lane(MAIN_AGENT_ID);
    lane.script(say('First.'), say('Second.'));
    await engine.prompt(MAIN_AGENT_ID, 'one');
    await until('first answered', () => lane.requests().length === 1 && main.canDispatchImmediately());
    await engine.prompt(MAIN_AGENT_ID, 'two');
    await until('second answered', () => lane.requests().length === 2 && main.canDispatchImmediately());
    expect(modelsOf(lane)).toEqual(['beta', 'beta']);
    expect(main.data().modelAlias).toBe('beta');
  });
});

describe('without a connection', () => {
  const offline = (engine: ProjectEngine, id: string) =>
    until('the thread is offline', () => engine.thread(id).waitReason?.kind === 'offline');

  test('a thread waits with the model it had, reports nothing, and goes on when the user retries', async ({ open, model }) => {
    const engine = await start(open, model, { ...LISTS, maxConcurrentThreads: 1 });
    model.lane(MAIN_AGENT_ID).unscripted({ reply: say('Noted.') });
    const lane = engine.lane('Alpha');
    lane.script(networkError(), networkError(), say('Yes.'));
    const { id } = await engine.create('Alpha');
    await offline(engine, id);
    expect(engine.thread(id)).toMatchObject({ status: 'queued', model: 'alpha', waitReason: { retryAt: expect.any(Number) } });
    expect(engine.thread(id).lastTurn).toBeUndefined();
    expect(engine.thread(id).modelSwitches).toBeUndefined();
    expect(engine.threads.startsByItself()).toBe(true);
    await until('it is stored', async () => (await engine.stored()).threads[0]?.waitReason?.kind === 'offline');
    await expect(update(engine, { workspacePath: engine.home.home })).rejects.toThrow('while a thread is working');

    engine.lane('Beta').script(say('Done.'));
    const other = await engine.create('Beta');
    await engine.untilStatus(other.id, 'idle');

    await engine.threads.retry(id);
    await until('it tried again on alpha', () => lane.requests().length === 2);
    await offline(engine, id);
    await engine.threads.retry(id);
    await until('it finished on alpha', () => engine.thread(id).status === 'idle' && lane.requests().length === 3);
    await settledThreads(engine);
    expect(new Set(modelsOf(lane))).toEqual(new Set(['alpha']));
    expect(engine.thread(id).model).toBe('alpha');
    expect(engine.thread(id).modelSwitches).toBeUndefined();
    await mainIdle(engine);
  });

  test('Stop ends the wait of a thread', async ({ open, model }) => {
    const engine = await start(open, model, LISTS);
    model.lane(MAIN_AGENT_ID).unscripted({ reply: say('Noted.') });
    engine.lane('Alpha').script(networkError());
    const { id } = await engine.create('Alpha');
    await offline(engine, id);
    await engine.threads.stop(id, { by: 'user' });
    await until('the turn is over', async () => (await engine.loop(id)).snapshot().state === 'idle');
    expect(engine.thread(id)).toMatchObject({ status: 'stopped', lastTurn: { by: 'user' } });
    expect(engine.thread(id).waitReason).toBeUndefined();
    await mainIdle(engine);
    expect(engine.lane('Alpha').requests()).toHaveLength(1);
  });

  test('threads that waited when the app was closed go on by themselves, one after the other, on their own models', async ({ open, model }) => {
    const engine = await start(open, model, LISTS);
    model.lane(MAIN_AGENT_ID).unscripted({ reply: say('Noted.') });
    const ids: string[] = [];
    for (const title of ['Alpha', 'Beta', 'Gamma']) {
      engine.lane(title).script(networkError(), title === 'Alpha' ? held('first', say('Finished.')) : say('Finished.'));
      const { id } = await engine.create(title);
      ids.push(id);
      await offline(engine, id);
    }
    await mainIdle(engine);
    await until('all is stored', async () => (await engine.stored()).threads.every(({ status }) => status === 'queued'));
    await engine.restart();
    await engine.threads.list();
    await model.hold('first').reached();
    expect(engine.lane('Beta').requests()).toHaveLength(1);
    expect(ids.slice(1).map((id) => engine.thread(id).waitReason?.kind)).toEqual(['offline', 'offline']);
    model.hold('first').release();
    for (const id of ids) await engine.untilStatus(id, 'idle');
    for (const title of ['Alpha', 'Beta', 'Gamma']) {
      expect(engine.lane(title).requests()).toHaveLength(2);
      expect(modelsOf(engine.lane(title))).toEqual(['alpha', 'alpha']);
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

  test('the coordinator waits in the same turn on the same model, shows it, and goes on at a retry', async ({ open, model }) => {
    const engine = await start(open, model, LISTS);
    await untilModel(engine, 'alpha');
    const lane = model.lane(MAIN_AGENT_ID);
    lane.script(networkError(), networkError(), say('First.'), say('Second.'));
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
    await until('it tried again on alpha and waits again', async () => lane.requests().length === 2 && (await waits()));
    await engine.prompt(MAIN_AGENT_ID, 'second-question');
    await until('both are answered', () => ended.length === 2);
    expect(ended).toEqual(['done', 'done']);
    expect(new Set(modelsOf(lane))).toEqual(new Set(['alpha']));
    await until('it waits no more', async () => (await coordinatorOf(engine)).waitReason === undefined);
    expect((await coordinatorOf(engine)).modelSwitches).toBeUndefined();
    await mainIdle(engine);
  });

  test('the coordinator can be stopped while it waits', async ({ open, model }) => {
    const engine = await start(open, model, LISTS);
    await untilModel(engine, 'alpha');
    model.lane(MAIN_AGENT_ID).script(networkError());
    await engine.prompt(MAIN_AGENT_ID, 'question');
    await until('it waits', async () => (await coordinatorOf(engine)).waitReason?.kind === 'offline');
    (await engine.loop(MAIN_AGENT_ID)).cancel();
    await mainIdle(engine);
    await until('it waits no more', async () => (await coordinatorOf(engine)).waitReason === undefined);
    expect(engine.threads.retryCoordinator()).toBe(false);
  });

  test('the coordinator goes on with its turn after a restart on the same model', async ({ open, model }) => {
    const engine = await start(open, model, LISTS);
    await untilModel(engine, 'alpha');
    const lane = model.lane(MAIN_AGENT_ID);
    lane.script(networkError(), say('Here it is.'));
    await engine.prompt(MAIN_AGENT_ID, 'unanswered-one');
    await until('it waits', async () => (await coordinatorOf(engine)).waitReason?.kind === 'offline');
    await engine.restart();
    const last = await lane.waitForRequest(1);
    await mainIdle(engine);
    expect(last.rawBody.split('unanswered-one').length).toBeGreaterThanOrEqual(2);
    expect(last.view.model).toBe('alpha-model');
    expect((await engine.loop(MAIN_AGENT_ID)).data().modelAlias).toBe('alpha');
    await until('it waits no more', async () => (await coordinatorOf(engine)).waitReason === undefined);
  });
});

async function settledThreads(engine: ProjectEngine): Promise<void> {
  await until('threads are not running', async () =>
    (await engine.threads.list()).every((thread) => thread.status !== 'working'),
  );
}

import { mergeKimiConfig, until, type KimiConfig } from '@moonshot-ai/testkit/fixtures';
import {
  batch,
  call,
  fakeModelConfig,
  held,
  httpError,
  networkError,
  say,
  thinkSigned,
  withUsage,
  type FakeModel,
  type Lane,
  type ScriptedStep,
} from '@moonshot-ai/testkit/model';
import { describe, expect, test as base } from 'vitest';

import { IProviderCatalogService } from '#/features/providerCatalog/catalog/providerCatalogService';
import type { WriteProjectRoleInput } from '#/features/project/projectStore';
import { IProjectStoreService } from '#/features/project/projectStore';
import { MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';

import { projectEngineFixtures, type ProjectEngine, type ProjectEngineFixtures } from './projectEngine';

const test = base.extend<ProjectEngineFixtures>(projectEngineFixtures());

const quota = { type: 'exceeded_current_quota_error', message: 'You reached your usage limit' };
const FAILURES = {
  quota: () => httpError(429, { ...quota, retryAfterSeconds: 3600 }),
  unavailable: () => httpError(401, { message: 'Signed out' }),
  failed: () => httpError(503, { message: 'Try later' }),
} as const satisfies Record<string, () => ScriptedStep>;

/** Three models of three providers with three protocols. */
function config(model: FakeModel): KimiConfig {
  const efforts = { supportEfforts: ['low', 'medium', 'high'], defaultEffort: 'medium', capabilities: ['thinking'] };
  return [
    fakeModelConfig(model, { alias: 'alpha', modelName: 'alpha-model', ...efforts }),
    fakeModelConfig(model, { alias: 'beta', modelName: 'beta-model', type: 'anthropic', ...efforts }),
    fakeModelConfig(model, { alias: 'gamma', modelName: 'gamma-model', type: 'openai' }),
    { defaultModel: 'testkit', extra: { loop_control: { max_attempts_per_step: 1 } } },
  ].reduce((merged: KimiConfig, next: KimiConfig) => mergeKimiConfig(merged, next));
}

async function start(
  open: ProjectEngineFixtures['open'],
  model: FakeModel,
  role: WriteProjectRoleInput = { models: [{ model: 'alpha' }, { model: 'beta' }] },
): Promise<ProjectEngine> {
  await model.listen();
  const engine = await open({ config: config(model) });
  await engine.get(IProjectStoreService).writeRole(engine.projectId, 'writer', role);
  model.lane(MAIN_AGENT_ID).unscripted({ reply: say('Noted.') });
  return engine;
}

const create = (engine: ProjectEngine, input: Parameters<ProjectEngine['create']>[1] = {}) =>
  engine.create('Alpha', { role: 'writer', ...input });

const modelsOf = (lane: Lane) => lane.requests().map((request) => request.view.model);
const switchesOf = (engine: ProjectEngine, id: string) =>
  (engine.thread(id).modelSwitches ?? []).map(({ from, to, reason }) => `${from}>${to} ${reason}`);

async function settled(engine: ProjectEngine): Promise<void> {
  const main = await engine.loop(MAIN_AGENT_ID);
  await until('the coordinator is idle', () => main.snapshot().state === 'idle' && main.canDispatchImmediately());
}

async function reportsOf(engine: ProjectEngine) {
  return (await engine.messaging.listMessages()).filter((message) => message.report !== undefined);
}

describe('the model of a new thread', () => {
  test('is the first one of the role that can be used', async ({ open, model }) => {
    const engine = await start(open, model, { models: [{ model: 'gone' }, { model: 'beta' }, { model: 'alpha' }] });
    const created = await create(engine, { autoStart: false });
    expect(created).toMatchObject({ model: 'beta', thinking: 'medium', roleModel: 'beta' });
    expect(created.modelFallback).toBeUndefined();
  });

  test.for([
    [{ from: 'low', to: 'medium' }, undefined, 'medium', undefined],
    [{ from: 'low', to: 'low' }, undefined, 'low', undefined],
    [{ from: 'high', to: 'high' }, 'low', 'high', { requested: 'low', used: 'high' }],
    [{ from: 'low', to: 'medium' }, 'high', 'medium', { requested: 'high', used: 'medium' }],
    [{ from: 'low', to: 'high' }, 'high', 'high', undefined],
    [{ from: 'high' }, undefined, 'high', undefined],
    [{}, 'low', 'low', undefined],
    [{ from: 'extreme', to: 'medium' }, 'low', 'low', undefined],
  ] as const)('range %j with thinking %s gives %s', async ([range, thinking, used, moved], { open, model }) => {
    const engine = await start(open, model, { models: [{ model: 'alpha', ...range }] });
    const created = await create(engine, { autoStart: false, ...(thinking === undefined ? {} : { thinking }) });
    expect(created.thinking).toBe(used);
    expect(created.movedThinking).toEqual(moved);
  });

  test('keeps the level the coordinator sets within the range, but the user may choose any', async ({ open, model }) => {
    const engine = await start(open, model, { models: [{ model: 'alpha', from: 'medium', to: 'high' }] });
    const { id } = await create(engine, { autoStart: false });
    expect(await engine.threads.configure(id, { thinking: 'low', keepInRange: true })).toMatchObject({
      thinking: 'medium',
      movedThinking: { requested: 'low', used: 'medium' },
    });
    expect(await engine.threads.configure(id, { thinking: 'low' })).toMatchObject({ thinking: 'low' });
  });
});

describe('when the model of the role fails', () => {
  for (const reason of ['quota', 'unavailable', 'failed'] as const) {
    test(`${reason}: the next one goes on with the same turn, and nothing is sent twice`, async ({ open, model }) => {
      const engine = await start(open, model, { models: [{ model: 'alpha' }, { model: 'beta', to: 'low' }] });
      const lane = engine.lane('Alpha');
      lane.script(
        thinkSigned('Hidden thought', 'sig', batch(call('SendMessage', { to: 'coordinator', summary: 'Half', content: 'Half way.' }))),
        FAILURES[reason](),
        held('beta', say('Finished.')),
      );
      const { id } = await create(engine);
      await model.hold('beta').reached();
      expect(engine.thread(id)).toMatchObject({ status: 'working', model: 'beta', thinking: 'low' });
      expect(engine.thread(id).lastTurn).toBeUndefined();
      expect(switchesOf(engine, id)).toEqual([`alpha>beta ${reason}`]);
      model.hold('beta').release();
      await engine.untilStatus(id, 'idle');
      expect(modelsOf(lane)).toEqual(['alpha-model', 'alpha-model', 'beta-model']);
      const last = lane.requests().at(-1)!;
      expect(last.protocol).toBe('anthropic');
      expect(last.rawBody.split('Do Alpha.')).toHaveLength(2);
      expect(last.rawBody.split('Half way.')).toHaveLength(2);
      expect(engine.thread(id).usage?.turns).toBe(1);
      await settled(engine);
      expect(await reportsOf(engine)).toEqual([]);

      lane.script(say('Again.'));
      await engine.prompt(id, 'more');
      await until('it stays with the next model', () => lane.requests().length === 4 && engine.thread(id).status === 'idle');
      expect(modelsOf(lane).at(-1)).toBe('beta-model');
      await settled(engine);
    });

    test(`${reason}: a restart in the middle loses nothing`, async ({ open, model }) => {
      const engine = await start(open, model);
      const lane = engine.lane('Alpha');
      lane.script(FAILURES[reason](), held('beta', say('Lost.')), say('Finished.'));
      const { id } = await create(engine);
      await model.hold('beta').reached();
      await until('the switch is stored', async () => (await engine.stored()).threads[0]?.model === 'beta');
      await engine.restart();
      await engine.threads.list();
      expect(engine.thread(id)).toMatchObject({ status: 'interrupted', model: 'beta' });
      expect(switchesOf(engine, id)).toEqual([`alpha>beta ${reason}`]);
      await engine.threads.continueInterrupted([id]);
      await engine.untilStatus(id, 'idle');
      expect(modelsOf(lane)).toEqual(['alpha-model', 'beta-model', 'beta-model']);
      expect(lane.requests().at(-1)!.rawBody.split('Do Alpha.')).toHaveLength(2);
      await until('the report is there', async () => (await reportsOf(engine)).length === 1);
      await settled(engine);
      expect(await reportsOf(engine)).toHaveLength(1);
    });
  }

  test('a connection that breaks counts as failed; the list is walked on and then from its top', async ({ open, model }) => {
    const engine = await start(open, model, { models: [{ model: 'alpha' }, { model: 'beta' }, { model: 'gamma' }] });
    const lane = engine.lane('Alpha');
    lane.script(networkError(), FAILURES.failed(), say('Finished.'), FAILURES.failed(), say('Back at the top.'));
    const { id } = await create(engine);
    await engine.untilStatus(id, 'idle');
    expect(engine.thread(id).model).toBe('gamma');
    await engine.prompt(id, 'more');
    await until('it answered', () => lane.requests().length === 5 && engine.thread(id).status === 'idle');
    expect(modelsOf(lane)).toEqual(['alpha-model', 'beta-model', 'gamma-model', 'gamma-model', 'alpha-model']);
    expect(switchesOf(engine, id)).toEqual(['alpha>beta failed', 'beta>gamma failed', 'gamma>alpha failed']);
    await settled(engine);
  });

  test.for([
    ['a refused request', () => httpError(400, { message: 'The tool schema is broken' })],
    ['a request that is too large', () => httpError(413, { message: 'Too large' })],
  ] as const)('%s is no reason to switch', async ([, failure], { open, model }) => {
    const engine = await start(open, model);
    const lane = engine.lane('Alpha');
    lane.unscripted({ reply: failure() as never });
    const { id } = await create(engine);
    await engine.untilStatus(id, 'failed');
    expect(new Set(modelsOf(lane))).toEqual(new Set(['alpha-model']));
    expect(engine.thread(id).modelSwitches).toBeUndefined();
    await settled(engine);
  });

  test('a model that was set by hand, at the start or later, has no fallback', async ({ open, model }) => {
    const engine = await start(open, model);
    const lane = engine.lane('Alpha');
    lane.script(FAILURES.failed());
    const { id } = await create(engine, { model: 'alpha' });
    expect(await engine.untilStatus(id, 'failed')).toMatchObject({ model: 'alpha' });
    engine.lane('Beta').script(say('Ready.'), FAILURES.quota());
    const later = await engine.create('Beta', { role: 'writer' });
    await engine.untilStatus(later.id, 'idle');
    await engine.threads.configure(later.id, { model: 'beta' });
    await engine.prompt(later.id, 'more');
    await until('it waits', () => engine.thread(later.id).waitReason?.kind === 'usage_limit');
    expect(engine.thread(later.id)).toMatchObject({ model: 'beta', status: 'queued' });
    expect(engine.thread(later.id).modelSwitches).toBeUndefined();
    await settled(engine);
  });

  test('a message or a stop in that moment is kept and obeyed', async ({ open, model }) => {
    const engine = await start(open, model);
    const lane = engine.lane('Alpha');
    lane.script(held('first', FAILURES.quota()), say('Finished.'), say('One more.'));
    const { id } = await create(engine);
    await model.hold('first').reached();
    const store = engine.get(IProjectStoreService);
    const read = store.requireReadableRole.bind(store);
    let act: (() => Promise<unknown>) | undefined;
    store.requireReadableRole = async (...args) => {
      const now = act;
      act = undefined;
      await now?.();
      return read(...args);
    };
    act = () => engine.prompt(id, 'one more thing');
    model.hold('first').release();
    await until('all is answered', () => lane.requests().length === 3 && engine.thread(id).status === 'idle');
    expect(lane.requests().map((request) => request.rawBody.split('one more thing').length - 1)).toEqual([0, 0, 1]);
    await settled(engine);

    const before = lane.requests().length;
    lane.script(held('second', FAILURES.failed()));
    await engine.prompt(id, 'again');
    await model.hold('second').reached();
    act = () => engine.threads.stop(id, { by: 'user' });
    model.hold('second').release();
    await engine.untilStatus(id, 'stopped');
    await settled(engine);
    expect(engine.thread(id).status).toBe('stopped');
    expect(lane.requests()).toHaveLength(before + 1);
  });
});

describe('a conversation that is too long for the next model', () => {
  const tooLong = () =>
    httpError(400, { type: 'invalid_request_error', message: 'prompt is too long: 60000 tokens > 40000 maximum' });
  const text = (turn: number, sentences: number) => `Part ${String(turn)}. ${'All work and no play makes a dull thread. '.repeat(sentences)}`;

  async function openWithSmall(open: ProjectEngineFixtures['open'], model: FakeModel): Promise<ProjectEngine> {
    await model.listen();
    const small = fakeModelConfig(model, { alias: 'small', modelName: 'small-model', type: 'anthropic', maxContextSize: 40_000 });
    const attempts = { extra: { loop_control: { max_attempts_per_step: 3 } } };
    const engine = await open({ config: mergeKimiConfig(config(model), { ...small, defaultModel: 'testkit', ...attempts }) });
    const models = [{ model: 'alpha' }, { model: 'small' }];
    await engine.get(IProjectStoreService).writeRole(engine.projectId, 'writer', { models });
    model.lane(MAIN_AGENT_ID).unscripted({ reply: say('Noted.') });
    return engine;
  }

  const over = (engine: ProjectEngine, id: string) => () =>
    engine.thread(id).model === 'small' && ['idle', 'failed', 'queued'].includes(engine.thread(id).status);

  test('is compacted first, also when the provider refuses the first try, and the turn goes on', async ({ open, model }) => {
    const engine = await openWithSmall(open, model);
    const shorter = model.route('shorter', (request) => request.view.model === 'small-model' && !request.rawBody.includes('Do Alpha.'));
    shorter.script(say('The thread wrote five parts and has to finish it.'));
    const lane = engine.lane('Alpha');
    const turns = [1, 2, 3, 4, 5];
    lane.script(
      ...turns.map((turn) => withUsage({ input: 12_000 * turn, output: 11_000 }, say(text(turn, 1_000)))),
      FAILURES.quota(),
      tooLong(),
      say('Finished.'),
    );
    const { id } = await create(engine);
    await engine.untilStatus(id, 'idle');
    for (const turn of turns.slice(1)) {
      await engine.prompt(id, `write part ${String(turn)}`);
      await until('the part is written', () => lane.requests().length === turn && engine.thread(id).status === 'idle');
    }
    model.expectCacheBreak('the compacted conversation');
    await engine.prompt(id, 'finish-it');
    await until('the turn is over', over(engine, id));
    expect(engine.thread(id)).toMatchObject({ status: 'idle', lastTurn: { outcome: 'completed' } });
    expect(modelsOf(lane).slice(5)).toEqual(['alpha-model', 'small-model', 'small-model']);
    expect(shorter.requests()).toHaveLength(1);
    const last = lane.requests().at(-1)!;
    for (const kept of ['has to finish it', 'finish-it', 'Do Alpha.']) expect(last.rawBody).toContain(kept);
    expect(last.rawBody).not.toContain(text(2, 1_000));
    await settled(engine);
  });

  test('fails with a report when even a summary does not fit, and works again with a model that is large enough', async ({ open, model }) => {
    const engine = await openWithSmall(open, model);
    const lane = engine.lane('Alpha');
    lane.script(withUsage({ input: 60_000, output: 40_000 }, say(text(1, 4_500))), FAILURES.quota(), tooLong(), say('Finished.'));
    const { id } = await create(engine);
    await engine.untilStatus(id, 'idle');
    await engine.prompt(id, 'finish-it');
    await until('the turn is over', over(engine, id));
    expect(engine.thread(id).status).toBe('failed');
    await until('both reports are there', async () => (await reportsOf(engine)).length === 2);
    await settled(engine);
    await engine.threads.configure(id, { model: 'alpha' });
    await engine.threads.retry(id);
    await engine.untilStatus(id, 'idle');
    expect(modelsOf(lane).at(-1)).toBe('alpha-model');
    expect(lane.requests().at(-1)!.rawBody.split('finish-it')).toHaveLength(2);
    await settled(engine);
  });
});

describe('when no model is left', () => {
  test('the thread waits for the one that resets first and goes on with it', async ({ open, model }) => {
    const engine = await start(open, model);
    await engine.get(IProjectStoreService).update(engine.projectId, { continueAfterLimitReset: true });
    const lane = engine.lane('Alpha');
    lane.script(httpError(429, { ...quota, retryAfterSeconds: 2 }), FAILURES.quota(), say('Finished.'));
    const { id } = await create(engine);
    await until('it waits', () => engine.thread(id).waitReason?.kind === 'usage_limit');
    const { resumeAt } = engine.thread(id).waitReason as { resumeAt: number };
    expect(resumeAt - Date.now()).toBeLessThan(2_500);
    expect(engine.thread(id)).toMatchObject({ status: 'queued', model: 'beta', lastTurn: { outcome: 'failed' } });
    expect(await reportsOf(engine)).toEqual([]);
    await engine.untilStatus(id, 'idle');
    expect(modelsOf(lane)).toEqual(['alpha-model', 'beta-model', 'alpha-model']);
    expect(switchesOf(engine, id)).toEqual(['alpha>beta quota', 'beta>alpha quota']);
    await settled(engine);
  });

  test('without the setting it waits for a retry, tells the coordinator once, and fails like today without a limit', async ({ open, model }) => {
    const engine = await start(open, model);
    const lane = engine.lane('Alpha');
    lane.script(FAILURES.failed(), httpError(429, quota));
    const { id } = await create(engine);
    await until('it waits', () => engine.thread(id).waitReason?.kind === 'usage_limit');
    expect(engine.thread(id).waitReason).toEqual({ kind: 'usage_limit' });
    await until('the report is there', async () => (await reportsOf(engine)).length === 1);
    await settled(engine);
    await engine.get(IProjectStoreService).writeRole(engine.projectId, 'writer', { icon: 'mail' });
    await engine.threads.list();
    expect(engine.thread(id).waitReason).toEqual({ kind: 'usage_limit' });

    engine.lane('Beta').script(FAILURES.failed(), FAILURES.unavailable());
    const other = await engine.create('Beta', { role: 'writer' });
    expect(await engine.untilStatus(other.id, 'failed')).toMatchObject({ lastTurn: { outcome: 'failed' } });
    await until('both reports are there', async () => (await reportsOf(engine)).length === 2);
    await settled(engine);
  });

  test('a waiting thread moves on as soon as its role has another model, also one of an earlier version after a restart', async ({ open, model }) => {
    const engine = await start(open, model, { models: [{ model: 'alpha' }] });
    const lane = engine.lane('Alpha');
    lane.script(FAILURES.quota(), say('Finished.'), FAILURES.quota(), say('Finished again.'));
    const store = engine.get(IProjectStoreService);
    const { id } = await create(engine);
    await until('it waits', () => engine.thread(id).waitReason?.kind === 'usage_limit');
    await settled(engine);
    await store.writeRole(engine.projectId, 'writer', { models: [{ model: 'alpha' }, { model: 'beta' }] });
    await engine.untilStatus(id, 'idle');
    expect(switchesOf(engine, id)).toEqual(['alpha>beta quota']);
    await settled(engine);

    await store.writeRole(engine.projectId, 'writer', { models: [{ model: 'beta' }] });
    await engine.prompt(id, 'go-further');
    await until('it waits again', () => engine.thread(id).waitReason?.kind === 'usage_limit');
    await settled(engine);
    await engine.restart((file) => {
      const { roleModel: _roleModel, modelLimits: _limits, modelSwitches: _switches, ...old } = file.threads[0]!;
      file.threads = [old];
    });
    await engine.threads.list();
    expect(engine.thread(id).status).toBe('queued');
    await engine.get(IProjectStoreService).writeRole(engine.projectId, 'writer', { models: [{ model: 'beta' }, { model: 'gamma' }] });
    await engine.untilStatus(id, 'idle');
    expect(modelsOf(lane)).toEqual(['alpha-model', 'beta-model', 'beta-model', 'gamma-model']);
    expect(lane.requests().at(-1)!.rawBody.split('go-further')).toHaveLength(2);
    await settled(engine);
  });
});

test('a new thread starts from the top again, but not with a model that just ran out', async ({ open, model }) => {
  const engine = await start(open, model);
  engine.lane('Alpha').script(FAILURES.failed(), say('Finished.'));
  const first = await create(engine);
  await engine.untilStatus(first.id, 'idle');
  expect((await engine.create('Beta', { role: 'writer', autoStart: false })).model).toBe('alpha');
  model.expectCacheBreak('another thread of the same chat');
  engine.lane('Gamma').script(FAILURES.quota(), say('Finished.'));
  const third = await engine.create('Gamma', { role: 'writer' });
  await engine.untilStatus(third.id, 'idle');
  expect((await engine.create('Delta', { role: 'writer', autoStart: false })).model).toBe('beta');
  await settled(engine);
});

test('a model that was removed while the thread rested is left before the turn', async ({ open, model }) => {
  const engine = await start(open, model);
  const lane = engine.lane('Alpha');
  lane.script(say('Ready.'), say('Finished.'));
  const { id } = await create(engine);
  await engine.untilStatus(id, 'idle');
  await settled(engine);
  await engine.restart();
  await engine.get(IProviderCatalogService).deleteModelRecord('alpha');
  await engine.messaging.sendMessage({ fromAgentId: MAIN_AGENT_ID, to: id, summary: 'Go on', content: 'Go on.' });
  await until('it answered', () => lane.requests().length === 2 && engine.thread(id).status === 'idle');
  expect(modelsOf(lane)).toEqual(['alpha-model', 'beta-model']);
  expect(switchesOf(engine, id)).toEqual(['alpha>beta unavailable']);
  await settled(engine);
});

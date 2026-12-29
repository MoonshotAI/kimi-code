import { mergeKimiConfig, until, type KimiConfig } from '@moonshot-ai/testkit/fixtures';
import {
  batch,
  call,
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

import { IProviderCatalogService } from '#/features/providerCatalog/catalog/providerCatalogService';
import { IProjectStoreService, type WriteProjectRoleInput } from '#/features/project/projectStore';
import { MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';

import { projectEngineFixtures, type ProjectEngine, type ProjectEngineFixtures } from './projectEngine';

const test = base.extend<ProjectEngineFixtures>(projectEngineFixtures());

const quota = { type: 'exceeded_current_quota_error', message: 'You reached your usage limit' };
const FAILURES = {
  quota: () => httpError(429, { ...quota, retryAfterSeconds: 3600 }),
  exhausted: () => httpError(429, { type: 'insufficient_quota', code: 'insufficient_quota', message: 'insufficient quota: plan depleted' }),
  unavailable: () => httpError(401, { message: 'Signed out' }),
  failed: () => httpError(503, { message: 'Try later' }),
  rateLimit: () => httpError(429, { type: 'rate_limit_error', code: 'rate_limit_exceeded', message: 'Too many requests' }),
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
  extraConfig?: KimiConfig,
): Promise<ProjectEngine> {
  await model.listen();
  const engine = await open({ config: extraConfig === undefined ? config(model) : mergeKimiConfig(config(model), extraConfig) });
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
  test('is the first entry of the role, or the app default with a notice when that entry is gone', async ({ open, model }) => {
    const first = await start(open, model, { models: [{ model: 'alpha' }, { model: 'beta' }] });
    const created = await create(first, { autoStart: false });
    expect(created).toMatchObject({ model: 'alpha', thinking: 'medium' });
    expect(created.modelFallback).toBeUndefined();

    await first.get(IProjectStoreService).writeRole(first.projectId, 'writer', { models: [{ model: 'gone' }, { model: 'beta' }] });
    const missing = await first.create('Missing model', { role: 'writer', autoStart: false });
    expect(missing.modelFallback).toMatchObject({ setting: 'role_model', requested: 'gone', used: 'testkit' });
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
  test('quota_exhausted never switches to the next model, keeps the original error, and does not auto-requeue', async ({ open, model }) => {
    const engine = await start(open, model, { models: [{ model: 'alpha' }, { model: 'beta' }] });
    const lane = engine.lane('Alpha');
    lane.script(FAILURES.exhausted());
    const { id } = await create(engine, { autoStart: false });
    const agentLoop = await engine.loop(id);
    const setModel = vi.spyOn(agentLoop, 'setModel');
    await engine.messaging.sendMessage({
      fromAgentId: MAIN_AGENT_ID,
      to: id,
      summary: 'Alpha',
      content: 'Do Alpha.',
      delivery: 'turn',
    });
    await engine.untilStatus(id, 'queued');
    await until('the failed turn is recorded', () => engine.thread(id).lastTurn?.outcome === 'failed');
    await settled(engine);

    expect(engine.thread(id).model).toBe('alpha');
    expect(agentLoop.data().modelAlias).toBe('alpha');
    expect(setModel).not.toHaveBeenCalled();
    expect(engine.thread(id).lastTurn?.reason).toContain('insufficient quota: plan depleted');
    expect(engine.thread(id).modelSwitches).toBeUndefined();
    expect(engine.thread(id).waitReason?.kind).toBe('usage_limit');
    expect(engine.thread(id).waitReason && 'resumeAt' in engine.thread(id).waitReason!).toBe(false);
    expect(engine.threads.startsByItself()).toBe(false);
    expect(modelsOf(lane)).toEqual(['alpha-model']);
    setModel.mockRestore();
  });

  test('a 5xx error that exhausts same-model retries fails on the original model and reports the error', async ({ open, model }) => {
    const engine = await start(open, model, { models: [{ model: 'alpha' }, { model: 'beta' }] }, { extra: { loop_control: { max_attempts_per_step: 3 } } });
    const lane = engine.lane('Alpha');
    lane.script(FAILURES.failed(), FAILURES.failed(), FAILURES.failed(), say('Recovered.'));
    const { id } = await create(engine);
    const failed = await engine.untilStatus(id, 'failed');
    await settled(engine);
    expect(failed).toMatchObject({ model: 'alpha', lastTurn: { outcome: 'failed' } });
    expect(failed.lastTurn?.reason).toContain('Try later');
    expect(modelsOf(lane)).toEqual(['alpha-model', 'alpha-model', 'alpha-model']);
    expect(switchesOf(engine, id)).toEqual([]);

    await engine.threads.retry(id);
    await engine.untilStatus(id, 'idle');
    expect(modelsOf(lane)).toEqual(['alpha-model', 'alpha-model', 'alpha-model', 'alpha-model']);
    expect(switchesOf(engine, id)).toEqual([]);
  });

  test('a rate limit (429) that exhausts same-model retries stays on the original model without switching', async ({ open, model }) => {
    const engine = await start(open, model, { models: [{ model: 'alpha' }, { model: 'beta' }] }, { extra: { loop_control: { max_attempts_per_step: 2 } } });
    const lane = engine.lane('Alpha');
    lane.script(FAILURES.rateLimit(), FAILURES.rateLimit());
    const { id } = await create(engine);
    await until('the failed turn is recorded', () => engine.thread(id).lastTurn?.outcome === 'failed');
    await settled(engine);
    expect(engine.thread(id).model).toBe('alpha');
    expect(engine.thread(id).lastTurn?.reason).toContain('Too many requests');
    expect(modelsOf(lane)).toEqual(['alpha-model', 'alpha-model']);
    expect(switchesOf(engine, id)).toEqual([]);
    expect(engine.threads.startsByItself()).toBe(false);
  });

  test.for([
    ['unavailable', 'Signed out', () => FAILURES.unavailable()],
    ['failed', 'Try later', () => FAILURES.failed()],
  ] as const)('%s: never switches to the next model and ends the turn failed', async ([, reason, failure], { open, model }) => {
    const engine = await start(open, model);
    const lane = engine.lane('Alpha');
    lane.script(failure());
    const { id } = await create(engine, { autoStart: false });
    const agentLoop = await engine.loop(id);
    const setModel = vi.spyOn(agentLoop, 'setModel');
    await engine.messaging.sendMessage({
      fromAgentId: MAIN_AGENT_ID,
      to: id,
      summary: 'Alpha',
      content: 'Do Alpha.',
      delivery: 'turn',
    });
    const failed = await engine.untilStatus(id, 'failed');
    await settled(engine);
    expect(failed).toMatchObject({ model: 'alpha', status: 'failed', lastTurn: { outcome: 'failed' } });
    expect(failed.lastTurn?.reason).toContain(reason);
    expect(failed.waitReason).toBeUndefined();
    expect(agentLoop.data().modelAlias).toBe('alpha');
    expect(setModel).not.toHaveBeenCalled();
    expect(modelsOf(lane)).toEqual(['alpha-model']);
    expect(switchesOf(engine, id)).toEqual([]);
    expect(engine.threads.startsByItself()).toBe(false);
    setModel.mockRestore();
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

  test('a manually chosen model is kept and never switches either', async ({ open, model }) => {
    const engine = await start(open, model);
    const lane = engine.lane('Alpha');
    lane.script(FAILURES.failed());
    const { id } = await create(engine, { model: 'gamma' });
    expect(await engine.untilStatus(id, 'failed')).toMatchObject({ model: 'gamma' });
    expect(modelsOf(lane)).toEqual(['gamma-model']);

    const betaLane = engine.lane('Beta');
    betaLane.script(say('Ready.'), FAILURES.quota());
    const later = await engine.create('Beta', { role: 'writer' });
    await engine.untilStatus(later.id, 'idle');
    await engine.threads.configure(later.id, { model: 'beta', thinking: 'high' });
    expect((await engine.loop(later.id)).data()).toMatchObject({ modelAlias: 'beta', thinkingLevel: 'high' });
    await engine.prompt(later.id, 'more');
    await until('the failed turn on beta is recorded', () => engine.thread(later.id).lastTurn?.outcome === 'failed');
    expect(engine.thread(later.id)).toMatchObject({ model: 'beta', thinking: 'high' });
    expect(betaLane.requests().map((request) => request.view.model)).toEqual(['alpha-model', 'beta-model']);
    expect(engine.thread(later.id).modelSwitches).toBeUndefined();
    await settled(engine);
  });

  test('a new turn after a failure does not return to an earlier model, even from legacy switch records', async ({ open, model }) => {
    const engine = await start(open, model);
    engine.lane('Alpha').script(say('Ready.'), say('After.'));
    const { id } = await create(engine);
    await engine.untilStatus(id, 'idle');
    await engine.threads.configure(id, { model: 'beta' });
    await settled(engine);

    await engine.restart((file) => {
      const record = file.threads[0] as unknown as Record<string, unknown>;
      record['roleModel'] = 'alpha';
      record['modelPauses'] = { beta: { until: Date.now() - 1000, failures: 2 } };
      record['modelLimits'] = { alpha: { until: Date.now() - 1000, at: Date.now() - 60_000 } };
      record['requestedThinking'] = 'high';
      record['failedModels'] = ['alpha'];
      record['modelSwitches'] = [{ from: 'alpha', to: 'beta', reason: 'failed', at: Date.now() - 60_000 }];
      file.threads = [record as unknown as (typeof file.threads)[number]];
      const coordinator = (file.coordinator ?? {}) as Record<string, unknown>;
      coordinator['roleModel'] = 'alpha';
      coordinator['modelPauses'] = { alpha: { until: Date.now() + 60_000, failures: 1 } };
      file.coordinator = coordinator as typeof file.coordinator;
    });
    await engine.threads.list();
    expect(engine.thread(id).model).toBe('beta');
    for (const field of ['roleModel', 'modelPauses', 'modelLimits', 'requestedThinking', 'failedModels']) {
      expect(engine.thread(id)).not.toHaveProperty(field);
    }
    await engine.prompt(id, 'go on');
    await until('it answered', () => engine.thread(id).status === 'idle' && engine.lane('Alpha').requests().length === 2);
    expect(modelsOf(engine.lane('Alpha')).at(-1)).toBe('beta-model');
    expect(switchesOf(engine, id)).toEqual(['alpha>beta failed']);
    await settled(engine);
    await until('legacy fields are not written back to disk', async () => {
      const stored = (await engine.stored()).threads[0] as unknown as Record<string, unknown> | undefined;
      return stored !== undefined && !('roleModel' in stored) && !('modelPauses' in stored) && !('modelLimits' in stored);
    });
  });

  test('a message and a stop while a model fails are kept and obeyed', async ({ open, model }) => {
    const engine = await start(open, model);
    const lane = engine.lane('Alpha');
    lane.script(held('first', FAILURES.failed()), say('Finished.'));
    const { id } = await create(engine);
    await model.hold('first').reached();
    await engine.prompt(id, 'one more thing');
    model.hold('first').release();
    await until('it answered', () => engine.thread(id).status === 'idle' && lane.requests().length === 2);
    expect(lane.requests().at(-1)!.rawBody).toContain('one more thing');
    expect(modelsOf(lane)).toEqual(['alpha-model', 'alpha-model']);
    await settled(engine);

    lane.script(held('second', FAILURES.failed()));
    await engine.prompt(id, 'again');
    await model.hold('second').reached();
    await engine.threads.stop(id, { by: 'user' });
    model.hold('second').release();
    await engine.untilStatus(id, 'stopped');
    await settled(engine);
    expect(engine.thread(id).status).toBe('stopped');
    expect(modelsOf(lane)).toEqual(['alpha-model', 'alpha-model', 'alpha-model']);
  });
});

describe('a conversation that outgrows its model', () => {
  const tooLong = () =>
    httpError(400, { type: 'invalid_request_error', code: 'context_length_exceeded', message: 'prompt is too long: 60000 tokens > 40000 maximum' });
  const full = (text: string) => withUsage({ input: 30_000, output: 100 }, say(text));

  async function openWithSmall(open: ProjectEngineFixtures['open'], model: FakeModel): Promise<ProjectEngine> {
    await model.listen();
    const small = fakeModelConfig(model, { alias: 'small', modelName: 'small-model', type: 'anthropic', maxContextSize: 40_000 });
    const attempts = { extra: { loop_control: { max_attempts_per_step: 1 } } };
    const engine = await open({ config: mergeKimiConfig(config(model), { ...small, defaultModel: 'testkit', ...attempts }) });
    await engine.get(IProjectStoreService).writeRole(engine.projectId, 'writer', { models: [{ model: 'small' }, { model: 'alpha' }] });
    model.lane(MAIN_AGENT_ID).unscripted({ reply: say('Noted.') });
    return engine;
  }

  test('compacts and continues on the same model when context overflows, without moving to a larger model', async ({ open, model }) => {
    const engine = await openWithSmall(open, model);
    const lane = engine.lane('Alpha');
    lane.script(full('First part.'), tooLong(), say('A short summary.'), say('Finished.'));
    model.expectCacheBreak('context compaction on the same model');
    const { id } = await create(engine);
    await engine.untilStatus(id, 'idle');
    await engine.prompt(id, 'finish-it');
    await until('it finished', () => engine.thread(id).status === 'idle' && lane.requests().length >= 4);
    await settled(engine);
    expect(engine.thread(id)).toMatchObject({ model: 'small', lastTurn: { outcome: 'completed' } });
    expect(modelsOf(lane)).toEqual(['small-model', 'small-model', 'small-model', 'small-model']);
    expect(switchesOf(engine, id)).toEqual([]);
  });

  test('when even the summary fails on quota it stops on the same model, and a manual model change still works', async ({ open, model }) => {
    const engine = await openWithSmall(open, model);
    const lane = engine.lane('Alpha');
    lane.script(full('First part.'), tooLong(), FAILURES.exhausted(), say('Finished on alpha.'));
    const { id } = await create(engine);
    await engine.untilStatus(id, 'idle');
    await engine.prompt(id, 'finish-it');
    await until('the turn ended in failure', () => engine.thread(id).lastTurn?.outcome === 'failed');
    await settled(engine);
    expect(engine.thread(id).model).toBe('small');
    expect(new Set(modelsOf(lane))).toEqual(new Set(['small-model']));
    expect(switchesOf(engine, id)).toEqual([]);

    await engine.threads.configure(id, { model: 'alpha' });
    await engine.threads.retry(id);
    await until('it finished on alpha', () => engine.thread(id).model === 'alpha' && engine.thread(id).status === 'idle');
    expect(modelsOf(lane).at(-1)).toBe('alpha-model');
    expect(switchesOf(engine, id)).toEqual([]);
    await settled(engine);
  });
});

describe('when no model is left', () => {
  test('with continueAfterLimitReset on, a waiting thread goes on with the same model after reset and never switches', async ({ open, model }) => {
    const engine = await start(open, model);
    await engine.get(IProjectStoreService).update(engine.projectId, { continueAfterLimitReset: true });
    const lane = engine.lane('Alpha');
    lane.script(httpError(429, { ...quota, retryAfterSeconds: 1 }), say('Finished.'));
    const { id } = await create(engine, { autoStart: false });
    const agentLoop = await engine.loop(id);
    const setModel = vi.spyOn(agentLoop, 'setModel');
    await engine.messaging.sendMessage({
      fromAgentId: MAIN_AGENT_ID,
      to: id,
      summary: 'Alpha',
      content: 'Do Alpha.',
      delivery: 'turn',
    });
    await until('it waits', () => engine.thread(id).waitReason?.kind === 'usage_limit');
    const { resumeAt } = engine.thread(id).waitReason as { resumeAt: number };
    expect(engine.thread(id)).toMatchObject({ status: 'queued', model: 'alpha', lastTurn: { outcome: 'failed' } });
    expect(await reportsOf(engine)).toEqual([]);
    await until('the limit resets', () => Date.now() >= resumeAt);
    await engine.untilStatus(id, 'idle');
    expect(modelsOf(lane)).toEqual(['alpha-model', 'alpha-model']);
    expect(setModel).not.toHaveBeenCalled();
    expect(agentLoop.data().modelAlias).toBe('alpha');
    expect(switchesOf(engine, id)).toEqual([]);
    setModel.mockRestore();
    await settled(engine);
  });

  test('without the setting it parks on the same model, tells the coordinator once, and role edits do not switch it', async ({ open, model }) => {
    const engine = await start(open, model);
    const lane = engine.lane('Alpha');
    lane.script(FAILURES.exhausted());
    const { id } = await create(engine);
    await until('it waits', () => engine.thread(id).waitReason?.kind === 'usage_limit');
    expect(engine.thread(id).waitReason).toEqual({ kind: 'usage_limit' });
    expect(engine.thread(id).model).toBe('alpha');
    expect(engine.threads.startsByItself()).toBe(false);
    await until('the report is there', async () => (await reportsOf(engine)).length === 1);
    await settled(engine);
    await engine.get(IProjectStoreService).writeRole(engine.projectId, 'writer', { models: [{ model: 'beta' }, { model: 'alpha' }] });
    await engine.threads.list();
    expect(engine.thread(id).waitReason).toEqual({ kind: 'usage_limit' });
    expect(engine.thread(id).model).toBe('alpha');
    expect(modelsOf(lane)).toEqual(['alpha-model']);

    engine.lane('Beta').script(FAILURES.failed());
    const other = await engine.create('Beta', { role: 'writer' });
    expect(await engine.untilStatus(other.id, 'failed')).toMatchObject({ lastTurn: { outcome: 'failed' } });
    await until('both reports are there', async () => (await reportsOf(engine)).length === 2);
    await settled(engine);
  });
});

test('every new thread starts with the role model even when another thread just hit its quota', async ({ open, model }) => {
  const engine = await start(open, model);
  engine.lane('Alpha').script(FAILURES.quota());
  const first = await create(engine);
  await engine.untilStatus(first.id, 'queued');
  expect(engine.thread(first.id).model).toBe('alpha');
  expect((await engine.create('Beta', { role: 'writer', autoStart: false })).model).toBe('alpha');
  expect((await engine.create('By hand', { role: 'writer', model: 'gamma', autoStart: false })).model).toBe('gamma');
  await settled(engine);
});

test('a model that was removed while the thread rested is not switched away', async ({ open, model }) => {
  const engine = await start(open, model);
  const lane = engine.lane('Alpha');
  lane.script(say('Ready.'));
  const { id } = await create(engine);
  await engine.untilStatus(id, 'idle');
  await settled(engine);
  await engine.restart();
  await engine.threads.list();
  await engine.get(IProviderCatalogService).deleteModelRecord('alpha');
  await engine.messaging.sendMessage({ fromAgentId: MAIN_AGENT_ID, to: id, summary: 'Go on', content: 'Go on.' });
  const failed = await engine.untilStatus(id, 'failed');
  expect(failed).toMatchObject({ model: 'alpha', status: 'failed', lastTurn: { outcome: 'failed' } });
  expect(modelsOf(lane)).toEqual(['alpha-model']);
  expect(switchesOf(engine, id)).toEqual([]);
  await settled(engine);
});

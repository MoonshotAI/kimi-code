import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';

import { installNetworkGuard, mergeKimiConfig, until, type KimiConfig } from '@moonshot-ai/testkit/fixtures';
import { fakeModelConfig, httpError, say, withUsage, type FakeProviderType } from '@moonshot-ai/testkit/model';
import { beforeEach, describe, expect, test as base } from 'vitest';

import { IProjectStoreService } from '#/features/project/projectStore';
import { MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';

import { projectEngineFixtures, type ProjectEngine, type ProjectEngineFixtures } from './projectEngine';

const test = base.extend<ProjectEngineFixtures>(projectEngineFixtures());

/** The port of a server that was closed, so that this computer refuses the connection. */
async function closedPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => {
    server.close(resolve);
  });
  return port;
}

/** Names below `.invalid` are reserved and belong to no server, so nothing can be reached there. */
const UNKNOWN_HOST = 'pretend0.invalid';

beforeEach(() => {
  const guard = installNetworkGuard({ allowHosts: [UNKNOWN_HOST] });
  return () => {
    guard.uninstall();
  };
});

const ADDRESSES = {
  'cannot be resolved': async () => `http://${UNKNOWN_HOST}:58740`,
  'refuses the connection': async () => `http://127.0.0.1:${String(await closedPort())}`,
} as const;

function unreachable(origin: string, alias: string, type: FakeProviderType): KimiConfig {
  return fakeModelConfig({ origin, baseUrl: `${origin}/v1` }, { alias, modelName: `${alias}-model`, type });
}

const waitReasonOf = async (engine: ProjectEngine) =>
  (await engine.get(IProjectStoreService).activity(engine.projectId)).coordinator?.waitReason;

describe('with the real HTTP client', () => {
  for (const [name, address] of Object.entries(ADDRESSES)) {
    for (const type of ['openai', 'kimi', 'anthropic', 'openai_responses', 'google-genai'] as const) {
      test(`${type}: an address that ${name} makes the coordinator and a thread wait`, async ({ open }) => {
        const config = { ...unreachable(await address(), 'spare', type), defaultModel: 'testkit' };
        const engine = await open({ config });
        await engine.get(IProjectStoreService).update(engine.projectId, { coordinatorModels: [{ model: 'spare' }] });
        const main = await engine.loop(MAIN_AGENT_ID);
        await until('the coordinator uses it', () => main.data().modelAlias === 'spare');
        const ended: string[] = [];
        main.loop.subscribe((event) => {
          if (event.type === 'turn.ended') ended.push(event.outcome.type);
        });
        await engine.prompt(MAIN_AGENT_ID, 'question');
        const { id } = await engine.create('Alpha');
        await until('the coordinator waits', async () => (await waitReasonOf(engine))?.kind === 'offline');
        await until('the thread waits', () => engine.thread(id).waitReason?.kind === 'offline');
        expect(ended).toEqual([]);
        expect(engine.thread(id).lastTurn).toBeUndefined();
      });
    }
  }

  test('a connection that is lost while the conversation is compacted makes the coordinator and a thread wait', async ({ open, model }) => {
    const engine = await open();
    const full = (text: string) => withUsage({ input: 261_000, output: 100 }, say(text));
    model.lane(MAIN_AGENT_ID).unscripted({ reply: full('Noted.') });
    engine.lane('Alpha').script(full('Much.'));
    const { id } = await engine.create('Alpha');
    await engine.untilStatus(id, 'idle');
    const main = await engine.loop(MAIN_AGENT_ID);
    await until('the coordinator has the report', () => model.requests('main').length > 0 && main.canDispatchImmediately());
    await model.close();
    await engine.prompt(id, 'finish-it');
    await engine.prompt(MAIN_AGENT_ID, 'finish-it-too');
    await until('the thread waits', () => engine.thread(id).waitReason?.kind === 'offline');
    await until('the coordinator waits', async () => (await waitReasonOf(engine))?.kind === 'offline');
    expect(engine.thread(id)).toMatchObject({ status: 'queued', lastTurn: { outcome: 'completed' } });
    await engine.threads.stop(id, { by: 'user' });
    expect(engine.thread(id)).toMatchObject({ status: 'stopped' });
    expect(engine.thread(id).waitReason).toBeUndefined();
    await until('the coordinator is told', async () => (await waitReasonOf(engine))?.kind === 'offline');
  });

  test('one model is out of quota and the other cannot be reached: it waits; when another one answers it switches', async ({ open, model }) => {
    await model.listen();
    const config = [
      fakeModelConfig(model, { alias: 'tired', modelName: 'tired-model', type: 'openai' }),
      unreachable(await ADDRESSES['cannot be resolved'](), 'spare', 'openai'),
      { defaultModel: 'testkit' },
    ].reduce((merged: KimiConfig, next: KimiConfig) => mergeKimiConfig(merged, next));
    const engine = await open({ config });
    const store = engine.get(IProjectStoreService);
    await store.update(engine.projectId, { coordinatorModels: [{ model: 'tired' }, { model: 'spare' }] });
    const main = await engine.loop(MAIN_AGENT_ID);
    await until('it uses the first', () => main.data().modelAlias === 'tired');
    const lane = model.lane(MAIN_AGENT_ID);
    lane.script(httpError(429, { type: 'exceeded_current_quota_error', message: 'You reached your usage limit', retryAfterSeconds: 3600 }));
    await engine.prompt(MAIN_AGENT_ID, 'question');
    await until('it waits', async () => (await waitReasonOf(engine))?.kind === 'offline');
    expect(main.data().modelAlias).toBe('spare');

    lane.script(say('Here it is.'));
    await store.update(engine.projectId, { coordinatorModels: [{ model: 'spare' }, { model: 'testkit' }] });
    await until('the setting is taken over', () => main.data().modelAlias === 'spare');
    expect(engine.threads.retryCoordinator()).toBe(true);
    await until('it is idle', () => main.canDispatchImmediately());
    expect(main.data().modelAlias).toBe('testkit');
    expect(await waitReasonOf(engine)).toBeUndefined();
  });
});

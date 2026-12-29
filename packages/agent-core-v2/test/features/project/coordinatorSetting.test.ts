import { mergeKimiConfig, until, type KimiConfig } from '@moonshot-ai/testkit/fixtures';
import { fakeModelConfig, say } from '@moonshot-ai/testkit/model';
import { expect, test as base } from 'vitest';

import { ISessionManager } from '#/app/sessionManager/sessionManager';
import { IProjectStoreService, type UpdateProjectInput } from '#/features/project/projectStore';
import { MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';

import { projectEngineFixtures, type ProjectEngine, type ProjectEngineFixtures } from './projectEngine';

const test = base.extend<ProjectEngineFixtures>(projectEngineFixtures());

async function start(open: ProjectEngineFixtures['open'], model: ProjectEngineFixtures['model']): Promise<ProjectEngine> {
  await model.listen();
  const efforts = { supportEfforts: ['low', 'medium', 'high'], defaultEffort: 'medium', capabilities: ['thinking'] };
  const config = [
    ...['alpha', 'beta', 'gamma'].map((alias) => fakeModelConfig(model, { alias, modelName: `${alias}-model`, ...efforts })),
    { defaultModel: 'testkit' },
  ].reduce((merged: KimiConfig, next: KimiConfig) => mergeKimiConfig(merged, next));
  const engine = await open({ config });
  await engine.get(IProjectStoreService).update(engine.projectId, { coordinatorModels: [{ model: 'alpha' }] });
  await until('the setting is taken over', async () => (await engine.stored()).coordinator?.setting?.models[0]?.model === 'alpha');
  return engine;
}

/** Changes the project while its chat is closed, as on the page of all projects, and opens the chat again. */
async function changeWhileClosed(engine: ProjectEngine, settings: UpdateProjectInput): Promise<void> {
  const manager = engine.get(ISessionManager);
  await manager.close(engine.sessionId);
  await engine.get(IProjectStoreService).update(engine.projectId, settings);
  engine.session = (await manager.resume(engine.sessionId))!;
}

const dataOf = async (engine: ProjectEngine) => (await engine.loop(MAIN_AGENT_ID)).data();

test('a change made while the chat was closed holds for the first message already', async ({ open, model }) => {
  const engine = await start(open, model);
  await changeWhileClosed(engine, { coordinatorModels: [{ model: 'beta', to: 'low' }, { model: 'gamma' }] });
  const lane = model.lane(MAIN_AGENT_ID);
  lane.script(say('Hello.'));
  await engine.prompt(MAIN_AGENT_ID, 'question');
  const request = await lane.waitForRequest(0);
  expect(request.view.model).toBe('beta-model');
  await until('it is idle', async () => (await engine.loop(MAIN_AGENT_ID)).canDispatchImmediately());
  expect(await dataOf(engine)).toMatchObject({ modelAlias: 'beta', thinkingLevel: 'low' });
});

test('a model picked by hand stays when something else changed, and goes when the models did, also over a restart', async ({ open, model }) => {
  const engine = await start(open, model);
  await (await engine.loop(MAIN_AGENT_ID)).setModel('gamma');
  await changeWhileClosed(engine, { name: 'Another name' });
  await until('the chat is open', async () => (await engine.stored()).coordinator?.model === 'gamma');
  expect((await dataOf(engine)).modelAlias).toBe('gamma');
  await engine.reboot();
  await engine.get(IProjectStoreService).update(engine.projectId, { coordinatorModels: [{ model: 'beta' }] });
  engine.session = (await engine.get(ISessionManager).resume(engine.sessionId))!;
  await until('the change is taken over', async () => (await dataOf(engine)).modelAlias === 'beta');
});

test('a chat that does not know its setting yet notes the setting without switching its model', async ({ open, model }) => {
  const engine = await start(open, model);
  const forget = (file: Awaited<ReturnType<ProjectEngine['stored']>>): void => {
    const { setting: _setting, ...known } = file.coordinator!;
    file.coordinator = known;
  };
  await engine.restart(forget);
  await until('it knows it now', async () => (await engine.stored()).coordinator?.setting !== undefined);
  expect((await dataOf(engine)).modelAlias).toBe('alpha');
  const file = engine.threadsFile;
  await engine.get(ISessionManager).close(engine.sessionId);
  await engine.get(IProjectStoreService).update(engine.projectId, { coordinatorModels: [{ model: 'gamma' }] });
  await engine.restart(forget, file);
  await until('it knows the new setting', async () => (await engine.stored()).coordinator?.setting?.models[0]?.model === 'gamma');
  expect((await dataOf(engine)).modelAlias).toBe('alpha');
});

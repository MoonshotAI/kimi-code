import { until } from '@moonshot-ai/testkit/fixtures';
import { held, httpError, say } from '@moonshot-ai/testkit/model';
import { expect, test as base } from 'vitest';

import { ISessionManager } from '#/app/sessionManager/sessionManager';
import { IProjectStoreService } from '#/features/project/projectStore';
import { MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';

import { projectEngineFixtures, type ProjectEngineFixtures } from './projectEngine';

const test = base.extend<ProjectEngineFixtures>(projectEngineFixtures());

test('the activity of a project is known without opening its chat, and each turn and message moves it', async ({ open, model }) => {
  const engine = await open({ config: { extra: { loop_control: { max_attempts_per_step: 1 } } } });
  model.lane(MAIN_AGENT_ID).unscripted({ reply: say('Noted.') });
  const activity = () => engine.get(IProjectStoreService).activity(engine.projectId);
  expect((await activity()).lastActivityAt).toBeUndefined();
  expect((await activity()).recentFinishes).toEqual([]);

  const announced: number[] = [];
  engine.get(IProjectStoreService).onDidChangeProject(({ areas }) => {
    if (areas.includes('threads')) announced.push(Date.now());
  });
  const started = Date.now();
  await engine.prompt(MAIN_AGENT_ID, 'Hello.');
  await until('the message counts', async () => ((await activity()).lastActivityAt ?? 0) >= started);
  await until('it is announced', () => announced.length > 0);

  engine.lane('Done').script(say('Done.'));
  const done = await engine.create('Done');
  await engine.untilStatus(done.id, 'idle');
  engine.lane('Broken').script(httpError(400, { message: 'No.' }));
  const broken = await engine.create('Broken');
  await engine.untilStatus(broken.id, 'failed');
  engine.lane('Stopped').script(held('stopped', say('Never.')));
  const stopped = await engine.create('Stopped');
  await model.hold('stopped').reached();
  await engine.threads.stop(stopped.id, { by: 'user' });
  engine.lane('Cut').script(held('cut', say('Never.')));
  const cut = await engine.create('Cut');
  await model.hold('cut').reached();
  const live = await activity();
  expect(live.recentFinishes.map(({ threadId }) => threadId)).toEqual([broken.id, done.id]);
  for (const status of ['working', 'waiting_on_you', 'queued', 'done'] as const) {
    await engine.threads.updateStatus(done.id, status);
    expect((await activity()).recentFinishes.map(({ threadId }) => threadId), status).toEqual([broken.id]);
  }
  await engine.threads.updateStatus(done.id, 'idle');

  await until('the coordinator is idle', async () => (await engine.loop(MAIN_AGENT_ID)).canDispatchImmediately());
  await engine.threads.list();
  await engine.reboot();
  const cold = await activity();
  expect(engine.get(ISessionManager).get(engine.sessionId)).toBeUndefined();
  expect(cold.recentFinishes.map(({ threadId }) => threadId)).toEqual([cut.id, broken.id, done.id]);
  expect(cold.counts).toMatchObject({ idle: 1, failed: 1, stopped: 1, interrupted: 1 });
  expect(cold.lastActivityAt).toBeGreaterThanOrEqual(started);
});

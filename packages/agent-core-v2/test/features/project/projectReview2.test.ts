import { mergeKimiConfig } from '@moonshot-ai/testkit/fixtures';
import { fakeModelConfig, say } from '@moonshot-ai/testkit/model';
import { expect, test as base } from 'vitest';

import { projectEngineFixtures, type ProjectEngineFixtures } from './projectEngine';

const test = base.extend<ProjectEngineFixtures>(projectEngineFixtures());

test('a thread can change to a model that lacks its stored effort', async ({ open, model }) => {
  await model.listen();
  const engine = await open({
    config: mergeKimiConfig(
      fakeModelConfig(model, { alias: 'planner', supportEfforts: ['low', 'high'], capabilities: ['thinking'] } as never),
      fakeModelConfig(model, { alias: 'worker', supportEfforts: ['max'], capabilities: ['thinking'] } as never),
    ),
  });
  model.lane('main').unscripted({ reply: say('Noted.') });
  const { id } = await engine.create('Alpha', { model: 'planner', thinking: 'high', autoStart: false });
  const changed = await engine.threads.configure(id, { model: 'worker' });
  expect(changed.model).toBe('worker');
  expect(changed.thinking).not.toBe('high');
  expect((await engine.loop(id)).data()).toMatchObject({ modelAlias: 'worker' });
  expect((await engine.loop(id)).data().thinkingLevel).not.toBe('high');
  await expect(engine.threads.configure(id, { model: 'worker', thinking: 'low' })).rejects.toThrow(/not supported/);
  await expect(engine.threads.configure(id, { thinking: 'low' })).rejects.toThrow(/not supported/);
});

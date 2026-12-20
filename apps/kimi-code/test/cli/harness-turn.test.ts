import { writeKimiConfig } from '@moonshot-ai/testkit/fixtures';
import { fakeModelConfig, httpError, say } from '@moonshot-ai/testkit/model';
import { homeFixtures, modelFixtures, type HomeFixtures, type ModelFixtures } from '@moonshot-ai/testkit/vitest';
import { expect, test as base } from 'vitest';

import { runHarnessTurn } from './harness-turn';

const test = base.extend<HomeFixtures & ModelFixtures>({ ...homeFixtures(), ...modelFixtures() });

test('the CLI host sends a single prompt through the SDK and completes the turn', async ({ testHome, model }) => {
  await model.listen();
  await writeKimiConfig(testHome.dataDir, fakeModelConfig(model));
  const prompt = 'Reply with a single word: hi';
  model.script(say('hi'));
  const result = await runHarnessTurn({ homeDir: testHome.dataDir, workDir: testHome.workspace, prompt });
  expect(result.reason).toBe('completed');
  expect(model.requests('main').map(request => request.userTextsSinceReply)).toEqual([[prompt]]);
});

test('the CLI host reports the failed turn when the service refuses the prompt', async ({ testHome, model }) => {
  await model.listen();
  await writeKimiConfig(testHome.dataDir, fakeModelConfig(model));
  model.script(httpError(400, { message: 'Test service refused the prompt.' }));
  const result = await runHarnessTurn({ homeDir: testHome.dataDir, workDir: testHome.workspace, prompt: 'Hello' });
  expect(result.reason).toBe('failed');
  expect(result.error?.message).toContain('Test service refused the prompt.');
});

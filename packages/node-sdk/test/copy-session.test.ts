import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { nodeShellCommand, writeKimiConfig } from '@moonshot-ai/testkit/fixtures';
import { fakeModelConfig, say } from '@moonshot-ai/testkit/model';
import { homeFixtures, modelFixtures, type HomeFixtures, type ModelFixtures } from '@moonshot-ai/testkit/vitest';
import { expect, test as base } from 'vitest';

import { createKimiHarness } from '#/index';

import { TEST_IDENTITY } from './test-identity';

const test = base.extend<ModelFixtures & HomeFixtures>({ ...modelFixtures(), ...homeFixtures() });

test('a copied session keeps the conversation, and session hooks hear of it only when the user opens it', async ({ model, testHome }) => {
  const { root, dataDir, workspace } = testHome;
  const log = join(root, 'hooks.log');
  const heard = async () => (await readFile(log, 'utf8')).trim().split('\n');
  const note = nodeShellCommand(`
    let text = '';
    process.stdin.on('data', (chunk) => { text += chunk; }).on('end', () => {
      const input = JSON.parse(text);
      require('node:fs').appendFileSync(${JSON.stringify(log)}, [input.hook_event_name, input.source ?? input.reason, input.session_id].join(' ') + '\\n');
    });`);
  await model.listen();
  await writeKimiConfig(dataDir, {
    ...fakeModelConfig(model),
    hooks: [{ event: 'SessionStart', command: note }, { event: 'SessionEnd', command: note }],
  });
  model.script(say('The plan is ready.'));
  const harness = createKimiHarness({ homeDir: dataDir, identity: TEST_IDENTITY });
  try {
    const source = await harness.createSession({ workDir: workspace });
    const ended = new Promise<void>((resolve) => {
      source.onEvent((event) => { if (event.type === 'turn.ended') resolve(); });
    });
    await source.prompt('Plan the trip.');
    await ended;

    const copy = await harness.copySession({ id: source.id, title: 'Another trip' });

    expect(copy).toMatchObject({ title: 'Another trip', workDir: source.workDir });
    expect(copy.id).not.toBe(source.id);
    expect(harness.getSession(copy.id)).toBeUndefined();
    expect(await heard()).toEqual([`SessionStart startup ${source.id}`]);

    const opened = await harness.resumeSession({ id: copy.id });
    await source.close();

    expect(JSON.stringify((await opened.getContext()).history)).toContain('The plan is ready.');
    expect(await heard()).toEqual([
      `SessionStart startup ${source.id}`,
      `SessionStart resume ${copy.id}`,
      `SessionEnd exit ${source.id}`,
    ]);
  } finally {
    await harness.close();
  }
});

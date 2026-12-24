import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { until } from '@moonshot-ai/testkit/fixtures';
import { agent as helper, bash, edit, held, read, say, write } from '@moonshot-ai/testkit/model';
import { expect, test as base } from 'vitest';

import { IProjectStoreService } from '#/features/project/projectStore';
import { MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';

import { projectEngineFixtures, type ProjectEngineFixtures } from './projectEngine';

const test = base.extend<ProjectEngineFixtures>(projectEngineFixtures());

test('a file in outputs/ names the thread that made it, however it was made, and keeps it', async ({ open, model }) => {
  const engine = await open();
  const store = engine.get(IProjectStoreService);
  const { outputsDir } = store.pathsOf(engine.projectId);
  const at = (name: string) => join(outputsDir, name);
  await writeFile(at('by-user.md'), 'mine\n');
  model.lane('main').script(write({ path: at('by-coordinator.md'), content: 'plan\n' }), held('planned', say('Planned.')));
  model.lane('main').unscripted({ reply: say('Noted.') });
  await engine.prompt(MAIN_AGENT_ID, 'Plan it.');
  await model.hold('planned').reached();

  engine.lane('Alpha').script(
    write({ path: at('deep/written.md'), content: 'a\n' }),
    bash('echo b > "$KIMI_PROJECT_OUTPUTS/by-command.md"'),
    helper({ description: 'Help', prompt: 'helper-task: write' }),
    say('Done.'),
  );
  model.route('helper', (request) => request.firstUserText.includes('helper-task'))
    .script(write({ path: at('by-helper.md'), content: 'c\n' }), say('It is written now, one short line in a new file, and there is nothing else that I had to change for it.'));
  const alpha = await engine.create('Alpha');
  await engine.untilStatus(alpha.id, 'idle');
  engine.lane('Beta').script(
    read(at('deep/written.md')),
    edit({ path: at('deep/written.md'), old_string: 'a', new_string: 'changed' }),
    say('Changed.'),
  );
  const beta = await engine.create('Beta');
  await engine.untilStatus(beta.id, 'idle');
  model.hold('planned').release();
  await until('the coordinator is idle', async () => (await engine.loop(MAIN_AGENT_ID)).canDispatchImmediately());

  const authors = async () =>
    Object.fromEntries((await engine.get(IProjectStoreService).listOutputs(engine.projectId)).map(({ path, threadId }) => [path, threadId]));
  const expected = {
    'by-user.md': undefined,
    'by-coordinator.md': undefined,
    'deep/written.md': alpha.id,
    'by-command.md': alpha.id,
    'by-helper.md': alpha.id,
  };
  await until('the last file has its author', async () => (await authors())['by-helper.md'] !== undefined);
  expect(await authors()).toEqual(expected);
  await engine.restart();
  expect(await authors()).toEqual(expected);

  await rm(at('by-command.md'));
  await engine.get(IProjectStoreService).recordOutputAuthor(engine.projectId, ['by-helper.md'], { threadId: beta.id, since: 0 });
  expect((await authors())['by-helper.md']).toBe(alpha.id);
  await engine.get(IProjectStoreService).recordOutputAuthor(engine.projectId, ['by-user.md'], { threadId: beta.id, since: Date.now() });
  await writeFile(at('by-command.md'), 'mine now\n');
  expect(await authors()).toMatchObject({ 'by-user.md': beta.id, 'by-command.md': undefined });
});

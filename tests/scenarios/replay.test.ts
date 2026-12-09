import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { expectGolden } from '@moonshot-ai/testkit/fixtures';
import { KapRecorder, type KapTurnsPage } from '@moonshot-ai/testkit/kap';
import { edit, held, say, withUsage } from '@moonshot-ai/testkit/model';
import { expect, test as base } from 'vitest';

import { scenarioFixtures, type ScenarioFixtures } from './support/scenario';

const test = base.extend<ScenarioFixtures>(scenarioFixtures({ serverVersion: '0.0.0-fixture' }));

test('records a KAP first turn at visible stream checkpoints, with a second client that subscribes mid-turn', async ({ kap, model }) => {
  const socket = await kap.connect();
  const { id } = await kap.createSession();
  const page = () => kap.rest.get<KapTurnsPage>(`/api/v1/sessions/${id}/agents/main/turns`);
  const initial = await page();
  const meta = await kap.rest.get<{ kimi_agent_protocol_version: string }>('/api/v1/meta');
  const recorder = new KapRecorder(id);
  recorder.watch('primary', socket);
  await socket.subscribe(id);
  recorder.checkpoint('subscribed');
  model.script(held('partial', withUsage({ input: 20, output: 3 }, say(['First', ' answer'])), 1));
  const late = await kap.connect();
  let lateInitial = initial;
  await kap.prompt(id, 'A question');
  await model.hold('partial').reached();
  try {
    await expect.poll(() => socket.turns(id)[0]?.items.find(item => item.type === 'assistant_message')?.['text']).toBe('First');
    recorder.checkpoint('partial');
    lateInitial = await page();
    recorder.watch('late', late);
    await late.subscribe(id);
    await expect.poll(() => late.turns(id)[0]?.items.find(item => item.type === 'assistant_message')?.['text']).toBe('First');
    recorder.checkpoint('late-subscribed');
  } finally {
    model.hold('partial').release();
  }
  await kap.waitIdle(id);
  await socket.waitFor(f => f.type === 'turn.ended' && f['session_id'] === id);
  await late.waitFor(f => f.type === 'turn.ended' && f['session_id'] === id);
  recorder.checkpoint('completed');
  const final = await page();
  const spec = await (await kap.rest.raw('/openapi.json')).json() as { info: { version: string } };
  const recording = recorder.recording({
    serverVersion: spec.info.version,
    kapVersion: meta.kimi_agent_protocol_version,
    pages: { primary: { initial, final }, late: { initial: lateInitial, final } },
  });
  await expectGolden(fileURLToPath(new URL('./recordings/first-turn/trace.json', import.meta.url)), recording, {
    kind: 'replay',
    refreshCommand: 'pnpm qa:refresh replay',
  });
});

test('serves the same file changes for a turn that edited several files after a server restart', async ({ kap, model }) => {
  const session = await kap.createSession();
  await writeFile(join(session.cwd, 'README.md'), '# Demo\n\nOld intro line.\nKeep me.\n');
  await writeFile(join(session.cwd, 'notes.txt'), 'alpha\nbeta\n');
  model.script(
    edit({ path: join(session.cwd, 'notes.txt'), old_string: 'beta', new_string: 'gamma' }),
    edit({ path: join(session.cwd, 'README.md'), old_string: 'Old intro line.', new_string: 'New intro line.\nSecond intro line.' }),
    say('Edited both.'),
  );
  const turnChanges = () => kap.rest.get<unknown>(`/api/v1/sessions/${session.id}/file-history/changes?turn_number=0`);

  await kap.prompt(session.id, 'Edit both files');
  await kap.waitIdle(session.id);
  const live = {
    recorded: true,
    changes: [
      { path: 'README.md', status: 'modified', additions: 2, deletions: 1 },
      { path: 'notes.txt', status: 'modified', additions: 1, deletions: 1 },
    ],
  };
  expect(await turnChanges()).toEqual(live);

  await kap.restart();
  expect(await turnChanges()).toEqual(live);
});

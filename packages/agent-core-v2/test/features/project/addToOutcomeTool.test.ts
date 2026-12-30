import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { until } from '@moonshot-ai/testkit/fixtures';
import { bash, call, say, write } from '@moonshot-ai/testkit/model';
import { expect, test as base } from 'vitest';

import { ISessionManager } from '#/app/sessionManager/sessionManager';
import { IProjectStoreService } from '#/features/project/projectStore';
import { MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import { ISessionContext } from '#/session/sessionContext/sessionContext';

import { projectEngineFixtures, type ProjectEngine, type ProjectEngineFixtures } from './projectEngine';

const test = base.extend<ProjectEngineFixtures>(projectEngineFixtures());

const mainIdle = (engine: ProjectEngine) =>
  until('the chat is idle', async () => (await engine.loop(MAIN_AGENT_ID)).canDispatchImmediately());

test('a sub-session and the coordinator add results, also a sub-session that may change nothing', async ({ open, model }) => {
  const engine = await open();
  const store = engine.get(IProjectStoreService);
  const { outcomeDir } = store.pathsOf(engine.projectId);
  const { role } = await store.writeRole(engine.projectId, undefined, { name: 'Reader', access: { off: ['edit', 'commands'], servers: {}, newServers: true } });
  model.lane('main').unscripted({ reply: say('Noted.') });
  const lane = engine.lane('Alpha');
  lane.script(
    bash('echo result > result.txt'),
    write({ path: join(outcomeDir, 'result.txt'), content: 'x' }, { invalid: true }),
    call('AddToOutcome', { add: [{ path: 'result.txt', note: 'The numbers' }] }),
    say('Done.'),
  );
  const alpha = await engine.create('Alpha');
  await engine.untilStatus(alpha.id, 'idle');
  expect(lane.requests()[2]!.texts('tool').at(-1)).toContain('only with AddToOutcome');
  expect(lane.requests()[3]!.texts('tool').at(-1)).toContain(join(outcomeDir, 'result.txt'));
  await until('the report came in', () => model.requests('main').some(({ rawBody }) => rawBody.includes('Added to Outcome: [result.txt]')));

  engine.lane('Beta').script(call('AddToOutcome', { add: [{ name: 'review.md', content: 'Fine.' }] }), say('Done.'));
  const beta = await engine.create('Beta', { role: role.id });
  await engine.untilStatus(beta.id, 'idle');
  await mainIdle(engine);
  model.script(call('AddToOutcome', { add: [{ name: 'plan.md', content: '# Plan' }] }), say('The plan is there.'));
  const before = model.requests('main').length;
  await engine.prompt(MAIN_AGENT_ID, 'Keep the plan.');
  await model.lane('main').waitForRequest(before + 1);
  await mainIdle(engine);
  const { outcome } = (await store.getSnapshot(engine.projectId))!;
  expect(outcome.map(({ name, by, note }) => [name, by, note]).toSorted()).toEqual([
    ['plan.md', MAIN_AGENT_ID, undefined], ['result.txt', alpha.id, 'The numbers'], ['review.md', beta.id, undefined],
  ]);
  for (const { rawBody } of model.requests()) expect(rawBody).not.toMatch(/outputs folder|KIMI_PROJECT_OUTPUTS|PinFiles|[\\/]outputs\b/);
});

/** Puts PinFiles in the place of AddToOutcome in every stored record, and takes out what was said about the role. */
function asBefore(value: unknown): unknown {
  if (value === 'AddToOutcome') return 'PinFiles';
  if (Array.isArray(value)) return value.map(asBefore);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'roleVersion').map(([key, entry]) => [key, asBefore(entry)]));
}

test('a sub-session that started with PinFiles gets AddToOutcome in its place, and is told once', async ({ open, model }) => {
  const engine = await open();
  model.lane('main').unscripted({ reply: say('Noted.') });
  const lane = engine.lane('Alpha');
  lane.script(say('Alpha is ready.'));
  const { id } = await engine.create('Alpha');
  await engine.untilStatus(id, 'idle');
  await mainIdle(engine);
  const dir = engine.session.accessor.get(ISessionContext).sessionDir;
  await engine.reboot();
  for (const name of (await readdir(dir, { recursive: true })).filter((entry) => entry.endsWith('wire.jsonl'))) {
    const lines = (await readFile(join(dir, name), 'utf8')).split('\n').filter((line) => line.trim() !== '');
    await writeFile(join(dir, name), `${lines.map((line) => JSON.stringify(asBefore(JSON.parse(line)))).join('\n')}\n`);
  }
  engine.session = (await engine.get(ISessionManager).resume(engine.sessionId))!;

  model.expectCacheBreak('the sub-session has another tool');
  lane.script(call('AddToOutcome', { add: [{ name: 'a.md', content: 'x' }] }), say('Added.'), say('Again.'));
  await engine.prompt(id, 'Add it.');
  const [first, second] = [await lane.waitForRequest(1), await lane.waitForRequest(2)];
  const offered = first.view.tools.map(({ name }) => name);
  expect(offered).toContain('AddToOutcome');
  expect(offered).not.toContain('PinFiles');
  expect(first.rawBody).toMatch(/Your role changed\. This replaces.*with AddToOutcome/);
  expect(first.rawBody).not.toMatch(/<tools_(?:added|removed)>[^<]*AddToOutcome/);
  expect(second.texts('tool').at(-1)).toContain('"ok":true');
  await engine.untilStatus(id, 'idle');
  await engine.prompt(id, 'And now?');
  const third = await lane.waitForRequest(3);
  expect(third.rawBody.split('Your role changed.')).toHaveLength(2);
  await engine.untilStatus(id, 'idle');
  await mainIdle(engine);
});

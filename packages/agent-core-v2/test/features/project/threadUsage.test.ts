import { until } from '@moonshot-ai/testkit/fixtures';
import { agent as subagent, held, say, withUsage } from '@moonshot-ai/testkit/model';
import { expect, test as base } from 'vitest';

import { MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import { IProjectStoreService } from '#/features/project/projectStore';

import { projectEngineFixtures, type ProjectEngineFixtures } from './projectEngine';

const test = base.extend<ProjectEngineFixtures>(projectEngineFixtures());

const usage = (input: number, output: number, cacheRead = 0) => ({ input, output, cacheRead });

test('whoever hears that threads changed reads counts and usage that are at least as new', async ({ open, model }) => {
  const engine = await open();
  const store = engine.get(IProjectStoreService);
  const stale: string[] = [];
  const checks: Promise<unknown>[] = [];
  store.onDidChangeProject((event) => {
    if (!event.areas.includes('threads') && !event.areas.includes('usage')) return;
    const live = engine.threads.getSync(id);
    checks.push(
      Promise.all([store.threadCounts(engine.projectId), store.usage(engine.projectId)]).then(([counts, used]) => {
        const now = engine.threads.getSync(id)?.status;
        if (live?.status === 'idle' && now === 'idle' && counts.idle !== 1) stale.push(JSON.stringify(counts));
        const stored = used.threads.find((thread) => thread.threadId === id)?.usage.output ?? 0;
        if (stored < (live?.usage?.output ?? 0)) stale.push(`usage ${String(stored)}`);
      }),
    );
  });
  let id = '';
  engine.lane('Alpha').script(held('alpha', withUsage(usage(10, 5), say('Done.'))));
  model.lane('main').unscripted({ reply: say('Noted.') });
  ({ id } = await engine.create('Alpha'));
  model.hold('alpha').release();
  await engine.untilStatus(id, 'idle');
  await engine.threads.list();
  expect((await store.threadCounts(engine.projectId)).idle).toBe(1);
  await engine.threads.configure(id, { status: 'done' });
  expect(await store.threadCounts(engine.projectId)).toMatchObject({ idle: 0, done: 1 });
  await until('the changes were announced', () => checks.length >= 2);
  await Promise.all(checks);
  expect(stale).toEqual([]);
  await until('the coordinator is idle', async () => (await engine.loop(MAIN_AGENT_ID)).canDispatchImmediately());
});

test('usage of a thread includes its subagents and survives a restart; the coordinator has its own', async ({ open, model }) => {
  const engine = await open();
  const areas: string[] = [];
  const store = engine.get(IProjectStoreService);
  const countsWhenTold: number[] = [];
  store.onDidChangeProject((event) => {
    areas.push(...event.areas);
    if (event.areas.includes('threads')) {
      void store.threadCounts(engine.projectId).then((counts) => countsWhenTold.push(counts.idle));
    }
  });
  engine.lane('Alpha').script(
    withUsage(usage(100, 10), subagent({ description: 'Look', prompt: 'subagent-task: look around' })),
    withUsage(usage(300, 30, 50), say('Done.')),
  );
  model
    .route('helper', (request) => request.firstUserText.includes('subagent-task') || request.userTextsSinceReply.join('\n').includes('subagent-task'))
    .script(withUsage(usage(1000, 100), say('It is a parser with one entry point and three small helpers, all in one file, covered by tests.')));
  model.lane('main').unscripted({ reply: withUsage(usage(7, 1), say('Noted.')) });
  const { id } = await engine.create('Alpha');
  await engine.untilStatus(id, 'idle');
  await until('the project counts it as idle when told', () => countsWhenTold.at(-1) === 1);
  await model.lane('main').waitForRequest(0);
  await until('the coordinator is idle', async () => (await engine.loop(MAIN_AGENT_ID)).canDispatchImmediately());

  const expected = { output: 140, cacheRead: 50, turns: 1 };
  expect(engine.thread(id).usage).toMatchObject(expected);
  const input = engine.thread(id).usage!.input;
  expect([1350, 1400]).toContain(input);
  await engine.restart();
  expect((await engine.threads.get(id))?.usage).toMatchObject({ ...expected, input });
  await until('the coordinator usage is stored', async () => (await engine.stored()).coordinatorUsage?.turns === 1);
  expect((await engine.stored()).coordinatorUsage).toMatchObject({ input: 7, output: 1, turns: 1 });
  expect(areas).toContain('threads');
});

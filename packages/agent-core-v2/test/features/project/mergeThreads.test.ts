import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { createGitRepository, gitOutput, until } from '@moonshot-ai/testkit/fixtures';
import { bash, call, held, say, type FakeModel } from '@moonshot-ai/testkit/model';
import { expect, test as base } from 'vitest';

import { MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';

import { projectEngineFixtures, type ProjectEngine, type ProjectEngineFixtures } from './projectEngine';

const test = base.extend<ProjectEngineFixtures>(projectEngineFixtures());

const as = 'git -c user.email=t@example.com -c user.name=Thread';
const finished = call('WrapUp', { recap: 'The theme is ready.' }, { text: 'Ready.' });

const idle = (engine: ProjectEngine) =>
  until('the chat is idle', async () => (await engine.loop(MAIN_AGENT_ID)).canDispatchImmediately());

async function openRepository(open: ProjectEngineFixtures['open'], model: FakeModel): Promise<ProjectEngine> {
  const engine = await open();
  await createGitRepository(engine.home.workspace, { files: { 'app.txt': 'one\n' } });
  gitOutput(engine.home.workspace, 'config', 'user.email', 'o@example.com');
  gitOutput(engine.home.workspace, 'config', 'user.name', 'Owner');
  model.lane('main').unscripted({ reply: say('Noted.') });
  return engine;
}

/** What the coordinator got back from its last call. */
async function ask(engine: ProjectEngine, model: FakeModel, prompt: string, args: Record<string, unknown>): Promise<string> {
  const before = model.requests('main').length;
  model.script(call('MergeThreads', args), say('All right.'));
  await engine.prompt(MAIN_AGENT_ID, prompt);
  const request = await model.lane('main').waitForRequest(before + 1);
  await idle(engine);
  return request.texts('tool').at(-1)!;
}

const app = (engine: ProjectEngine) => readFile(join(engine.home.workspace, 'app.txt'), 'utf8');

test('a report of a thread merges nothing; the words of the user do', async ({ open, model }) => {
  const engine = await openRepository(open, model);
  engine.lane('Theme').script(held('working', bash(`echo dark > app.txt && ${as} commit -qam theme`)), finished, say('Done.'));
  const { id } = await engine.create('Theme', { worktree: true });
  model.script(call('MergeThreads', { thread_ids: [id] }), say('I will ask.'));
  await model.hold('working').reached();
  model.hold('working').release();
  const refused = await model.lane('main').waitForRequest(1);
  await idle(engine);
  expect(refused.texts('tool').at(-1)).toContain('nothing was merged');
  expect(refused.rawBody).toMatch(/Finished work that is not[^<]*Theme/);
  expect(await app(engine)).toBe('one\n');

  const before = gitOutput(engine.home.workspace, 'rev-parse', 'HEAD').trim();
  const result = JSON.parse(await ask(engine, model, 'Add to main on this computer', { thread_ids: [id] }));
  expect(result).toMatchObject({ pushed: false, results: [{ thread_id: id, title: 'Theme', result: 'merged', branch_was_at: before }] });
  expect(await app(engine)).toBe('dark\n');
});

test('a solved conflict is merged without a second approval, also when the app was closed in between', async ({ open, model }) => {
  const engine = await openRepository(open, model);
  const lane = engine.lane('Theme');
  lane.script(bash(`echo dark > app.txt && ${as} commit -qam theme`), finished, say('Done.'));
  const { id } = await engine.create('Theme', { worktree: true });
  await model.lane('main').waitForRequest(0);
  await idle(engine);
  await writeFile(join(engine.home.workspace, 'app.txt'), 'cream\n');
  gitOutput(engine.home.workspace, 'commit', '-qam', 'cream');

  lane.script(held('solving', say('Never heard.')));
  const asked = await ask(engine, model, 'Add to main on this computer', { thread_ids: [id] });
  expect(JSON.parse(asked)).toMatchObject({ results: [{ result: 'conflict_being_solved', conflict_files: ['app.txt'] }] });
  await model.hold('solving').reached();
  await engine.restart();
  await engine.untilStatus(id, 'interrupted');
  expect(await app(engine)).toBe('cream\n');

  lane.script(bash(`echo both > app.txt && git add app.txt && ${as} commit -qm resolve`), finished, say('Solved.'));
  const before = model.requests('main').length;
  await engine.threads.continueInterrupted([id]);
  await until('the work is merged', async () => (await app(engine)) === 'both\n');
  const told = await model.lane('main').waitForRequest(before);
  await idle(engine);
  expect(told.rawBody).toContain('added this work to main on this computer');
  expect(model.requests('main').length).toBe(before + 1);
});

test('stopping the thread ends the approval', async ({ open, model }) => {
  const engine = await openRepository(open, model);
  const lane = engine.lane('Theme');
  lane.script(bash(`echo dark > app.txt && ${as} commit -qam theme`), finished, say('Done.'));
  const { id } = await engine.create('Theme', { worktree: true });
  await model.lane('main').waitForRequest(0);
  await idle(engine);
  await writeFile(join(engine.home.workspace, 'app.txt'), 'cream\n');
  gitOutput(engine.home.workspace, 'commit', '-qam', 'cream');
  lane.script(held('solving', say('Never heard.')));
  await ask(engine, model, 'Add to main on this computer', { thread_ids: [id] });
  await model.hold('solving').reached();
  const before = model.requests('main').length;
  await engine.threads.stop(id);
  expect((await model.lane('main').waitForRequest(before)).rawBody).toContain('That approval has ended');
  await idle(engine);
  expect(JSON.parse(await ask(engine, model, 'And now?', { thread_ids: [id], cancel: true }))).toEqual({ cancelled: [], not_waiting: [id] });
});

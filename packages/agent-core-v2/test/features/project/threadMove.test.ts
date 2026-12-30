import { existsSync } from 'node:fs';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { createGitRepository, until } from '@moonshot-ai/testkit/fixtures';
import { bash, call, held, say, type FakeModel, type ModelRequest } from '@moonshot-ai/testkit/model';
import { expect, test as base } from 'vitest';

import { ISessionInteractionBridge } from '#/features/project/sessionInteractionBridge';
import { IProjectWorktreeService } from '#/features/project/projectWorktrees';
import { FOLDER_TRUST_NO, FOLDER_TRUST_QUESTION_TAG, FOLDER_TRUST_YES } from '#/features/project/tools/threadMoveTool';
import { interactions } from '#/human/interaction/facade';
import { IProjectTrustStore } from '#/project/projectTrust/projectTrustStore';
import { MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';

import { projectEngineFixtures, type ProjectEngine, type ProjectEngineFixtures } from './projectEngine';

const test = base.extend<ProjectEngineFixtures>(projectEngineFixtures());

async function openRepository(open: ProjectEngineFixtures['open'], model: FakeModel): Promise<ProjectEngine> {
  const engine = await open();
  await createGitRepository(engine.home.workspace, { files: { 'app.txt': 'one\n' } });
  model.lane('main').unscripted({ reply: say('Noted.') });
  return engine;
}

interface RequestBody {
  readonly system?: unknown;
  readonly tools?: unknown;
  readonly messages: readonly unknown[];
}

/** The prompt cache holds: the later request repeats the earlier one word for word and only adds to its end. */
function expectSamePrefix(before: ModelRequest, after: ModelRequest): void {
  const earlier = before.body as RequestBody;
  const later = after.body as RequestBody;
  expect(later.system).toEqual(earlier.system);
  expect(later.tools).toEqual(earlier.tools);
  expect(later.messages.length).toBeGreaterThan(earlier.messages.length);
  expect(later.messages.slice(0, earlier.messages.length)).toEqual(earlier.messages);
}

const idle = (engine: ProjectEngine, id: string, requests: number) =>
  until(`thread ${id} answered ${requests} requests and rests`, () =>
    engine.lane(engine.thread(id).title).requests().length === requests && engine.thread(id).status === 'idle');

const lastTool = (request: ModelRequest | undefined): string => request?.texts('tool').at(-1) ?? '';

/** The folder that `pwd` printed in the last tool result. */
const pwdOf = (request: ModelRequest | undefined): Promise<string> =>
  realpath(lastTool(request).split('\n').find((line) => line.startsWith('/'))?.trim() ?? '');

test('an idle thread moves to a new worktree and keeps its prompt cache, also after a restart', async ({ open, model }) => {
  const engine = await openRepository(open, model);
  const main = await realpath(engine.home.workspace);
  const lane = engine.lane('Alpha');
  lane.script(say('Looked.'), bash('pwd'), say('Here.'), say('Still here.'));
  const { id } = await engine.create('Alpha');
  await idle(engine, id, 1);

  const moved = await engine.threads.move(id, { kind: 'worktree' });
  expect(moved).toMatchObject({ kind: 'moved', waits: false, from: { kind: 'main' } });
  const workspace = engine.thread(id).workspace;
  expect(workspace).toMatchObject({ kind: 'worktree', link: 'attached' });
  const folder = await realpath(workspace!.path);
  expect(folder).not.toBe(main);

  await engine.prompt(id, 'where are you');
  await idle(engine, id, 3);
  const [first, second, third] = lane.requests();
  expectSamePrefix(first!, second!);
  expectSamePrefix(second!, third!);
  expect(second!.rawBody).toContain('The current working directory has moved from');
  expect(await pwdOf(third)).toBe(folder);

  await engine.restart();
  await engine.prompt(id, 'and now');
  await idle(engine, id, 4);
  expectSamePrefix(third!, lane.requests()[3]!);
  expect(engine.thread(id).workspace).toMatchObject({ kind: 'worktree', path: workspace!.path });
});

test('a working thread finishes its step, moves, and runs its next command in the new folder', async ({ open, model }) => {
  const engine = await openRepository(open, model);
  const main = await realpath(engine.home.workspace);
  const lane = engine.lane('Beta');
  lane.script(held('step', bash('pwd')), bash('pwd'), say('Done.'));
  const { id } = await engine.create('Beta');
  await model.hold('step').reached();

  const moved = await engine.threads.move(id, { kind: 'worktree', branch: 'beta-work' });
  expect(moved).toMatchObject({ kind: 'moved', waits: true });
  expect(engine.thread(id).workspace).toMatchObject({ kind: 'main' });
  model.hold('step').release();
  await idle(engine, id, 3);

  const [first, second, third] = lane.requests();
  expect(await pwdOf(second)).toBe(main);
  expect(second!.rawBody).toContain('The current working directory has moved from');
  const workspace = engine.thread(id).workspace;
  expect(workspace).toMatchObject({ kind: 'worktree', branch: 'beta-work' });
  expect(await pwdOf(third)).toBe(await realpath(workspace!.path));
  expectSamePrefix(first!, second!);
  expectSamePrefix(second!, third!);
});

test('a failed move leaves the thread working where it was', async ({ open, model }) => {
  const engine = await openRepository(open, model);
  const main = await realpath(engine.home.workspace);
  const lane = engine.lane('Gamma');
  lane.script(say('Looked.'), bash('pwd'), say('Here.'));
  const { id } = await engine.create('Gamma');
  await idle(engine, id, 1);

  await expect(engine.threads.move(id, { kind: 'worktree', base: 'no-such-branch' })).rejects.toThrow(/no-such-branch/);
  expect(engine.thread(id).workspace).toMatchObject({ kind: 'main' });
  await engine.prompt(id, 'go on');
  await idle(engine, id, 3);
  expect(await pwdOf(lane.requests()[2])).toBe(main);
  expect(lane.requests()[1]!.rawBody).not.toContain('The current working directory has moved from');
});

test('back to the main folder: the worktree it leaves stays with its changes', async ({ open, model }) => {
  const engine = await openRepository(open, model);
  const main = await realpath(engine.home.workspace);
  const lane = engine.lane('Delta');
  lane.script(bash('echo draft > notes.txt'), say('Wrote it.'), bash('pwd'), say('Here.'));
  const { id } = await engine.create('Delta', { worktree: true });
  await idle(engine, id, 2);
  const worktree = engine.thread(id).workspace;
  expect(worktree).toMatchObject({ kind: 'worktree' });

  await engine.threads.move(id, { kind: 'main' });
  expect(engine.thread(id).workspace).toMatchObject({ kind: 'main' });
  expect(await readFile(join(worktree!.path, 'notes.txt'), 'utf8')).toBe('draft\n');
  const records = await engine.get(IProjectWorktreeService).list(engine.projectId);
  expect(records.find((record) => record.path === worktree!.path)).toMatchObject({ state: 'kept', lastThreadId: id });

  await engine.prompt(id, 'go on');
  await idle(engine, id, 4);
  expect(await pwdOf(lane.requests()[3])).toBe(main);
  expect(existsSync(worktree!.path)).toBe(true);
});

test('uncommitted changes in the main folder stop a move until the user said whether to copy them', async ({ open, model }) => {
  const engine = await openRepository(open, model);
  engine.lane('Eps').script(say('Looked.'));
  const { id } = await engine.create('Eps');
  await idle(engine, id, 1);
  await writeFile(join(engine.home.workspace, 'app.txt'), 'two\n');

  expect(await engine.threads.move(id, { kind: 'worktree' })).toEqual({ kind: 'uncommitted', files: ['app.txt'] });
  expect(engine.thread(id).workspace).toMatchObject({ kind: 'main' });
  await engine.threads.move(id, { kind: 'worktree', includeUncommitted: true });
  expect(await readFile(join(engine.thread(id).workspace!.path, 'app.txt'), 'utf8')).toBe('two\n');
});

test('another folder: only the user trusts it, and only their words move a thread there', async ({ open, model }) => {
  const engine = await openRepository(open, model);
  const folder = join(engine.home.home, 'Developer', 'api');
  await mkdir(folder, { recursive: true });
  const target = await realpath(folder);
  engine.lane('Zeta').script(say('Looked.'), say('Here.'));
  const { id } = await engine.create('Zeta');
  await idle(engine, id, 1);
  const coordinator = model.lane('main');
  await until('the coordinator heard the report', () => coordinator.requests().length >= 1);

  const askTrust = async (answer: string): Promise<string> => {
    const before = coordinator.requests().length;
    model.script(call('ThreadMove', { thread_id: id, to: 'folder', path: folder }), say('Done.'));
    await engine.prompt(MAIN_AGENT_ID, 'continue this in ~/Developer/api');
    const question = await until('the trust question', () =>
      interactions.findOne({ kind: 'question', resolved: false, tags: { [FOLDER_TRUST_QUESTION_TAG]: target } }));
    await expect(
      engine.session.accessor.get(ISessionInteractionBridge).resolveInteraction({ interactionId: question.id, answers: { a: FOLDER_TRUST_YES } }),
    ).rejects.toThrow(/Only the user/);
    const text = (question.payload as { questions: { question: string }[] }).questions[0]!.question;
    interactions.respond(question.id, { answers: { [text]: answer } });
    const request = await coordinator.waitForRequest(before + 1);
    return lastTool(request);
  };

  expect(await askTrust(FOLDER_TRUST_NO)).toContain('did not trust');
  expect(engine.thread(id).workspace).toMatchObject({ kind: 'main' });
  expect(await engine.get(IProjectTrustStore).forRoot(target).get()).toBe(false);

  const before = coordinator.requests().at(-1)!;
  expect(JSON.parse(await askTrust(FOLDER_TRUST_YES))).toMatchObject({ kind: 'folder', moved_to: target });
  expect(engine.thread(id).workspace).toEqual({ kind: 'folder', path: target });
  expect(await engine.get(IProjectTrustStore).forRoot(target).get()).toBe(true);
  expectSamePrefix(before, coordinator.requests().at(-1)!);

  await engine.threads.move(id, { kind: 'main' });
  const report = coordinator.requests().length;
  model.script(call('ThreadMove', { thread_id: id, to: 'folder', path: folder }), say('I will ask.'));
  await engine.prompt(id, 'say hello');
  const refused = await coordinator.waitForRequest(report + 1);
  expect(lastTool(refused)).toContain('did not ask');
  expect(engine.thread(id).workspace).toMatchObject({ kind: 'main' });
});

test('work left in an earlier worktree stays listed and is merged first, and the result names the other worktree', async ({ open, model }) => {
  const engine = await openRepository(open, model);
  const commit = 'git -c user.email=t@example.com -c user.name=Thread';
  engine.lane('Eta').script(
    bash(`echo dark > app.txt && ${commit} commit -qam theme`),
    say('Committed.'),
    bash(`echo wide > layout.txt && git add layout.txt && ${commit} commit -qm layout`),
    say('Committed again.'),
  );
  const { id } = await engine.create('Eta', { worktree: true });
  await idle(engine, id, 2);
  const first = engine.thread(id).workspace as { worktreeId: string; path: string };
  await engine.threads.move(id, { kind: 'worktree' });
  const second = engine.thread(id).workspace as { worktreeId: string; path: string };
  expect(second.worktreeId).not.toBe(first.worktreeId);
  await engine.prompt(id, 'now the layout');
  await idle(engine, id, 4);

  const worktrees = engine.get(IProjectWorktreeService);
  const preview = await worktrees.mergePreview(engine.projectId);
  expect(preview.items.map((item) => item.worktreeId)).toEqual([first.worktreeId]);

  const coordinator = model.lane('main');
  await until('the coordinator is idle', async () => (await engine.loop(MAIN_AGENT_ID)).canDispatchImmediately());
  const before = coordinator.requests().length;
  model.script(call('MergeThreads', { thread_ids: [id] }), say('Added.'));
  await engine.prompt(MAIN_AGENT_ID, 'Add Eta to main on this computer');
  const result = JSON.parse(lastTool(await coordinator.waitForRequest(before + 1))) as Record<string, unknown>;
  expect(result).toMatchObject({
    results: [{ thread_id: id, result: 'merged' }],
    left_behind: [{ thread_id: id, worktree: second.path, unmerged_commits: 1, next: expect.stringContaining('Call MergeThreads again') }],
  });
  expect(await readFile(join(engine.home.workspace, 'app.txt'), 'utf8')).toBe('dark\n');
  await until('the coordinator is idle', async () => (await engine.loop(MAIN_AGENT_ID)).canDispatchImmediately());
});

test('the helpers of a thread move with it and keep their prompt cache', async ({ open, model }) => {
  const engine = await openRepository(open, model);
  engine.lane('Theta').script(
    call('Agent', { description: 'Look', prompt: 'Look where you are.', subagent_type: 'coder', run_in_background: true }),
    say('My helper looks.'),
    say('Heard it.'),
  );
  const helper = model.scriptFor('Look where you are.', held('helper', bash('pwd')), bash('pwd'), say('Looked.'));
  const { id } = await engine.create('Theta');
  await model.hold('helper').reached();
  await engine.threads.move(id, { kind: 'worktree' });
  await until('the thread moved', () => engine.thread(id).workspace?.kind === 'worktree');
  const folder = await realpath(engine.thread(id).workspace!.path);
  model.hold('helper').release();
  await until('the helper looked twice', () => helper.requests().length === 3);
  const [first, second, third] = helper.requests();
  expect(await pwdOf(second)).toBe(folder);
  expect(await pwdOf(third)).toBe(folder);
  expectSamePrefix(first!, second!);
  expectSamePrefix(second!, third!);
  await idle(engine, id, 3);
});

test('a message instead of a button leaves the thread where it was and goes to the coordinator', async ({ open, model }) => {
  const engine = await openRepository(open, model);
  const folder = join(engine.home.home, 'Developer', 'web');
  await mkdir(folder, { recursive: true });
  const target = await realpath(folder);
  engine.lane('Iota').script(say('Looked.'));
  const { id } = await engine.create('Iota');
  await idle(engine, id, 1);
  const coordinator = model.lane('main');
  await until('the coordinator heard the report', () => coordinator.requests().length >= 1);
  const before = coordinator.requests().length;
  model.script(call('ThreadMove', { thread_id: id, to: 'folder', path: folder }), say('I see.'));
  await engine.prompt(MAIN_AGENT_ID, 'continue this in ~/Developer/web');
  const question = await until('the trust question', () =>
    interactions.findOne({ kind: 'question', resolved: false, tags: { [FOLDER_TRUST_QUESTION_TAG]: target } }));
  expect((question.payload as { questions: { folderTrust: { shown: string } }[] }).questions[0]!.folderTrust.shown).toMatch(/Developer\/web$/);
  await engine.prompt(MAIN_AGENT_ID, 'yes');
  const request = await coordinator.waitForRequest(before + 1);
  expect(lastTool(request)).toContain('instead of answering the trust question');
  expect(engine.thread(id).workspace).toMatchObject({ kind: 'main' });
  expect(await engine.get(IProjectTrustStore).forRoot(target).get()).toBe(false);
  await until('the message reached the coordinator', () => coordinator.requests().some((item) => item.userTextsSinceReply.includes('yes')));
});

test('a worktree left without work is not listed as work to add', async ({ open, model }) => {
  const engine = await openRepository(open, model);
  engine.lane('Kappa').script(say('Looked.'));
  const { id } = await engine.create('Kappa', { worktree: true });
  await idle(engine, id, 1);
  await engine.threads.move(id, { kind: 'main' });
  expect((await engine.get(IProjectWorktreeService).mergePreview(engine.projectId)).items).toEqual([]);
});

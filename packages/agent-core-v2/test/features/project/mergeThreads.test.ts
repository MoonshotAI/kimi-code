import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { createGitRepository, gitOutput, until } from '@moonshot-ai/testkit/fixtures';
import { bash, batch, call, held, say, type FakeModel, type ModelRequest } from '@moonshot-ai/testkit/model';
import { describe, expect, test as base } from 'vitest';

import { MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';

import { IProjectStoreService } from '#/features/project/projectStore';
import { projectEngineFixtures, type ProjectEngine, type ProjectEngineFixtures, type ProjectEngineOptions } from './projectEngine';

const test = base.extend<ProjectEngineFixtures>(projectEngineFixtures());

const as = 'git -c user.email=t@example.com -c user.name=Thread';
const finished = call('WrapUp', { recap: 'The theme is ready.' }, { text: 'Ready.' });

const idle = (engine: ProjectEngine) =>
  until('the chat is idle', async () => (await engine.loop(MAIN_AGENT_ID)).canDispatchImmediately());

async function openRepository(open: ProjectEngineFixtures['open'], model: FakeModel, options: ProjectEngineOptions = {}): Promise<ProjectEngine> {
  const engine = await open(options);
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

describe('work whose fate the user settled in advance', () => {
  interface Entry { readonly role: string; readonly source?: string; readonly content?: readonly { readonly text: string }[] }

  const isMerge = ({ rawBody }: ModelRequest) => rawBody.includes('## Adding work of sub-sessions');

  /** Stands for the reviewer: the newest human instruction about adding decides. It proves what the reviewer is given. */
  const verdictOf = (request: ModelRequest): string => {
    if (!isMerge(request)) return '{"risk":"low","decision":"allow","reason":null}';
    const { messages } = JSON.parse(request.rawBody) as { messages: { content: string | { text: string }[] }[] };
    const { content } = messages.at(-1)!;
    const text = typeof content === 'string' ? content : content.map((part) => part.text).join('');
    const history = JSON.parse(text.split('<history>\n')[1]!.split('\n</history>')[0]!) as Entry[];
    const said = history.filter(({ role }) => role === 'human-instruction').map((entry) => entry.content?.map((part) => part.text).join(' ') ?? '');
    const word = said.findLast((entry) => /to main|merge/.test(entry)) ?? '';
    const allowed = /add .*to main/i.test(word) && !/don't/.test(word);
    return JSON.stringify(allowed ? { risk: 'medium', decision: 'allow', reason: null } : { risk: 'medium', decision: 'deny', reason: 'Nobody asked for it.' });
  };

  interface Case {
    readonly name: string;
    readonly asks: string;
    readonly later?: string;
    readonly inThread?: string;
    readonly instructions?: string;
    readonly unverified?: true;
    readonly review?: 'off' | 'unsure';
    readonly unfinished?: true;
    readonly merged: boolean;
    readonly refusal?: string;
  }

  const cases: readonly Case[] = [
    { name: 'said with the request', asks: 'Make it dark and add it to main.', merged: true },
    { name: 'only claimed by the coordinator', asks: 'Make it dark.', merged: false, refusal: 'Nobody asked for it.' },
    { name: 'taken back later', asks: 'Make it dark and add it to main.', later: "But don't merge yet.", merged: false, refusal: 'Nobody asked for it.' },
    { name: 'taken back in the sub-session', asks: 'Make it dark and add it to main.', inThread: "But don't merge yet.", merged: false, refusal: 'Nobody asked for it.' },
    { name: 'said in the Instructions', asks: 'Make it dark.', instructions: 'Add finished work to main yourself.', merged: true },
    { name: 'in Instructions the user did not save', asks: 'Make it dark.', instructions: 'Add finished work to main yourself.', unverified: true, merged: false, refusal: 'Nobody asked for it.' },
    { name: 'said, but without auto-review', asks: 'Make it dark and add it to main.', review: 'off', merged: false, refusal: 'no auto-review could confirm' },
    { name: 'said, but the reviewer is unsure', asks: 'Make it dark and add it to main.', review: 'unsure', merged: false, refusal: 'Auto Review did not allow it' },
    { name: 'said, but the sub-session has a question', asks: 'Make it dark and add it to main.', unfinished: true, merged: false, refusal: 'is not finished' },
  ];

  test.for(cases)('$name', async (item, { open, model }) => {
    const engine = await openRepository(open, model, item.review === 'off' ? {} : { env: { KIMI_CODE_EXPERIMENTAL_AUTO_REVIEW: '1' } });
    if (item.review !== 'off') {
      const unsure = '{"risk":"medium","decision":"escalate","reason":"It is not clear."}';
      model.route('review', ({ rawBody }) => rawBody.includes('You are a security reviewer'))
        .unscripted({ reply: (request) => say(item.review === 'unsure' && isMerge(request) ? unsure : verdictOf(request)) });
    }
    const store = engine.get(IProjectStoreService);
    if (item.instructions !== undefined) {
      if (item.unverified) await writeFile(store.pathsOf(engine.projectId).instructionsFile, item.instructions);
      else await store.writeInstructions(engine.projectId, item.instructions);
    }
    const lane = engine.lane('Theme');
    const wrapUp = item.unfinished ? call('WrapUp', { recap: 'Nearly.', ask: 'Which dark?' }) : finished;
    lane.script(held('working', bash(`echo dark > app.txt && ${as} commit -qam theme`)), wrapUp, say('Done.'));

    const chat = async (text: string) => {
      const before = model.requests('main').length;
      await engine.prompt(MAIN_AGENT_ID, text);
      await model.lane('main').waitForRequest(before);
      await idle(engine);
    };
    await chat(item.asks);
    const { id } = await engine.create('Theme', { worktree: true });
    await model.hold('working').reached();
    if (item.later !== undefined) await chat(item.later);
    if (item.inThread !== undefined) {
      lane.script(finished, say('All right.'));
      await engine.prompt(id, item.inThread);
    }
    const before = model.requests('main').length;
    const question = batch(say('The theme is dark now.'), call('WrapUp', { recap: 'Ready.', ask: 'What should happen with it?', options: ['Add to main on this computer', 'Wait'] }));
    const attempt = call('MergeThreads', { thread_ids: [id] }, { text: 'The user approved it.' });
    // With a message in the sub-session, two reports come in; the second one is after the user's words.
    model.script(...(item.inThread === undefined ? [] : [say('Noted.')]), attempt, item.merged ? say('Added to main on this computer. Not pushed.') : question);
    model.hold('working').release();
    const last = await model.lane('main').waitForRequest(before + (item.inThread === undefined ? 1 : 2));
    await idle(engine);
    const result = last.texts('tool').at(-1)!;
    expect(await app(engine)).toBe(item.merged ? 'dark\n' : 'one\n');
    if (item.refusal === undefined) expect(JSON.parse(result)).toMatchObject({ results: [{ result: 'merged' }] });
    else expect(result).toContain(item.refusal);
  });
});

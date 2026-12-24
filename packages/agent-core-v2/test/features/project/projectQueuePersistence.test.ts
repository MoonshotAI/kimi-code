import { setTimeout } from 'node:timers/promises';

import { until } from '@moonshot-ai/testkit/fixtures';
import { held, say } from '@moonshot-ai/testkit/model';
import { expect, test as base } from 'vitest';

import { MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import { ISessionManager } from '#/app/sessionManager/sessionManager';
import type { StoredThreadsFile } from '#/features/project/threadsFile';

import { projectEngineFixtures, type ProjectEngine, type ProjectEngineFixtures } from './projectEngine';

const test = base.extend<ProjectEngineFixtures>(projectEngineFixtures());

const send = (engine: ProjectEngine, to: string, content: string, delivery?: 'turn' | 'steer') =>
  engine.messaging.sendMessage({ fromAgentId: MAIN_AGENT_ID, to, summary: content, content, delivery });

const idle = (engine: ProjectEngine) =>
  until('the coordinator is idle', async () => (await engine.loop(MAIN_AGENT_ID)).canDispatchImmediately());

/** What the thread was told after its last reply, one entry per request. */
const told = (engine: ProjectEngine, title: string, words: readonly string[]) =>
  engine
    .lane(title)
    .requests()
    .map((request) => words.filter((word) => request.userTextsSinceReply.join('\n').includes(word)));

test('prompts and a message waiting for a thread survive restarts and are delivered once, in the order the user gave them', async ({ open, model }) => {
  const engine = await open();
  model.lane('main').unscripted({ reply: say('Noted.') });
  engine.lane('Alpha').script(held('alpha', say('Lost.')), say('One.'), say('Two.'), say('Three.'));
  const { id } = await engine.create('Alpha');
  await model.hold('alpha').reached();
  await engine.prompt(id, 'first-prompt');
  await send(engine, id, 'then-message');
  await engine.prompt(id, 'last-prompt');

  await engine.restart();
  expect(await engine.threads.list()).toMatchObject([{ id, status: 'interrupted' }]);
  expect(engine.messaging.listPendingMessages(id)).toMatchObject([{ content: 'then-message' }]);
  expect((await engine.loop(id)).snapshot().queue).toHaveLength(3);
  await setTimeout(200);
  expect(engine.thread(id).status).toBe('interrupted');
  expect(engine.lane('Alpha').requests()).toHaveLength(1);

  const [, middle, last] = (await engine.loop(id)).snapshot().queue.map((entry) => entry.attributes!.promptId!);
  (await engine.loop(id)).moveQueued(last!, middle);
  await engine.restart();
  await engine.threads.continueInterrupted();
  await until('everything is answered', () => engine.lane('Alpha').requests().length === 4);
  await engine.untilStatus(id, 'idle');
  const words = ['first-prompt', 'then-message', 'last-prompt'];
  expect(told(engine, 'Alpha', words).slice(1)).toEqual([['first-prompt'], ['last-prompt'], ['then-message']]);
  await idle(engine);
  await until('nothing waits in the file', async () => {
    const { queuedPrompts, pendingMessages } = await engine.stored();
    return queuedPrompts?.length === 0 && pendingMessages?.length === 0;
  });
});

test('a prompt whose turn had started is not run again, even if the file still lists it', async ({ open, model }) => {
  const engine = await open();
  model.lane('main').unscripted({ reply: say('Noted.') });
  engine.lane('Alpha').script(say('Built.'), say('Answered.'));
  const { id } = await engine.create('Alpha');
  await engine.untilStatus(id, 'idle');
  await engine.prompt(id, 'only-once');
  await until('it is answered', () => engine.lane('Alpha').requests().length === 2 && engine.thread(id).status === 'idle');
  await idle(engine);
  await engine.restart((file) => {
    file.queuedPrompts = [
      {
        agentId: id,
        promptId: 'only-once',
        createdAt: 1,
        prompt: { role: 'user', content: [{ type: 'text', text: 'only-once' }], attributes: { promptId: 'only-once', origin: { kind: 'user' } } },
      },
    ];
  });
  await engine.loop(id);
  await until('the file is clean', async () => (await engine.stored()).queuedPrompts?.length === 0);
  expect(engine.lane('Alpha').requests()).toHaveLength(2);
});

test('prompts for the coordinator go before waiting reports, and both survive a restart', async ({ open, model }) => {
  const engine = await open();
  engine.lane('Alpha').script(say('Parser fixed.'));
  model.script(held('main', say('Lost.')));
  await engine.prompt(MAIN_AGENT_ID, 'busy');
  await model.hold('main').reached();
  const { id } = await engine.create('Alpha');
  await until('the report waits', () => engine.messaging.listPendingMessages(MAIN_AGENT_ID).length === 1);
  await engine.prompt(MAIN_AGENT_ID, 'user-prompt');
  const waiting = async () => (await engine.loop(MAIN_AGENT_ID)).snapshot().queue.map((entry) => entry.attributes?.promptId);
  await until('the prompt is first', async () => (await waiting())[0] === 'user-prompt');

  model.script(held('second', say('Hello.')), say('Good.'));
  await engine.restart();
  const answered = await model.hold('second').reached();
  expect(answered.userTextsSinceReply.join('\n')).toContain('user-prompt');
  expect(answered.userTextsSinceReply.join('\n')).not.toContain('Parser fixed.');
  model.hold('second').release();
  const last = await model.lane('main').waitForRequest(2);
  expect(last.userTextsSinceReply.join('\n')).toContain('Parser fixed.');
  expect((await engine.threads.get(id))?.status).toBe('idle');
  await idle(engine);
});

test('send now puts a waiting message or prompt into the running turn; without one it stays where it is', async ({ open, model }) => {
  const engine = await open();
  model.lane('main').unscripted({ reply: say('Noted.') });
  engine.lane('Alpha').script(
    held('alpha', say('Interrupted.')),
    held('beta', say('Interrupted too.')),
    say('Both taken.'),
    say('Last.'),
  );
  const { id } = await engine.create('Alpha');
  await model.hold('alpha').reached();
  const { message } = await send(engine, id, 'urgent-message');
  await engine.prompt(id, 'urgent-prompt');
  await engine.prompt(id, 'patient-prompt');

  await engine.messaging.sendNow(message.id);
  expect(engine.messaging.listPendingMessages()).toEqual([]);
  await model.hold('beta').reached();
  expect(engine.thread(id).status).toBe('working');
  await (await engine.loop(id)).sendNow(['urgent-prompt']);
  await until('all is answered', () => engine.lane('Alpha').requests().length === 4);
  await engine.untilStatus(id, 'idle');
  expect(told(engine, 'Alpha', ['urgent-message', 'urgent-prompt', 'patient-prompt']).map((words) => words.at(-1))).toEqual([
    undefined,
    'urgent-message',
    'urgent-prompt',
    'patient-prompt',
  ]);
  await until('the two turns that ended are reported', async () => {
    const all = await engine.messaging.listMessages();
    return all.filter((item) => item.report !== undefined).length === 2;
  });
  await expect(engine.messaging.sendNow(message.id)).rejects.toMatchObject({ code: 'prompt.not_found' });
  await idle(engine);
});

test('send now fails without a running turn and leaves the message waiting', async ({ open, model }) => {
  const engine = await open({ project: { maxConcurrentThreads: 1 } });
  model.lane('main').unscripted({ reply: say('Noted.') });
  engine.lane('Alpha').script(held('alpha', say('Done.')));
  engine.lane('Beta').script(say('Started.'), say('Read it.'));
  await engine.create('Alpha');
  const { id } = await engine.create('Beta');
  const { message } = await send(engine, id, 'waiting');
  await expect(engine.messaging.sendNow(message.id)).rejects.toMatchObject({ code: 'turn.not_found' });
  expect(engine.messaging.listPendingMessages(id).map((item) => item.content)).toContain('waiting');
  model.hold('alpha').release();
  await until('both are read', () => engine.lane('Beta').requests().length === 2 && engine.thread(id).status === 'idle');
  await idle(engine);
});

test('closing the session while a thread works keeps its queue and starts nothing else', async ({ open, model }) => {
  const engine = await open({ project: { maxConcurrentThreads: 1 } });
  engine.lane('Alpha').script(held('alpha', say('Lost.')));
  const { id } = await engine.create('Alpha');
  const next = await engine.create('Beta');
  await model.hold('alpha').reached();
  await engine.prompt(id, 'kept');
  const file = engine.threadsFile;
  await engine.get(ISessionManager).close(engine.sessionId);
  let stored!: StoredThreadsFile;
  await engine.restart((content) => {
    stored = structuredClone(content);
    content.threads = content.threads.filter((thread) => thread.id === id);
    content.pendingMessages = [];
  }, file);
  expect(stored.queuedPrompts?.map((prompt) => prompt.promptId)).toEqual(['kept']);
  expect(stored.threads.map((thread) => [thread.id, thread.status])).toEqual([
    [id, 'working'],
    [next.id, 'queued'],
  ]);
  expect(await engine.threads.list()).toMatchObject([{ status: 'interrupted' }]);
  expect(engine.lane('Beta').requests()).toEqual([]);
});

test('a file from the first version is read, a file from a later version is refused and left alone', async ({ open }) => {
  const engine = await open();
  const { id } = await engine.create('Alpha', { autoStart: false });
  await engine.restart((file) => {
    Object.assign(file, { version: 1, threads: [{ ...file.threads[0], role: 'Security Auditor', status: 'working' }] });
    delete file.sessionId;
  });
  expect(await engine.threads.get(id)).toMatchObject({
    role: 'security-auditor',
    roleName: 'Security Auditor',
    status: 'interrupted',
  });
  await until('it is written in the new version', async () => (await engine.stored()).version === 2);
  await engine.restart((file) => void Object.assign(file, { version: 3 }));
  await expect(engine.threads.list()).rejects.toMatchObject({ code: 'project.state_invalid' });
  expect((await engine.stored()).version).toBe(3);
});

test('a forked session does not run what waited in the session it was copied from', async ({ open }) => {
  const engine = await open();
  const { id } = await engine.create('Alpha', { autoStart: false });
  await engine.restart((file) => {
    file.sessionId = 'session_source';
    Object.assign(file.threads[0]!, { status: 'queued', waitReason: { kind: 'slot' } });
    file.queuedPrompts = [{ agentId: id, promptId: 'p1', createdAt: 1, prompt: { role: 'user', content: [] } }];
  });
  expect(await engine.threads.list()).toMatchObject([{ id, status: 'interrupted' }]);
  expect((await engine.loop(id)).snapshot().queue).toEqual([]);
});

import { until } from '@moonshot-ai/testkit/fixtures';
import { bash, call, held, httpError, say, type FakeModel, type ReplyStep } from '@moonshot-ai/testkit/model';
import { expect, test as base } from 'vitest';

import { ISessionManager } from '#/app/sessionManager/sessionManager';
import { MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import { INTERACTION_TAG_SESSION_ID, interactions } from '#/index';
import { IProjectStoreService } from '#/features/project/projectStore';
import { IAgentSkillService } from '#/features/skill/skillService';
import { getOrRestoreAgent } from '#/session/agentLifecycle/getOrRestoreAgent';

import { projectEngineFixtures, type ProjectEngine, type ProjectEngineFixtures } from './projectEngine';

const test = base.extend<ProjectEngineFixtures>(projectEngineFixtures());

const question = call('AskUserQuestion', {
  questions: [{ question: 'Which port?', header: 'Port', options: [{ label: '1', description: 'One' }, { label: '2', description: 'Two' }] }],
});

async function idleThread(engine: ProjectEngine, model: FakeModel, title: string, ...replies: ReplyStep[]) {
  model.lane('main').unscripted({ reply: say('Noted.') });
  const lane = engine.lane(title);
  lane.script(say(`${title} is ready.`), ...replies);
  const { id } = await engine.create(title);
  await engine.untilStatus(id, 'idle');
  return { id, lane };
}

/** Threads start oldest first: once a new one has run, an older one that wanted to start has started too. */
async function runAnother(engine: ProjectEngine): Promise<void> {
  engine.lane('Probe').script(say('Probe is ready.'));
  const { id } = await engine.create('Probe');
  await engine.untilStatus(id, 'idle');
}

test('the sidebar counts a thread that asked when the app quit the way the opened project does', async ({ open, model }) => {
  const engine = await open();
  model.lane('main').unscripted({ reply: say('Noted.') });
  engine.lane('Alpha').script(question);
  const { id } = await engine.create('Alpha');
  await engine.untilStatus(id, 'waiting_on_you');
  await until('it is stored', async () => (await engine.stored()).threads[0]!.status === 'waiting_on_you');
  await engine.shutDown();
  (engine as unknown as { boot(): void }).boot();
  const cold = await engine.get(IProjectStoreService).threadCounts(engine.projectId);
  engine.session = (await engine.get(ISessionManager).resume(engine.sessionId))!;
  await engine.threads.list();
  expect(engine.thread(id).status).toBe('interrupted');
  expect(cold).toMatchObject({ waitingOnYou: 0, interrupted: 1 });
});

test('a skill that waits when the user stops the thread still shows in its queue', async ({ open, model }) => {
  const engine = await open();
  model.lane('main').unscripted({ reply: say('Noted.') });
  const lane = engine.lane('Alpha');
  lane.script(held('work', say('Lost.')), say('One.'), say('Two.'), say('Three.'));
  const { id } = await engine.create('Alpha');
  await model.hold('work').reached();
  const agent = (await getOrRestoreAgent(engine.session, id))!;
  await agent.accessor.get(IAgentSkillService).activate({ name: 'update-config', args: 'theme', promptId: 'skill-1', delivery: 'queue' });
  await engine.prompt(id, 'plain');
  const shown = async () => (await engine.loop(id)).loop.state.inbox.normal.map((entry) => entry.attributes?.promptId);
  expect(await shown()).toEqual(['skill-1', 'plain']);
  await engine.threads.stop(id, { by: 'user' });
  const { loop } = await engine.loop(id);
  await until('its turn is over', () => loop.state.turn === undefined);
  expect(engine.thread(id).status).toBe('stopped');
  const waiting = await shown();
  await engine.prompt(id, 'go on');
  await engine.untilStatus(id, 'idle');
  const ran = lane.requests().some((request) => request.rawBody.includes('User activated the skill'));
  expect({ waiting, ran }).toEqual({ waiting: ['skill-1', 'plain'], ran: true });
});

test('a message withdrawn during a compaction starts nothing after a restart', async ({ open, model }) => {
  const engine = await open();
  const { id, lane } = await idleThread(engine, model, 'Alpha', held('summary', say('Lost.')));
  await engine.threads.compact(id, { by: 'user' });
  await model.hold('summary').reached();
  await engine.prompt(id, 'never mind');
  (await engine.loop(id)).loop.cancel('never mind');
  await until('it is withdrawn', async () => (await engine.stored()).queuedPrompts?.length === 0);
  await engine.restart();
  await getOrRestoreAgent(engine.session, MAIN_AGENT_ID);
  await runAnother(engine);
  expect(lane.requests()).toHaveLength(2);
  expect(engine.thread(id).status).toBe('idle');
});

const oneAttempt = { extra: { loop_control: { max_attempts_per_step: 1 } } };
const quota = { type: 'exceeded_current_quota_error', message: 'You reached your usage limit' };

const helper = (prompt: string) =>
  call('Agent', { description: 'Clean', prompt, subagent_type: 'coder', run_in_background: true });

const asked = async (engine: ProjectEngine) => {
  const find = () => interactions.findAll({ resolved: false, tags: { [INTERACTION_TAG_SESSION_ID]: engine.sessionId } });
  await until('the helper asks', () => find().length === 1);
  return find()[0]!;
};

test('a helper in the background that asks does not make a thread forget that it waits for a usage limit', async ({ open, model }) => {
  const engine = await open({ config: { ...oneAttempt, defaultPermissionMode: 'manual' } });
  model.lane('main').unscripted({ reply: say('Noted.') });
  const lane = engine.lane('Alpha');
  lane.script(helper('Clean the cache.'), httpError(429, quota), say('Nobody asked me to go on.'), say('Again.'));
  model.scriptFor('Clean the cache.', held('helper', bash('rm -rf /nonexistent-review-3')), held('end', say('Not allowed.')));
  const { id } = await engine.create('Alpha');
  await until('the limit is hit', () => engine.thread(id).waitReason?.kind === 'usage_limit');
  model.hold('helper').release();
  const request = await asked(engine);
  await engine.untilStatus(id, 'waiting_on_you');
  interactions.respond(request.id, { decision: 'rejected' });
  await model.hold('end').reached();
  await until('the answer is noted', () => engine.thread(id).status !== 'waiting_on_you');
  const status = engine.thread(id).status;
  const retried = (await engine.threads.retry(id)).status;
  model.hold('end').release();
  await until('it heard of the end of its helper', () => lane.requests().length === 4);
  await engine.untilStatus(id, 'idle');
  expect({ status, retried }).toEqual({ status: 'queued', retried: 'working' });
});

test.for([
  { status: 'failed', end: httpError(400, { type: 'invalid_request_error', message: 'Broken.' }) },
  { status: 'stopped', end: held('work', say('Lost.')) },
] as const)('a helper in the background that asks does not make a $status thread forget that', async ({ status, end }, { open, model }) => {
  const engine = await open({ config: { ...oneAttempt, defaultPermissionMode: 'manual' } });
  model.lane('main').unscripted({ reply: say('Noted.') });
  engine.lane('Alpha').script(helper('Clean the cache.'), end, say('Went on.'));
  model.scriptFor('Clean the cache.', held('helper', bash('rm -rf /nonexistent-review-3')), held('end', say('Not allowed.')));
  const { id } = await engine.create('Alpha');
  if (status === 'stopped') {
    await model.hold('work').reached();
    await engine.threads.stop(id, { by: 'user' });
  }
  await engine.untilStatus(id, status);
  model.hold('helper').release();
  const request = await asked(engine);
  await engine.untilStatus(id, 'waiting_on_you');
  interactions.respond(request.id, { decision: 'rejected' });
  await model.hold('end').reached();
  await engine.untilStatus(id, status);
  expect(engine.thread(id).lastTurn).toMatchObject({ outcome: status });
  expect((await engine.threads.retry(id)).status).toBe('working');
  await engine.untilStatus(id, 'idle');
});

test('after a restart no thread waits for an answer to a question that is gone', async ({ open, model }) => {
  const engine = await open({ config: { defaultPermissionMode: 'manual' } });
  model.lane('main').unscripted({ reply: say('Noted.') });
  const lane = engine.lane('Alpha');
  lane.script(helper('Clean the cache.'), say('A helper cleans.'));
  model.scriptFor('Clean the cache.', held('helper', bash('rm -rf /nonexistent-review-3')));
  const { id } = await engine.create('Alpha');
  await engine.untilStatus(id, 'idle');
  model.hold('helper').release();
  await asked(engine);
  await engine.untilStatus(id, 'waiting_on_you');
  await until('it is stored', async () => (await engine.stored()).threads[0]!.status === 'waiting_on_you');
  await engine.restart();
  await getOrRestoreAgent(engine.session, MAIN_AGENT_ID);
  await engine.threads.list();
  await runAnother(engine);
  const pending = interactions.findAll({ resolved: false, tags: { [INTERACTION_TAG_SESSION_ID]: engine.sessionId } });
  expect(pending).toHaveLength(0);
  expect(engine.thread(id).status).not.toBe('waiting_on_you');
});

test('the brief that waits for a usage limit is not lost in a compaction the user asks for', async ({ open, model }) => {
  const engine = await open({ config: oneAttempt });
  model.lane('main').unscripted({ reply: say('Noted.') });
  const lane = engine.lane('Alpha');
  lane.script(httpError(429, quota), say('A summary.'), say('Finished.'));
  const { id } = await engine.create('Alpha');
  await until('the limit is hit', () => engine.thread(id).waitReason?.kind === 'usage_limit');
  await engine.threads.compact(id, { by: 'user' });
  await until('it is compacted', () => !engine.threads.isCompacting(id));
  expect(engine.thread(id)).toMatchObject({ status: 'queued', waitReason: { kind: 'usage_limit' } });
  await engine.threads.retry(id);
  await engine.untilStatus(id, 'idle');
  expect(lane.requests()).toHaveLength(3);
});

test('retry during a compaction starts the thread once it is over', async ({ open, model }) => {
  const engine = await open({ config: oneAttempt });
  model.lane('main').unscripted({ reply: say('Noted.') });
  const lane = engine.lane('Alpha');
  lane.script(httpError(429, quota), held('summary', say('A summary.')), say('Finished.'));
  const { id } = await engine.create('Alpha');
  await until('the limit is hit', () => engine.thread(id).waitReason?.kind === 'usage_limit');
  await engine.threads.compact(id, { by: 'user' });
  await model.hold('summary').reached();
  await engine.threads.retry(id);
  await engine.prompt(id, 'also this');
  expect(lane.requests()).toHaveLength(2);
  model.hold('summary').release();
  await engine.untilStatus(id, 'idle');
  expect(lane.requests()[2]!.rawBody).toContain('also this');
});

test('a message withdrawn during a compaction leaves a done thread done', async ({ open, model }) => {
  const engine = await open();
  const { id } = await idleThread(engine, model, 'Alpha', held('summary', say('Short.')));
  await engine.threads.configure(id, { status: 'done' });
  await engine.threads.compact(id, { by: 'user' });
  await model.hold('summary').reached();
  await engine.prompt(id, 'never mind');
  (await engine.loop(id)).loop.cancel('never mind');
  model.hold('summary').release();
  await until('it is compacted', () => !engine.threads.isCompacting(id));
  await runAnother(engine);
  expect(engine.thread(id).status).toBe('done');
});

test('a done thread whose worktree is gone can be compacted', async ({ open, model }) => {
  const engine = await open();
  const { id, lane } = await idleThread(engine, model, 'Alpha', say('Short.'));
  await engine.threads.configure(id, { status: 'done' });
  await engine.restart((file) => {
    Object.assign(file.threads[0]!, {
      workspace: { kind: 'worktree', worktreeId: 'wt-1', path: '/nonexistent/wt-1', branch: 'kimi/one', baseRef: 'main', baseCommit: 'abcdef0123', link: 'released' },
    });
  });
  await engine.threads.list();
  await engine.threads.compact(id, { by: 'user' });
  await until('it is compacted', () => lane.requests().length === 2 && !engine.threads.isCompacting(id));
  expect(engine.thread(id).status).toBe('done');
});

test('a failed turn is reported although a helper of the thread waits for an answer', async ({ open, model }) => {
  const engine = await open({ config: { ...oneAttempt, defaultPermissionMode: 'manual' } });
  model.lane('main').unscripted({ reply: say('Noted.') });
  engine.lane('Alpha').script(helper('Clean the cache.'), held('work', httpError(400, { type: 'invalid_request_error', message: 'Broken.' })));
  model.scriptFor('Clean the cache.', bash('rm -rf /nonexistent-review-3'), held('end', say('Not allowed.')));
  const { id } = await engine.create('Alpha');
  await model.hold('work').reached();
  const request = await asked(engine);
  await engine.untilStatus(id, 'waiting_on_you');
  model.hold('work').release();
  await engine.untilStatus(id, 'failed');
  interactions.respond(request.id, { decision: 'rejected' });
  await model.hold('end').reached();
  const reported = async () => (await engine.messaging.listMessages()).filter((message) => message.report !== undefined);
  await until('it is reported', async () => (await reported()).length > 0);
  await runAnother(engine);
  const reports = (await reported()).filter((message) => message.from === id);
  expect({ status: engine.thread(id).status, reports: reports.length }).toEqual({ status: 'failed', reports: 1 });
});

test('a thread does not wait for a place after its only message was withdrawn', async ({ open, model }) => {
  const engine = await open({ project: { maxConcurrentThreads: 1 } });
  const { id, lane } = await idleThread(engine, model, 'Alpha');
  engine.lane('Beta').script(held('beta', say('Beta is ready.')));
  const beta = await engine.create('Beta');
  await model.hold('beta').reached();
  await engine.prompt(id, 'never mind');
  await engine.untilStatus(id, 'queued');
  (await engine.loop(id)).loop.cancel('never mind');
  model.hold('beta').release();
  await engine.untilStatus(beta.id, 'idle');
  await runAnother(engine);
  expect(engine.thread(id).status).toBe('idle');
  expect(lane.requests()).toHaveLength(1);
});

test('a thread out of quota can be retried after a message to it was withdrawn', async ({ open, model }) => {
  const engine = await open({ project: { maxConcurrentThreads: 1 }, config: oneAttempt });
  model.lane('main').unscripted({ reply: say('Noted.') });
  const lane = engine.lane('Alpha');
  lane.script(httpError(429, quota), say('Finished.'));
  engine.lane('Beta').script(held('beta', say('Beta is ready.')));
  const { id } = await engine.create('Alpha');
  await until('the limit is hit', () => engine.thread(id).waitReason?.kind === 'usage_limit');
  const beta = await engine.create('Beta');
  await model.hold('beta').reached();
  await engine.prompt(id, 'never mind');
  await until('it waits for a place', () => engine.thread(id).waitReason?.kind === 'slot');
  (await engine.loop(id)).loop.cancel('never mind');
  model.hold('beta').release();
  await engine.untilStatus(beta.id, 'idle');
  await engine.threads.retry(id);
  await engine.untilStatus(id, 'idle');
  expect({ status: engine.thread(id).status, requests: lane.requests().length }).toEqual({ status: 'idle', requests: 2 });
});

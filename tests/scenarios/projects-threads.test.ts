import { basename } from 'node:path';

import { until } from '@moonshot-ai/testkit/fixtures';
import { batch, call, held, httpError, say, withUsage, type UsageSpec } from '@moonshot-ai/testkit/model';
import { describe, expect, test as base } from 'vitest';

import { ProjectScenario, startProject, type ProjectDto, type UsageDto } from './support/projects';
import { scenarioFixtures, type ScenarioFixtures } from './support/scenario';

const test = base.extend<ScenarioFixtures>(scenarioFixtures());

const QUOTA_ERROR = {
  message: 'You exceeded your current quota.',
  type: 'exceeded_current_quota_error',
  code: 'exceeded_current_quota_error',
};

describe('Project threads', () => {
  test('S-01 a project made from a name and a folder has four roles, one short welcome and no threads', async ({ kap }) => {
    const scenario = await startProject(kap);
    expect(scenario.project.roles.map((role) => role.id).toSorted()).toEqual(['implementer', 'researcher', 'reviewer', 'writer']);
    for (const role of scenario.project.roles) {
      expect(role.icon, role.id).toBeTruthy();
      expect(role.color, role.id).toBeTruthy();
      expect(role.when_to_use, role.id).toBeTruthy();
      expect(role.prompt, role.id).toBeTruthy();
    }
    expect(new Set(scenario.project.roles.map((role) => `${role.icon} ${role.color}`)).size).toBe(4);

    const welcomes = async () =>
      (await kap.turns(scenario.sessionId)).flatMap((turn) => turn.items).filter((item) => item.type === 'assistant_message');
    const [welcome, ...others] = await welcomes();
    expect(others).toEqual([]);
    expect(welcome?.['text']).toMatch(/^Welcome to \*\*Release train\*\*\. I'm the coordinator of this Tower Project/);
    expect(welcome?.['text']).toContain(`I work in \`${basename(kap.home.workspace)}\``);
    expect(welcome?.['text']).toMatch(/What should we work on first\?$/);

    const { projects } = await kap.rest.get<{ readonly projects: readonly ProjectDto[] }>('/api/v1/projects');
    expect(projects.find((project) => project.id === scenario.project.id)?.thread_counts).toEqual({
      waiting_on_you: 0, working: 0, queued: 0, idle: 0, done: 0, failed: 0, stopped: 0, interrupted: 0,
    });

    await kap.restart();
    expect(await welcomes()).toHaveLength(1);

    const chinese = await kap.rest.post<ProjectDto>('/api/v1/projects', {
      name: '发布', workspace_path: kap.home.workspace, locale: 'zh-CN',
    });
    expect(chinese.roles).toHaveLength(4);
    for (const role of chinese.roles) expect(role.prompt, role.id).toMatch(/[\u4e00-\u9fff]/);
  });

  test('S-02 the coordinator learns how each of three threads ended', async ({ kap, model }) => {
    const scenario = await startProject(kap);
    const create = (title: string) => call('ThreadCreate', { title, brief: `${title}: do your part.` });
    model.script(batch(create('Finisher'), create('Asker'), create('Failer')), say('Three threads are working.'));
    model.lane('main').unscripted({ reply: say('Noted.') });
    model.scriptFor('Finisher: do your part.', say('Found three gaps.'));
    model.scriptFor(
      'Asker: do your part.',
      call('AskUserQuestion', {
        questions: [{ question: 'Which branch?', header: 'Branch', options: [{ label: 'main', description: 'The default' }, { label: 'next', description: 'The next one' }] }],
      }),
      say('Used the main branch.'),
    );
    model.scriptFor('Failer: do your part.', httpError(400, { message: 'the audit model is gone' }));

    await kap.prompt(scenario.sessionId, 'Split this up.');
    const question = await kap.waitForInteraction(scenario.sessionId);
    await scenario.waitForThreads({ Finisher: 'idle', Asker: 'waiting_on_you', Failer: 'failed' });
    expect((await scenario.thread('Finisher')).last_turn).toMatchObject({ outcome: 'completed' });
    expect((await scenario.thread('Asker')).last_turn).toBeUndefined();
    const failed = await scenario.thread('Failer');
    expect(failed.last_turn).toMatchObject({ outcome: 'failed', reason: expect.stringContaining('the audit model is gone') });
    const counts = (await scenario.detail()).thread_counts;
    expect(counts).toMatchObject({ idle: 1, waiting_on_you: 1, failed: 1, working: 0 });

    await kap.answer(scenario.sessionId, question.interaction_id, {
      kind: 'question', answers: { q_0: { kind: 'single', option_id: 'opt_0_0' } },
    });
    await scenario.waitForThreads({ Asker: 'idle' });
    const reports = await until('three reports to reach the coordinator', async () => {
      const messages = (await scenario.projectMessages('main')).filter((message) => message.report !== undefined);
      return messages.length === 3 && messages;
    });
    await kap.waitIdle(scenario.sessionId);
    const outcomes = new Map(reports.map((message) => [message.from_agent_id, message.report]));
    expect(outcomes.get((await scenario.thread('Finisher')).id)).toMatchObject({ status: 'idle', outcome: 'completed' });
    expect(outcomes.get((await scenario.thread('Asker')).id)).toMatchObject({ status: 'idle', outcome: 'completed' });
    expect(outcomes.get(failed.id)).toMatchObject({ status: 'failed', outcome: 'failed', reason: expect.stringContaining('the audit model is gone') });

    const told = model.requests('main').at(-1)!.texts('user').join('\n');
    for (const text of ['Finisher', 'Found three gaps.', 'Asker', 'Used the main branch.', 'Failer', 'the audit model is gone']) {
      expect(told).toContain(text);
    }
  });

  test('S-02 a report names the turn of the thread it is about, also after a failed turn was retried', async ({ kap, model }) => {
    const scenario = await startProject(kap);
    model.lane('main').unscripted({ reply: say('Noted.') });
    model.scriptFor('Sort the notes.', httpError(400, { message: 'the model is gone' }), say('Sorted.'), say('Sorted again.'));
    const { id } = await scenario.createThread({ title: 'Sorter', brief: 'Sort the notes.' });
    await scenario.waitForThreads({ Sorter: 'failed' });
    await scenario.patchThread(id, { action: 'retry' });
    await scenario.waitForThreads({ Sorter: 'idle' });
    await scenario.promptThread(id, 'Once more.');
    const reports = await until('three reports to reach the coordinator', async () => {
      const found = (await scenario.projectMessages('main')).flatMap((message) => message.report ?? []);
      return found.length === 3 && found;
    });
    await kap.waitIdle(scenario.sessionId);
    const turns = (await kap.turns(scenario.sessionId, id)).filter((turn) => turn['kind'] === 'agent');
    expect(turns).toHaveLength(3);
    expect(reports.map((report) => report.turn_number)).toEqual(turns.map((turn) => turn['turn_number']));
    expect(reports.map((report) => report.outcome)).toEqual(['failed', 'completed', 'completed']);
  });

  test('S-03 a stopped thread says who stopped it, why and at which step', async ({ kap, model }) => {
    const scenario = await startProject(kap);
    model.lane('main').unscripted({ reply: say('Noted.') });
    const progress = call('TurnProgress', {
      intro: 'I am comparing them.',
      items: [{ content: 'Read', status: 'completed' }, { content: 'Compare', status: 'in_progress' }, { content: 'Write', status: 'pending' }],
    });
    model.scriptFor('Compare the drafts.', progress, held('drafts', say('Never said.')));
    model.scriptFor('Compare the logs.', progress, held('logs', say('Never said either.')));
    const drafts = await scenario.createThread({ title: 'Drafts', brief: 'Compare the drafts.' });
    const logs = await scenario.createThread({ title: 'Logs', brief: 'Compare the logs.' });
    await model.hold('drafts').reached();
    await model.hold('logs').reached();

    const stopped = await scenario.patchThread(drafts.id, { action: 'stop', reason: 'The plan changed.' });
    expect(stopped.status).toBe('stopped');
    await until('the stop to be recorded', async () => (await scenario.thread('Drafts')).last_turn !== undefined);
    expect(await scenario.thread('Drafts')).toMatchObject({
      status: 'stopped',
      last_turn: { outcome: 'stopped', by: 'user', reason: 'The plan changed.', step_index: 2, step_count: 3 },
    });
    await until('the coordinator to hear about the stop', async () =>
      (await scenario.projectMessages('main')).some((message) => message.from_agent_id === drafts.id && message.report?.outcome === 'stopped'));
    await scenario.waitForCoordinator();

    model.script(call('ThreadStop', { thread_id: logs.id, reason: 'Not needed.' }), say('Stopped it.'));
    await kap.prompt(scenario.sessionId, 'Stop the logs thread.');
    await scenario.waitForThreads({ Logs: 'stopped' });
    await kap.waitIdle(scenario.sessionId);
    expect((await scenario.thread('Logs')).last_turn).toMatchObject({
      outcome: 'stopped', by: 'coordinator', reason: 'Not needed.', step_index: 2, step_count: 3,
    });
    expect((await scenario.projectMessages('main')).filter((message) => message.from_agent_id === logs.id)).toEqual([]);
  });

  test('S-04 a thread that was working when the app closed is interrupted and can continue', async ({ kap, model }) => {
    const scenario = await startProject(kap);
    model.lane('main').unscripted({ reply: say('Noted.') });
    model.scriptFor('Index the archive.', held('index', say('Never said.')), say('The archive is indexed.'));
    const thread = await scenario.createThread({ title: 'Archive', brief: 'Index the archive.' });
    await model.hold('index').reached();

    await kap.restart();
    expect(await scenario.thread('Archive')).toMatchObject({ status: 'interrupted', last_turn: { outcome: 'interrupted', by: 'app' } });
    expect((await scenario.detail()).thread_counts).toMatchObject({ interrupted: 1, failed: 0, working: 0 });
    expect(await scenario.projectMessages('main')).toEqual([]);

    const { threads } = await kap.rest.post<{ readonly threads: readonly { readonly id: string }[] }>(`${scenario.sessionPath}/threads:continue`, {});
    expect(threads.map(({ id }) => id)).toEqual([thread.id]);
    await scenario.waitForThreads({ Archive: 'idle' });
    expect((await scenario.thread('Archive')).last_turn).toMatchObject({ outcome: 'completed' });
    expect(JSON.stringify(await kap.turns(scenario.sessionId, thread.id))).toContain('The archive is indexed.');
    expect(model.requests().at(-1)?.rawBody ?? '').not.toContain('Never said.');
    await kap.waitIdle(scenario.sessionId);
  });

  test('S-05 only as many threads work at once as the project allows, and the oldest goes next', async ({ kap, model }) => {
    const scenario = await startProject(kap, { max_concurrent_threads: 2 });
    const names = ['One', 'Two', 'Three', 'Four'];
    model.lane('main').unscripted({ reply: say('Noted.') });
    model.script(batch(...names.map((title) => call('ThreadCreate', { title, brief: `Part ${title}.` }))), say('Four parts.'));
    for (const title of names) model.scriptFor(`Part ${title}.`, held(title, say(`${title} is ready.`)));

    await kap.prompt(scenario.sessionId, 'Split this in four.');
    await scenario.waitForThreads({ One: 'working', Two: 'working', Three: 'queued', Four: 'queued' });
    expect((await scenario.thread('Three')).wait_reason).toEqual({ kind: 'slot' });
    expect((await scenario.thread('Four')).wait_reason).toEqual({ kind: 'slot' });
    expect((await scenario.detail()).thread_counts).toMatchObject({ working: 2, queued: 2 });
    await model.hold('One').reached();
    await model.hold('Two').reached();
    expect(model.hold('Three').isReached).toBe(false);

    model.hold('Two').release();
    await model.hold('Three').reached();
    await scenario.waitForThreads({ One: 'working', Two: 'idle', Three: 'working', Four: 'queued' });
    expect((await scenario.thread('Three')).wait_reason).toBeUndefined();
    expect(model.hold('Four').isReached).toBe(false);

    model.hold('One').release();
    await model.hold('Four').reached();
    model.hold('Three').release();
    model.hold('Four').release();
    await scenario.waitForThreads({ One: 'idle', Two: 'idle', Three: 'idle', Four: 'idle' });
    await kap.waitIdle(scenario.sessionId);
  });

  test('S-06 a thread out of quota goes on by itself after the reset when the project allows it', async ({ kap, model }) => {
    const scenario = await startProject(kap);
    await kap.rest.patch(scenario.projectPath, { continue_after_limit_reset: true });
    model.lane('main').unscripted({ reply: say('Noted.') });
    model.scriptFor('Translate the guide.', httpError(429, { ...QUOTA_ERROR, retryAfterSeconds: 2 }), say('The guide is translated.'));
    await scenario.createThread({ title: 'Guide', brief: 'Translate the guide.' });
    await scenario.waitForThreads({ Guide: 'queued' });
    const waiting = await scenario.thread('Guide');
    expect(waiting.wait_reason?.kind).toBe('usage_limit');
    expect(Date.parse(waiting.wait_reason?.resume_at ?? '')).toBeGreaterThan(Date.now() - 1000);
    await scenario.waitForThreads({ Guide: 'idle' });
    expect((await scenario.thread('Guide')).wait_reason).toBeUndefined();
    await kap.waitIdle(scenario.sessionId);
  });

  test('S-06 a thread out of quota otherwise waits for the user', async ({ kap, model }) => {
    const scenario = await startProject(kap);
    model.lane('main').unscripted({ reply: say('Noted.') });
    const lane = model.scriptFor('Translate the guide.', httpError(429, { ...QUOTA_ERROR, retryAfterSeconds: 1 }), say('The guide is translated.'));
    const thread = await scenario.createThread({ title: 'Guide', brief: 'Translate the guide.' });
    await scenario.waitForThreads({ Guide: 'queued' });
    const resumeAt = Date.parse((await scenario.thread('Guide')).wait_reason?.resume_at ?? '');
    await until('the reset time to pass', () => Date.now() > resumeAt + 500);
    expect(await scenario.thread('Guide')).toMatchObject({ status: 'queued', wait_reason: { kind: 'usage_limit' } });
    expect(lane.requests()).toHaveLength(1);

    await scenario.patchThread(thread.id, { action: 'retry' });
    await scenario.waitForThreads({ Guide: 'idle' });
    expect(lane.requests()).toHaveLength(2);
    await kap.waitIdle(scenario.sessionId);
  });

  test('S-07 a thread neither hears of other threads nor can write to them', async ({ kap, model }) => {
    const scenario = await startProject(kap);
    model.lane('main').unscripted({ reply: say('Noted.') });
    const quiet = await scenario.createThread({ title: 'Quiet neighbour', brief: 'Wait for work.', auto_start: false });
    const lane = model.scriptFor(
      'Talk to someone.',
      call('SendMessage', { to: quiet.id, summary: 'Hello neighbour', content: 'Are you there?' }),
      say('Nobody to talk to.'),
    );
    await scenario.createThread({ title: 'Talker', brief: 'Talk to someone.' });
    await scenario.waitForThreads({ Talker: 'idle' });
    await kap.waitIdle(scenario.sessionId);
    const [first, second] = lane.requests();
    expect(first?.rawBody).not.toContain('Quiet neighbour');
    expect(first?.rawBody).not.toContain(quiet.id);
    expect(second?.texts('tool').join('\n')).toMatch(/coordinator/i);
    expect(await kap.turns(scenario.sessionId, quiet.id)).toEqual([]);
    expect((await scenario.listThreads()).pending_messages).toEqual([]);
  });

  test('S-08 one message from the coordinator reaches three threads', async ({ kap, model }) => {
    const scenario = await startProject(kap);
    model.lane('main').unscripted({ reply: say('Noted.') });
    const ids: string[] = [];
    for (const title of ['North', 'South', 'West']) {
      ids.push((await scenario.createThread({ title, brief: `Watch the ${title} gate.`, auto_start: false })).id);
    }
    const lanes = model.route('any gate', (request) => request.rawBody.includes('Close at noon today.') && request.metadata?.agentRole !== 'main');
    lanes.script(say('Closing.'), say('Closing.'), say('Closing.'));
    model.script(call('SendMessage', { to: ids, summary: 'Close early', content: 'Close at noon today.' }), say('Told all three.'));
    await kap.prompt(scenario.sessionId, 'Tell the gates to close early.');
    await until('all three gates to answer', () => lanes.requests().length === 3);
    await scenario.waitForThreads({ North: 'idle', South: 'idle', West: 'idle' });
    await kap.waitIdle(scenario.sessionId);

    const received = await Promise.all(ids.map((id) => scenario.projectMessages(id)));
    expect(received.map((messages) => messages.length)).toEqual([1, 1, 1]);
    const messages = received.flat();
    expect(new Set(messages.map((message) => message.message_id)).size).toBe(1);
    for (const message of messages) {
      expect(message).toMatchObject({ from_agent_id: 'main', summary: 'Close early' });
      expect(message.recipients?.toSorted()).toEqual(ids.toSorted());
    }
  });

  test('S-09 usage adds up over turns and helpers, and survives a restart', async ({ kap, model }) => {
    const scenario = await startProject(kap);
    const spent: UsageSpec[] = [
      { input: 100, output: 10, cacheRead: 0, cacheWrite: 0 },
      { input: 50, output: 5, cacheRead: 7, cacheWrite: 0 },
      { input: 30, output: 3, cacheRead: 100, cacheWrite: 0 },
      { input: 20, output: 2, cacheRead: 130, cacheWrite: 0 },
    ];
    model.lane('main').unscripted({ reply: withUsage({ input: 1000, output: 1, cacheRead: 0, cacheWrite: 0 }, say('Noted.')) });
    model.scriptFor(
      'Count the parts.',
      withUsage(spent[0]!, call('Agent', { description: 'Count bolts', prompt: 'Count only the bolts.', subagent_type: 'explore' })),
      withUsage(spent[2]!, say('Forty-two parts.')),
      withUsage(spent[3]!, say('Still forty-two.')),
    );
    model.scriptFor('Count only the bolts.', withUsage(spent[1]!, say('Forty bolts.')));
    const thread = await scenario.createThread({ title: 'Counter', brief: 'Count the parts.', role: 'researcher' });
    await scenario.waitForThreads({ Counter: 'idle' });
    await scenario.promptThread(thread.id, 'Count again.');
    await until('the second count', async () => (await scenario.thread('Counter')).usage?.turns === 2);
    await scenario.waitForThreads({ Counter: 'idle' });
    await until('both reports to be answered', async () => (await scenario.projectMessages('main')).length === 2);
    await kap.waitIdle(scenario.sessionId);

    const expected = { input: 200, output: 20, cache_read: 237, cache_creation: 0, turns: 2 };
    expect((await scenario.thread('Counter')).usage).toMatchObject(expected);
    interface ProjectUsageDto {
      readonly total: UsageDto;
      readonly coordinator: UsageDto;
      readonly threads: readonly { readonly thread_id: string; readonly usage: UsageDto }[];
      readonly roles: readonly { readonly role: string | null; readonly threads: number; readonly usage: UsageDto }[];
    }
    const usage = () => kap.rest.get<ProjectUsageDto>(`${scenario.projectPath}/usage`);
    const before = await usage();
    expect(before.threads).toMatchObject([{ thread_id: thread.id, usage: expected }]);
    expect(before.roles.filter((row) => row.threads > 0)).toMatchObject([{ role: 'researcher', threads: 1, usage: expected }]);
    expect(before.coordinator.input).toBe(1000 * model.requests('main').length);
    for (const field of ['input', 'output', 'cache_read', 'cache_creation'] as const) {
      expect(before.total[field], field).toBe(before.coordinator[field] + expected[field]);
    }
    await kap.restart();
    expect(await usage()).toEqual(before);
    expect((await scenario.thread('Counter')).usage).toMatchObject(expected);
  });

  test('S-10 an unknown project and an unknown thread have their own error codes', async ({ kap }) => {
    const scenario = await startProject(kap);
    await expect(kap.rest.get('/api/v1/projects/nowhere-1')).rejects.toMatchObject({ code: 40424 });
    await expect(kap.rest.patch('/api/v1/projects/nowhere-1', { name: 'X' })).rejects.toMatchObject({ code: 40424 });
    await expect(kap.rest.get('/api/v1/projects/nowhere-1/usage')).rejects.toMatchObject({ code: 40424 });
    await expect(scenario.patchThread('nobody', { action: 'stop' })).rejects.toMatchObject({ code: 40425 });
    await expect(kap.rest.delete(`${scenario.sessionPath}/threads/nobody`)).rejects.toMatchObject({ code: 40425 });
    await expect(kap.rest.get('/api/v1/sessions/nowhere/threads')).rejects.toMatchObject({ code: 40401 });
  });

  test('S-19 a project whose models are gone still opens and works, keeps its settings and says so once', async ({ kap, model }) => {
    const { id } = await kap.rest.post<ProjectDto>('/api/v1/projects', { name: 'Old models', workspace_path: kap.home.workspace });
    const projectPath = `/api/v1/projects/${id}`;
    const stored = { coordinator_model: 'retired-planner', default_thread_model: 'retired-worker' };
    await kap.rest.patch(projectPath, stored);
    interface Fallback {
      readonly model_fallback?: { readonly setting: string; readonly requested: string; readonly used?: string };
    }
    const opened = await kap.rest.post<Fallback & { readonly session: { readonly id: string } }>(`${projectPath}/sessions`, { set_as_primary: true });
    expect(opened.model_fallback).toMatchObject({ setting: 'coordinator_model', requested: 'retired-planner' });
    const usable = opened.model_fallback!.used!;

    const scenario = new ProjectScenario(kap, await kap.rest.get<ProjectDto>(projectPath), opened.session.id);
    model.script(call('ThreadCreate', { title: 'Worker', brief: 'Sweep the floor.' }), say('The worker model is gone; I used the default.'));
    model.lane('main').unscripted({ reply: say('Noted.') });
    const lane = model.scriptFor('Sweep the floor.', say('Swept.'), say('Swept again.'));
    await kap.prompt(scenario.sessionId, 'Get the floor swept.');
    await scenario.waitForThreads({ Worker: 'idle' });
    await kap.waitIdle(scenario.sessionId);
    const told = JSON.parse(model.requests('main')[1]!.texts('tool').at(-1)!) as Fallback;
    expect(told.model_fallback).toMatchObject({ setting: 'default_thread_model', requested: 'retired-worker', used: usable });
    expect(await scenario.thread('Worker')).not.toHaveProperty('model_fallback');

    await kap.restart();
    const worker = await scenario.thread('Worker');
    await scenario.promptThread(worker.id, 'Once more.');
    await until('the second sweep', () => lane.requests().length === 2);
    await scenario.waitForThreads({ Worker: 'idle' });
    await kap.waitIdle(scenario.sessionId);
    expect(await scenario.detail()).toMatchObject(stored);
  });
});

import { until } from '@moonshot-ai/testkit/fixtures';
import { batch, call, held, httpError, say } from '@moonshot-ai/testkit/model';
import { describe, expect, test as base, vi } from 'vitest';

import { MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import { IAgentLoopService } from '#/agent/loop/loop';
import { ISessionManager } from '#/app/sessionManager/sessionManager';
import { IProjectStoreService } from '#/features/project/projectStore';
import type { ThreadWorkspace } from '#/features/project/projectTypes';
import type { IProjectWorktreeService } from '#/features/project/projectWorktrees';

import { projectEngineFixtures, type ProjectEngine, type ProjectEngineFixtures } from './projectEngine';

const test = base.extend<ProjectEngineFixtures>(projectEngineFixtures());

const oneAttempt = { config: { extra: { loop_control: { max_attempts_per_step: 1 } } } };

const progress = call('TurnProgress', {
  intro: 'I am fixing it.',
  items: [
    { content: 'Read', status: 'completed' },
    { content: 'Fix', status: 'in_progress' },
    { content: 'Test', status: 'pending' },
  ],
});

function reports(engine: ProjectEngine) {
  return engine.messaging.listMessages().then((all) => all.filter((message) => message.report !== undefined));
}

async function allSettled(engine: ProjectEngine): Promise<void> {
  const main = await engine.loop(MAIN_AGENT_ID);
  await until('the coordinator is idle', () => main.snapshot().state === 'idle' && main.canDispatchImmediately());
}

describe('what a thread is after its turn', () => {
  test('done: idle, with a report to the coordinator', async ({ open, model }) => {
    const engine = await open();
    engine.lane('Alpha').script(held('alpha', say('Parser fixed.')));
    model.script(say('Noted.'));
    const created = await engine.create('Alpha');
    expect(created).toMatchObject({ status: 'working', model: 'testkit' });
    expect(created.waitReason).toBeUndefined();
    await model.hold('alpha').reached();
    model.hold('alpha').release();
    const ended = await engine.untilStatus(created.id, 'idle');
    expect(ended.lastTurn).toMatchObject({ outcome: 'completed' });
    const report = await model.lane('main').waitForRequest(0);
    expect(report.rawBody).toContain('finished its turn (status: idle).');
    expect(report.rawBody).toContain('Parser fixed.');
    expect(await reports(engine)).toMatchObject([
      { from: created.id, to: 'main', report: { status: 'idle', outcome: 'completed' } },
    ]);
    await allSettled(engine);
  });

  test('WrapUp decides the status, and its recap is not repeated after a later turn', async ({ open, model }) => {
    const engine = await open();
    engine.lane('Alpha').script(
      call('WrapUp', { recap: 'First recap.', status: 'done' }),
      say('Closed.'),
      say('Second answer.'),
    );
    model.script(say('One.'), say('Two.'));
    const { id } = await engine.create('Alpha');
    await engine.untilStatus(id, 'done');
    expect((await model.lane('main').waitForRequest(0)).rawBody).toContain('First recap.');
    await engine.prompt(id, 'more');
    const second = await model.lane('main').waitForRequest(1);
    expect(engine.thread(id)).toMatchObject({ status: 'idle', lastTurn: { outcome: 'completed' } });
    expect(engine.thread(id).wrapUp).toBeUndefined();
    expect(second.userTextsSinceReply.join('\n')).toContain('Second answer.');
    expect(second.userTextsSinceReply.join('\n')).not.toContain('First recap.');
    await allSettled(engine);
  });

  test('failed: the reason is kept and told to the coordinator', async ({ open, model }) => {
    const engine = await open(oneAttempt);
    engine.lane('Alpha').script(progress, httpError(400, { message: 'The tool schema is broken' }));
    model.script(say('Noted.'));
    const { id } = await engine.create('Alpha');
    const failed = await engine.untilStatus(id, 'failed');
    expect(failed.lastTurn).toMatchObject({ outcome: 'failed', stepIndex: 2, stepCount: 3 });
    expect(failed.lastTurn?.reason).toContain('The tool schema is broken');
    const told = (await model.lane('main').waitForRequest(0)).userTextsSinceReply.join('\n');
    expect(told).toContain('It could not finish at step 2 of 3');
    expect(told).toContain('The tool schema is broken');
    await allSettled(engine);
  });

  test('blocked: waits for the user and sends no report', async ({ open }) => {
    const engine = await open();
    const { id } = await engine.create('Alpha', { autoStart: false });
    (await engine.loop(id)).addLoopHook({
      id: 'refuse',
      point: 'turn.starting',
      hook: () => ({ type: 'blocked', cause: { reason: 'blocked', message: 'Not on a Friday' } }),
    });
    await engine.prompt(id, 'go');
    const blocked = await engine.untilStatus(id, 'waiting_on_you');
    expect(blocked.lastTurn).toMatchObject({ outcome: 'blocked', reason: 'Not on a Friday' });
    expect(await reports(engine)).toEqual([]);
  });

  test('stopped by the user: who, why and the step are kept, the coordinator is told, and nothing goes on by itself', async ({ open, model }) => {
    const engine = await open();
    engine.lane('Alpha').script(progress, held('alpha', say('Never said.')), held('on', say('Went on.')));
    model.script(say('Noted.'), say('Noted again.'));
    const { id } = await engine.create('Alpha');
    await model.hold('alpha').reached();
    await engine.prompt(id, 'later');
    const stopped = await engine.threads.stop(id, { by: 'user', reason: 'Wrong branch' });
    expect(stopped).toMatchObject({
      status: 'stopped',
      lastTurn: { outcome: 'stopped', by: 'user', reason: 'Wrong branch', stepIndex: 2, stepCount: 3 },
    });
    const told = (await model.lane('main').waitForRequest(0)).userTextsSinceReply.join('\n');
    expect(told).toContain('It was stopped by the user at step 2 of 3: Wrong branch');
    await allSettled(engine);
    expect(engine.thread(id).status).toBe('stopped');
    expect(engine.lane('Alpha').requests()).toHaveLength(2);

    expect((await engine.threads.retry(id)).status).toBe('working');
    await model.hold('on').reached();
    model.hold('on').release();
    await engine.untilStatus(id, 'idle');
    expect(engine.lane('Alpha').requests()[2]?.userTextsSinceReply.at(-1)).toContain('later');
    await model.lane('main').waitForRequest(1);
    await allSettled(engine);
  });

  test('stopped by the coordinator: no report comes back', async ({ open, model }) => {
    const engine = await open();
    engine.lane('Alpha').script(held('alpha', say('Never said.')));
    const { id } = await engine.create('Alpha');
    await model.hold('alpha').reached();
    expect((await engine.threads.stop(id, { by: 'coordinator', markDone: true })).status).toBe('done');
    await until('the turn is over', async () => (await engine.loop(id)).snapshot().state === 'idle');
    expect(engine.thread(id)).toMatchObject({ status: 'done', lastTurn: { outcome: 'stopped', by: 'coordinator' } });
    expect(await reports(engine)).toEqual([]);
  });

  test('a message sent right after a stop is answered once the stopped turn has ended', async ({ open, model }) => {
    const engine = await open();
    engine.lane('Alpha').script(held('alpha', say('Never said.')), say('New direction.'));
    model.script(say('Noted.'));
    const { id } = await engine.create('Alpha');
    await model.hold('alpha').reached();
    const stopping = engine.threads.stop(id, { by: 'coordinator' });
    const sent = engine.messaging.sendMessage({ fromAgentId: 'main', to: id, summary: 'Turn', content: 'Go left.' });
    await Promise.all([stopping, sent]);
    await engine.untilStatus(id, 'idle');
    const second = engine.lane('Alpha').requests()[1];
    expect(second?.userTextsSinceReply.join('\n').split('Go left.')).toHaveLength(2);
    expect(engine.lane('Alpha').requests()).toHaveLength(2);
    await model.lane('main').waitForRequest(0);
    await allSettled(engine);
  });

  test('a turn the app was closed in is interrupted; continuing goes on with the same conversation', async ({ open, model }) => {
    const engine = await open();
    engine.lane('Alpha').script(progress, held('alpha', say('Lost.')), held('again', say('Finished after all.')));
    const { id } = await engine.create('Alpha');
    const asking = await engine.create('Beta', { autoStart: false });
    await model.hold('alpha').reached();
    await engine.restart((file) => {
      const beta = file.threads.find((thread) => thread.id === asking.id)!;
      Object.assign(beta, { status: 'waiting_on_you' });
      file.running = [...(file.running ?? []), asking.id];
    });
    const threads = await engine.threads.list();
    expect(threads.map((thread) => thread.status)).toEqual(['interrupted', 'interrupted']);
    expect(threads.find((thread) => thread.id === id)?.lastTurn).toMatchObject({
      outcome: 'interrupted',
      by: 'app',
      stepIndex: 2,
      stepCount: 3,
    });
    expect(await reports(engine)).toEqual([]);

    model.script(say('Noted.'));
    expect(await engine.threads.continueInterrupted([id])).toMatchObject([{ id, status: 'working' }]);
    await model.hold('again').reached();
    expect(engine.thread(id).status).toBe('working');
    const request = engine.lane('Alpha').requests().at(-1)!;
    expect(request.rawBody).toContain('Do Alpha.');
    expect(request.rawBody).toContain('The app was closed while you were working');
    model.hold('again').release();
    await engine.untilStatus(id, 'idle');
    await model.lane('main').waitForRequest(0);
    await allSettled(engine);
  });

  for (const status of ['done', 'idle', 'failed', 'stopped', 'interrupted'] as const) {
    test(`a message to a thread that is ${status} starts it`, async ({ open, model }) => {
      const engine = await open();
      const { id } = await engine.create('Alpha', { autoStart: false });
      await engine.threads.configure(id, { status });
      model.route('alpha', (request) => request.rawBody.includes('Wake up.')).script(held('awake', say('Awake.')));
      model.script(say('Noted.'));
      await engine.messaging.sendMessage({ fromAgentId: 'main', to: id, summary: 'Wake', content: 'Wake up.' });
      await model.hold('awake').reached();
      expect(engine.thread(id).status).toBe('working');
      model.hold('awake').release();
      await engine.untilStatus(id, 'idle');
      await model.lane('main').waitForRequest(0);
      await allSettled(engine);
    });
  }
});

describe('threads at once', () => {
  test('the rest wait, start oldest first when one finishes, and waking an idle thread waits too', async ({ open, model }) => {
    const engine = await open({ project: { maxConcurrentThreads: 2 } });
    model.lane('main').unscripted({ reply: say('Noted.') });
    for (const title of ['A', 'B', 'C', 'D']) engine.lane(title).script(held(title, say(`${title} done.`)));
    const idle = await engine.create('Sleeper', { autoStart: false });
    const [a, b, c, d] = [await engine.create('A'), await engine.create('B'), await engine.create('C'), await engine.create('D')];
    expect([a, b, c, d].map((thread) => thread.status)).toEqual(['working', 'working', 'queued', 'queued']);
    expect(c.waitReason).toEqual({ kind: 'slot' });
    model.route('sleeper', (request) => request.rawBody.includes('wake-sleeper')).script(say('Slept well.'));
    expect((await engine.prompt(idle.id, 'wake-sleeper')).acceptedAs).toBe('queue');
    await until('the idle thread waits as well', () => engine.thread(idle.id).waitReason?.kind === 'slot');
    await Promise.all([model.hold('A').reached(), model.hold('B').reached()]);

    model.hold('B').release();
    await model.hold('C').reached();
    expect(engine.thread(d.id).status).toBe('queued');
    expect(engine.thread(idle.id).status).toBe('queued');
    model.hold('A').release();
    await model.hold('D').reached();
    expect(engine.thread(idle.id).status).toBe('queued');
    model.hold('C').release();
    await engine.untilStatus(idle.id, 'idle');
    model.hold('D').release();
    await engine.untilStatus(d.id, 'idle');
    await allSettled(engine);
  });

  test('raising the limit starts waiting threads at once', async ({ open, model }) => {
    const engine = await open({ project: { maxConcurrentThreads: 1 } });
    model.lane('main').unscripted({ reply: say('Noted.') });
    for (const title of ['A', 'B']) engine.lane(title).script(held(title, say('Done.')));
    await engine.create('A');
    const b = await engine.create('B');
    expect(b.status).toBe('queued');
    await engine.get(IProjectStoreService).update(engine.projectId, { maxConcurrentThreads: 2 });
    await model.hold('B').reached();
    model.releaseHeld();
    await engine.untilStatus(b.id, 'idle');
    await until('all threads are idle', async () => (await engine.threads.list()).every((thread) => thread.status === 'idle'));
    await allSettled(engine);
  });
});

describe('usage limits', () => {
  const quota = { type: 'exceeded_current_quota_error', message: 'You reached your usage limit' };

  test('with the setting off, the thread waits until it is started again', async ({ open, model }) => {
    const engine = await open(oneAttempt);
    engine.lane('Alpha').script(httpError(429, quota), held('back', say('Finished.')));
    model.lane('main').unscripted({ reply: say('Noted.') });
    const { id } = await engine.create('Alpha');
    await until('the limit is hit', () => engine.thread(id).waitReason?.kind === 'usage_limit');
    expect(engine.thread(id)).toMatchObject({ status: 'queued', lastTurn: { outcome: 'failed' } });
    expect(engine.thread(id).waitReason).toEqual({ kind: 'usage_limit' });
    await engine.messaging.sendMessage({ fromAgentId: MAIN_AGENT_ID, to: id, summary: 'Hello', content: 'hello?' });
    expect(engine.thread(id)).toMatchObject({ status: 'queued', waitReason: { kind: 'usage_limit' } });
    await engine.restart();
    await until('the coordinator is live', () => engine.threads.getSync(id) !== undefined);
    expect(engine.thread(id)).toMatchObject({ status: 'queued', waitReason: { kind: 'usage_limit' } });
    expect((await engine.threads.retry(id)).status).toBe('working');
    await model.hold('back').reached();
    model.hold('back').release();
    await engine.untilStatus(id, 'idle');
    expect(engine.lane('Alpha').requests().at(-1)?.rawBody).toContain('hello?');
    await allSettled(engine);
  });

  test('a message of the user makes the thread try at once; if the limit still holds it waits again', async ({ open, model }) => {
    const engine = await open(oneAttempt);
    const lane = engine.lane('Alpha');
    lane.script(httpError(429, { ...quota, retryAfterSeconds: 3600 }), httpError(429, { ...quota, retryAfterSeconds: 3600 }), say('Finished.'));
    model.lane('main').unscripted({ reply: say('Noted.') });
    const { id } = await engine.create('Alpha');
    await until('the limit is hit', () => engine.thread(id).waitReason?.kind === 'usage_limit');
    await engine.prompt(id, 'try now');
    await until('the second try fails', () => lane.requests().length === 2 && engine.thread(id).waitReason?.kind === 'usage_limit');
    await allSettled(engine);
    expect(engine.thread(id).status).toBe('queued');
    expect(lane.requests()).toHaveLength(2);
    await engine.threads.retry(id);
    await engine.untilStatus(id, 'idle');
    expect(lane.requests()).toHaveLength(3);
    expect(lane.requests()[2]!.rawBody.split('try now')).toHaveLength(2);
    await allSettled(engine);
  });

  test('a message of the coordinator starts the thread only after the reset', async ({ open, model }) => {
    const engine = await open(oneAttempt);
    const lane = engine.lane('Alpha');
    lane.script(httpError(429, { ...quota, retryAfterSeconds: 1 }), say('One.'), say('Two.'));
    model.lane('main').unscripted({ reply: say('Noted.') });
    const { id } = await engine.create('Alpha');
    await until('the limit is hit', () => engine.thread(id).waitReason?.kind === 'usage_limit');
    const { resumeAt } = engine.thread(id).waitReason as { resumeAt: number };
    const tell = (content: string) => engine.messaging.sendMessage({ fromAgentId: MAIN_AGENT_ID, to: id, summary: content, content });
    await tell('early');
    expect(engine.thread(id).status).toBe('queued');
    await until('the limit resets', () => Date.now() > resumeAt);
    expect(lane.requests()).toHaveLength(1);
    await tell('late');
    await until('both messages ran', () => lane.requests().length === 3);
    await engine.untilStatus(id, 'idle');
    expect(lane.requests()[1]!.rawBody).toContain('early');
    await allSettled(engine);
  });

  test('with the setting on, the thread goes on when the limit resets, also after a restart', async ({ open, model }) => {
    const engine = await open(oneAttempt);
    await engine.get(IProjectStoreService).update(engine.projectId, { continueAfterLimitReset: true });
    engine.lane('Alpha').script(httpError(429, quota), say('Finished.'));
    model.lane('main').unscripted({ reply: say('Noted.') });
    const { id } = await engine.create('Alpha');
    await until('the limit is hit', () => engine.thread(id).waitReason?.kind === 'usage_limit');
    const { resumeAt } = engine.thread(id).waitReason as { resumeAt: number };
    expect(Math.round((resumeAt - Date.now()) / 60_000)).toBe(15);
    expect(await reports(engine)).toEqual([]);
    expect(await engine.get(ISessionManager).closeIfIdle(engine.sessionId, 0)).toBe(false);
    await engine.restart((file) => {
      Object.assign(file.threads[0]!, { waitReason: { kind: 'usage_limit', resumeAt: Date.now() + 300 } });
    });
    await engine.untilStatus(id, 'idle');
    expect(engine.lane('Alpha').requests()).toHaveLength(2);
    await allSettled(engine);
  });
});

describe('folders', () => {
  const worktree = (link: 'attached' | 'released' = 'attached', path = '/tmp'): ThreadWorkspace => ({
    kind: 'worktree',
    worktreeId: 'wt-1',
    path,
    branch: 'kimi/one',
    baseRef: 'main',
    baseCommit: 'abcdef0123',
    link,
  });

  test('a thread gets the folder it asked for; a done thread gives it back and takes one again only for a file tool', async ({ open, model }) => {
    const acquire = vi.fn<IProjectWorktreeService['acquire']>(async () => ({
      kind: 'ready',
      workspace: worktree(),
      notes: ['3 uncommitted changes are not included.'],
    }));
    const release = vi.fn<IProjectWorktreeService['release']>(async () => undefined);
    const engine = await open({ worktrees: { acquire, release } });
    model.lane('main').unscripted({ reply: say('Noted.') });
    engine.lane('Alpha').script(
      call('WrapUp', { recap: 'Ready.', status: 'done' }),
      say('Done.'),
      say('Just talking.'),
      batch(call('Bash', { command: 'pwd' })),
      say('Looked.'),
    );
    const { id } = await engine.create('Alpha', { worktree: true, base: 'dev', branch: 'fix/one', includeUncommitted: true });
    expect(acquire.mock.calls[0]?.[0]).toMatchObject({
      projectId: engine.projectId,
      sessionId: engine.sessionId,
      threadId: id,
      threadTitle: 'Alpha',
      changesNothing: false,
      request: true,
      base: 'dev',
      branch: 'fix/one',
      includeUncommitted: true,
    });
    await until('the folder is given back', () => release.mock.calls.length === 1);
    expect(release.mock.calls[0]).toEqual([id, { reason: 'done', sessionId: engine.sessionId }]);
    expect(engine.lane('Alpha').requests()[0]?.rawBody).toContain('3 uncommitted changes are not included.');
    await until('the folder is marked', () => (engine.thread(id).workspace as { link?: string }).link === 'released');

    await engine.prompt(id, 'question');
    await until('it answered', () => engine.lane('Alpha').requests().length === 3 && engine.thread(id).status === 'idle');
    expect(acquire).toHaveBeenCalledTimes(1);

    await engine.prompt(id, 'look');
    await until('it looked', () => engine.lane('Alpha').requests().length === 5 && engine.thread(id).status === 'idle');
    expect(acquire).toHaveBeenCalledTimes(2);
    expect(acquire.mock.calls[1]?.[0]).toMatchObject({ threadId: id, reopenOf: { link: 'released', branch: 'kimi/one' } });
    expect(engine.thread(id).workspace).toMatchObject({ link: 'attached' });

    await engine.threads.stop(id);
    expect(release).toHaveBeenCalledTimes(1);
    await engine.threads.delete(id);
    expect(release).toHaveBeenLastCalledWith(id, { reason: 'deleted', sessionId: engine.sessionId });
    expect(release).toHaveBeenCalledTimes(2);
    await allSettled(engine);
  });

  test('a thread that an earlier version made read-only loads as an ordinary one and gets a folder before it changes files', async ({ open, model }) => {
    let folder = '/tmp';
    const acquire = vi.fn<IProjectWorktreeService['acquire']>(async () => ({ kind: 'ready', workspace: { kind: 'main', path: folder }, notes: [] }));
    const engine = await open({ worktrees: { acquire } });
    folder = engine.home.workspace;
    model.lane('main').unscripted({ reply: say('Noted.') });
    const lane = engine.lane('Alpha');
    lane.script(say('Read it.'), call('Write', { path: `${folder}/x.ts`, content: 'x' }), say('Wrote it.'));
    const { id } = await engine.create('Alpha');
    await engine.untilStatus(id, 'idle');
    await engine.restart((file) => {
      const stored = file.threads.find((thread) => thread.id === id)!;
      Object.assign(stored, { readOnly: true, readOnlyByRole: true, readOnlyViolation: { files: ['a.ts'], at: 1 } });
      file.placements = (file.placements ?? []).filter((placement) => placement.threadId !== id);
    });
    expect(engine.thread(id)).not.toHaveProperty('readOnly');
    expect(engine.thread(id).mainFolderChanges).toBeUndefined();
    await engine.prompt(id, 'change it');
    await until('it changed it', () => lane.requests().length === 3 && engine.thread(id).status === 'idle');
    expect(acquire).toHaveBeenCalledTimes(2);
    expect(lane.requests()[2]!.texts('tool').at(-1)).not.toMatch(/read-only|role|may not/i);
    expect((await engine.stored()).threads.find((thread) => thread.id === id)).not.toHaveProperty('readOnly');
    await allSettled(engine);
  });

  test('a worktree given back by a merge is taken again before the next file tool, never used as it is', async ({ open, model }) => {
    let changed: ((event: { projectId: string }) => void) | undefined;
    const acquire = vi.fn<IProjectWorktreeService['acquire']>(async ({ reopenOf }) => ({
      kind: 'ready',
      workspace: worktree('attached', reopenOf === undefined ? '/tmp' : '/private/tmp'),
      notes: [],
    }));
    let records: object[] = [];
    const engine = await open({
      worktrees: {
        acquire,
        list: async () => records as never,
        onDidChange: (listener: (event: { projectId: string }) => void) => {
          changed = listener;
          return { dispose() {} };
        },
      },
    });
    model.lane('main').unscripted({ reply: say('Noted.') });
    engine.lane('Alpha').script(
      say('Committed.'),
      call('Bash', { command: 'true' }),
      call('Bash', { command: 'true' }),
      say('Looked.'),
    );
    const { id } = await engine.create('Alpha', { worktree: true });
    await engine.untilStatus(id, 'idle');
    records = [{ threadId: id, sessionId: engine.sessionId, attention: 'missing' }];
    changed!({ projectId: engine.projectId });
    await until('the folder is known to be gone', () => (engine.thread(id).workspace as { link?: string }).link === 'missing');
    records = [];
    changed!({ projectId: engine.projectId });
    await until('the record says so', () => (engine.thread(id).workspace as { link?: string }).link === 'released');
    await engine.threads.stop(id);
    await engine.prompt(id, 'look');
    await until('it looked', () => engine.lane('Alpha').requests().length === 4 && engine.thread(id).status === 'idle');
    expect(acquire).toHaveBeenCalledTimes(2);
    expect(engine.thread(id).workspace).toMatchObject({ link: 'attached', path: '/private/tmp' });
    expect(engine.lane('Alpha').requests()[2]?.rawBody).toContain('Your working folder is now /private/tmp');
    await allSettled(engine);
  });

  test('the worktree is confirmed before the first file tool of every turn, also while it is attached', async ({ open, model }) => {
    const acquire = vi.fn<IProjectWorktreeService['acquire']>(async () => ({
      kind: 'ready',
      workspace: worktree(),
      notes: [],
    }));
    const engine = await open({ worktrees: { acquire } });
    model.lane('main').unscripted({ reply: say('Noted.') });
    const bash = call('Bash', { command: 'true' });
    engine.lane('Alpha').script(say('Ready.'), bash, bash, say('First.'), bash, say('Second.'));
    const { id } = await engine.create('Alpha', { worktree: true });
    await engine.untilStatus(id, 'idle');
    expect(acquire).toHaveBeenCalledTimes(1);
    for (const [prompt, requests, calls] of [['one', 4, 2], ['two', 6, 3]] as const) {
      await engine.prompt(id, prompt);
      await until('it answered', () => engine.lane('Alpha').requests().length === requests && engine.thread(id).status === 'idle');
      expect(acquire).toHaveBeenCalledTimes(calls);
      expect(acquire.mock.lastCall?.[0]).toMatchObject({ reopenOf: { link: 'attached', worktreeId: 'wt-1' } });
    }
    await allSettled(engine);
  });

  test('without disk space the thread waits and starts when space is there', async ({ open, model }) => {
    let full = true;
    let changed: ((event: { projectId: string }) => void) | undefined;
    const engine = await open({
      worktrees: {
        onDidChange: (listener: (event: { projectId: string }) => void) => {
          changed = listener;
          return { dispose() {} };
        },
        acquire: async () =>
          full
            ? { kind: 'wait', reason: { kind: 'disk', neededBytes: 5 } }
            : { kind: 'ready', workspace: worktree(), notes: [] },
      },
    });
    model.script(say('Noted.'));
    engine.lane('Alpha').script(say('Done.'));
    const created = await engine.create('Alpha', { worktree: true });
    expect(created).toMatchObject({ status: 'queued', waitReason: { kind: 'disk', neededBytes: 5 } });
    full = false;
    changed!({ projectId: engine.projectId });
    await engine.untilStatus(created.id, 'idle');
    await model.lane('main').waitForRequest(0);
    await allSettled(engine);
  });

  test('a thread whose folder cannot be made is not created', async ({ open }) => {
    const engine = await open({
      worktrees: { acquire: async () => Promise.reject(new Error('git worktree add failed')) },
    });
    await expect(engine.create('Alpha', { worktree: true })).rejects.toThrow('git worktree add failed');
    expect(await engine.threads.list()).toEqual([]);
    expect(engine.messaging.listPendingMessages()).toEqual([]);
    const stored = await engine.stored();
    expect(stored.threads).toEqual([]);
    expect(stored.pendingMessages).toEqual([]);
  });

  test('creating a thread does not wait for its setup script; the thread starts when the script has ended', async ({ open, model }) => {
    let finish!: () => void;
    const acquire = async (
      _input: unknown,
      opts?: { readonly onStep?: (step: 'creating' | 'setup') => void },
    ) => {
      opts?.onStep?.('setup');
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
      return { kind: 'ready' as const, workspace: worktree(), notes: [] };
    };
    const engine = await open({ worktrees: { acquire } });
    model.script(say('Noted.'));
    engine.lane('Alpha').script(say('Done.'));
    const created = await engine.create('Alpha', { worktree: true });
    expect(created).toMatchObject({ status: 'queued', waitReason: { kind: 'worktree', step: 'setup' } });
    expect(engine.threads.folderSummary(created.id)).toBe('a new folder that is still being prepared');
    finish();
    await engine.untilStatus(created.id, 'idle');
    await model.lane('main').waitForRequest(0);
    await allSettled(engine);
  });

  test('stopping a thread while its folder is being made gives up the folder and starts nothing', async ({ open }) => {
    let signal: AbortSignal | undefined;
    const engine = await open({
      worktrees: {
        acquire: (_input, opts) =>
          new Promise((_resolve, reject) => {
            signal = opts?.signal;
            signal?.addEventListener('abort', () => reject(new Error('aborted')));
          }),
      },
    });
    const creating = engine.create('Alpha', { worktree: true });
    await until('the folder is being made', () => signal !== undefined);
    const [thread] = await engine.threads.list();
    expect(thread).toMatchObject({ status: 'queued', waitReason: { kind: 'worktree', step: 'creating' } });
    await engine.threads.stop(thread!.id, { by: 'coordinator' });
    expect(signal?.aborted).toBe(true);
    expect((await creating).status).toBe('stopped');
    expect(engine.lane('Alpha').requests()).toEqual([]);
  });
});

test('a thread keeps its system prompt over a restart, even when the folder it works in has changed', async ({ open, model }) => {
  const engine = await open();
  model.lane('main').unscripted({ reply: say('Noted.') });
  engine.lane('Alpha').script(call('Write', { path: 'extra.txt', content: 'x\n' }), say('Written.'), say('Again.'));
  const { id } = await engine.create('Alpha');
  await engine.untilStatus(id, 'idle');
  await allSettled(engine);
  await engine.restart();
  await engine.prompt(id, 'again');
  await until('it answered', () => engine.lane('Alpha').requests().length === 3 && engine.thread(id).status === 'idle');
  const systems = engine.lane('Alpha').requests().map((request) => request.texts('system').join('\n'));
  expect(systems[0]).not.toBe('');
  expect(systems[2]).toBe(systems[0]);
  await allSettled(engine);
});

test('stopping everything for a project that is deleted ends all work, tells nobody and leaves nothing waiting', async ({ open, model }) => {
  const engine = await open({ project: { maxConcurrentThreads: 1 } });
  model.script(held('main', say('Never said.')));
  engine.lane('Alpha').script(held('alpha', say('Never said.')));
  const first = await engine.create('Alpha');
  const second = await engine.create('Beta');
  await engine.prompt(MAIN_AGENT_ID, 'talk');
  await engine.prompt(MAIN_AGENT_ID, 'more talk');
  await Promise.all([model.hold('alpha').reached(), model.hold('main').reached()]);
  await engine.prompt(first.id, 'later');
  await engine.threads.stopAll();
  for (const { id } of [first, second]) {
    expect(engine.thread(id)).toMatchObject({ status: 'stopped', lastTurn: { by: 'app', reason: 'Project deleted' } });
  }
  const main = await engine.loop(MAIN_AGENT_ID);
  expect([main.snapshot().state, main.snapshot().queue]).toEqual(['idle', []]);
  expect(await engine.stored()).toMatchObject({ queuedPrompts: [], pendingMessages: [] });
  expect(await reports(engine)).toEqual([]);
  expect(model.requests()).toHaveLength(2);
});

test('briefs and reports never run into the limit for messages without the user', async ({ open, model }) => {
  const engine = await open();
  model.lane('main').unscripted({ reply: say('Noted.') });
  const ids: string[] = [];
  for (let index = 0; index < 14; index += 1) {
    engine.lane(`T${index}x`).script(say('Done.'));
    ids.push((await engine.create(`T${index}x`)).id);
  }
  await until('all threads are idle', () => ids.every((id) => engine.thread(id).status === 'idle'), { timeoutMs: 20_000 });
  await until('all reports are there', async () => (await reports(engine)).length === 14);
  expect(ids.map((id) => engine.thread(id).lastTurn?.outcome)).toEqual(ids.map(() => 'completed'));
  await allSettled(engine);
});

test('unknown threads are named as such, and the browser state is shown but not kept', async ({ open }) => {
  const engine = await open();
  for (const attempt of [
    () => engine.threads.stop('nope'),
    () => engine.threads.retry('nope'),
    () => engine.threads.delete('nope'),
    () => engine.threads.configure('nope', {}),
    () => engine.threads.setBrowserState('nope', undefined),
    () => engine.threads.continueInterrupted(['nope']),
  ]) {
    await expect(attempt()).rejects.toMatchObject({ code: 'project.thread_not_found' });
  }
  const { id } = await engine.create('Alpha', { autoStart: false });
  const seen: string[] = [];
  engine.threads.onDidChangeThreads((event) => seen.push(event.threadId ?? ''));
  await engine.threads.setBrowserState(id, { browserId: 'b1', url: 'https://example.test', control: 'thread' });
  expect(engine.thread(id).browser?.browserId).toBe('b1');
  expect(seen).toContain(id);
  await engine.restart();
  await engine.threads.ready;
  expect(engine.thread(id).browser).toBeUndefined();
});

test('the thread is known to its own loop service as an agent of the session', async ({ open }) => {
  const engine = await open();
  const { id } = await engine.create('Alpha', { autoStart: false });
  const live = await engine.threads.ensureLiveAgent(id);
  expect(live.accessor.get(IAgentLoopService).snapshot().state).toBe('idle');
});

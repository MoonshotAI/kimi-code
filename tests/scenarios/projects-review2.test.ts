import { createTestHome, until, writeKimiConfig } from '@moonshot-ai/testkit/fixtures';
import { KapProcess } from '@moonshot-ai/testkit/kap';
import { bash, call, fakeModelConfig, httpError, say } from '@moonshot-ai/testkit/model';
import { describe, expect, test as base } from 'vitest';

import { startProject, type ProjectDto, type ThreadDto } from './support/projects';
import { scenarioFixtures, type ScenarioFixtures } from './support/scenario';

const test = base.extend<ScenarioFixtures>(scenarioFixtures());

const quota = (retryAfterSeconds: number) => httpError(429, {
  message: 'You exceeded your current quota.', type: 'exceeded_current_quota_error', code: 'exceeded_current_quota_error', retryAfterSeconds,
});

describe('Projects, second review', () => {
  test('a message from the user starts a thread again once its usage limit has reset', async ({ kap, model }) => {
    const scenario = await startProject(kap);
    model.lane('main').unscripted({ reply: say('Noted.') });
    const lane = model.route('guide', (request) => request.metadata?.agentRole !== 'main' && request.rawBody.includes('Translate the guide.'));
    lane.script(quota(1));
    lane.unscripted({ reply: say('Translated.') });
    const thread = await scenario.createThread({ title: 'Guide', brief: 'Translate the guide.' });
    await scenario.waitForThreads({ Guide: 'queued' });
    const resetAt = Date.parse((await scenario.thread('Guide')).wait_reason?.resume_at ?? '');
    await until('the limit to reset', () => Date.now() > resetAt);
    await scenario.promptThread(thread.id, 'The limit is over, go on.');
    try {
      await expect(until('the thread to go on', () => lane.requests().length === 2, { timeoutMs: 3_000 })).resolves.toBe(true);
    } finally {
      await scenario.patchThread(thread.id, { action: 'stop' });
    }
  });

  test.fails('a thread out of quota goes on after a restart without opening the project', async ({ kap, model }) => {
    const scenario = await startProject(kap);
    await kap.rest.patch(scenario.projectPath, { continue_after_limit_reset: true });
    model.lane('main').unscripted({ reply: say('Noted.') });
    const lane = model.route('guide', (request) => request.metadata?.agentRole !== 'main' && request.rawBody.includes('Translate the guide.'));
    lane.script(quota(4));
    lane.unscripted({ reply: say('Translated.') });
    await scenario.createThread({ title: 'Guide', brief: 'Translate the guide.' });
    await scenario.waitForThreads({ Guide: 'queued' });
    await kap.restart();
    await kap.rest.get('/api/v1/projects');
    try {
      await expect(until('the thread to go on', () => lane.requests().length === 2, { timeoutMs: 8_000 })).resolves.toBe(true);
    } finally {
      await scenario.waitForThreads({ Guide: 'idle' });
      await kap.waitIdle(scenario.sessionId);
    }
  });

  test.for(['main', 'thread'])('a prompt sent again with the same id after a restart does not run twice (%s)', { timeout: 90_000 }, async (where, { model }) => {
    const home = await createTestHome('projects-review2');
    await model.listen();
    await writeKimiConfig(home.dataDir, fakeModelConfig(model));
    model.lane('main').unscripted({ reply: say('Noted.') });
    model.route('thread', (request) => request.metadata?.agentRole !== 'main').unscripted({ reply: say('Fine.') });
    const kap = await KapProcess.start({ home });
    try {
      const project = await kap.rest.post<ProjectDto>('/api/v1/projects', { name: 'Review', workspace_path: home.workspace });
      const { session } = await kap.rest.post<{ readonly session: { readonly id: string } }>(`/api/v1/projects/${project.id}/sessions`, { set_as_primary: true });
      const threads = `/api/v1/sessions/${session.id}/threads`;
      const agentId = where === 'main' ? 'main' : (await kap.rest.post<ThreadDto>(threads, { title: 'Packer', brief: 'x', auto_start: false })).id;
      const send = () => kap.prompt(session.id, 'Pack the boxes.', { agentId, promptId: 'boxes' });
      const runs = async () => (await kap.turns(session.id, agentId)).flatMap((turn) => turn.items).filter((item) => item['text'] === 'Pack the boxes.').length;
      await send();
      await until('the first run', async () => (await runs()) === 1);
      await kap.waitIdle(session.id);
      await kap.restart();
      await kap.rest.get(threads);
      await send();
      await kap.waitIdle(session.id);
      expect(await runs()).toBe(1);
    } finally {
      await kap.close();
      await home.remove();
    }
  });

  test('ThreadList tells the coordinator of all of 60 threads, 50 at a time', async ({ kap, model }) => {
    const scenario = await startProject(kap);
    model.lane('main').unscripted({ reply: say('Noted.') });
    for (let index = 0; index < 60; index += 1) {
      await scenario.createThread({ title: `Look at part number ${String(index)} of the plan`, brief: 'x', auto_start: false });
    }
    model.script(call('ThreadList', {}), call('ThreadList', { offset: 50 }), say('Looked.'));
    await kap.prompt(scenario.sessionId, 'Which threads are there?');
    await until('the lists', () => model.requests('main').length === 3);
    await kap.waitIdle(scenario.sessionId);
    const pages = model.requests('main')[2]!.texts('tool').map((text) => JSON.parse(text) as {
      readonly total: number; readonly next_offset?: number; readonly threads: readonly { readonly thread_id: string }[];
    });
    expect(pages).toMatchObject([{ total: 60, next_offset: 50 }, { total: 60 }]);
    expect(pages.map((page) => page.threads.length)).toEqual([50, 10]);
    const { threads } = await scenario.listThreads();
    expect(pages.flatMap((page) => page.threads.map((thread) => thread.thread_id)).toSorted()).toEqual(threads.map(({ id }) => id).toSorted());
  }, 60_000);

  test('an approval that a helper of a thread asks for makes the thread wait for the user', async ({ kap, model }) => {
    const scenario = await startProject(kap);
    model.lane('main').unscripted({ reply: say('Noted.') });
    model.scriptFor('Clean up.', call('Agent', { description: 'Clean', prompt: 'Clean the cache.', subagent_type: 'coder' }), say('Clean.'));
    model.scriptFor('Clean the cache.', bash('rm -rf /nonexistent-review-2'), say('Not allowed.'));
    await scenario.createThread({ title: 'Cleaner', brief: 'Clean up.' });
    const approval = await kap.waitForInteraction(scenario.sessionId);
    const waits = async () => (await scenario.thread('Cleaner')).status === 'waiting_on_you' && (await scenario.detail()).thread_counts?.['waiting_on_you'] === 1;
    try {
      await expect(until('the thread to wait for the user', waits, { timeoutMs: 3_000 })).resolves.toBe(true);
      expect(approval).toMatchObject({ thread_id: (await scenario.thread('Cleaner')).id });
      expect(approval.agent_id).not.toBe((await scenario.thread('Cleaner')).id);
    } finally {
      await kap.answer(scenario.sessionId, approval.interaction_id, { kind: 'approval', decision: 'rejected' });
      await scenario.waitForThreads({ Cleaner: 'idle' });
      await kap.waitIdle(scenario.sessionId);
    }
  });
});

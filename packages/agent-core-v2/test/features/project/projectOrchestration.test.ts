import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { until } from '@moonshot-ai/testkit/fixtures';
import { call, held, reply, say, type FakeModel } from '@moonshot-ai/testkit/model';
import { describe, expect, test as base } from 'vitest';

import { IAgentPermissionModeService } from '#/agent/permissionMode/permissionMode';
import { PROJECT_THREAD_PROFILE_DEF } from '#/features/project/projectProfiles';
import { IProjectStoreService } from '#/features/project/projectStore';
import { PROJECT_EXCLUDED_TOOLS, PROJECT_THREAD_PROFILE } from '#/features/project/projectTypes';
import { IAgentLifecycleService, MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import { ISessionMetadata } from '#/session/sessionMetadata/sessionMetadata';

import { projectEngineFixtures, type ProjectEngine, type ProjectEngineFixtures } from './projectEngine';

const test = base.extend<ProjectEngineFixtures>(projectEngineFixtures());

/** Lets the coordinator call one tool and returns what the tool answered. */
async function coordinatorCalls(engine: ProjectEngine, model: FakeModel, name: string, args: Record<string, unknown>) {
  const before = model.requests('main').length;
  model.script(call(name, args), say('Done.'));
  await engine.prompt(MAIN_AGENT_ID, `call-${name}-${String(before)}`);
  const request = await model.lane('main').waitForRequest(before + 1);
  await until('the coordinator is idle', async () => (await engine.loop(MAIN_AGENT_ID)).canDispatchImmediately());
  return request.texts('tool').at(-1)!;
}

const question = call('AskUserQuestion', {
  questions: [
    {
      question: 'Which palette?',
      header: 'Palette',
      options: [
        { label: 'Slate (Recommended)', description: 'Calm' },
        { label: 'Indigo', description: 'Contrast' },
      ],
      multi_select: false,
    },
  ],
});

describe('project threads and messages', () => {
  test('the thread profile has MCP, one level of subagents and none of the excluded tools', () => {
    expect(PROJECT_THREAD_PROFILE_DEF.name).toBe(PROJECT_THREAD_PROFILE);
    for (const tool of ['mcp__*', 'Agent', 'SendMessage', 'TurnProgress', 'WrapUp']) {
      expect(PROJECT_THREAD_PROFILE_DEF.tools).toContain(tool);
    }
    expect(PROJECT_THREAD_PROFILE_DEF.subagents).toEqual(['coder', 'explore']);
    for (const removed of ['ThreadCreate', ...PROJECT_EXCLUDED_TOOLS]) {
      expect(PROJECT_THREAD_PROFILE_DEF.tools).not.toContain(removed);
    }
  });

  test('ThreadCreate takes a role by its display name, checks the model, and says where the thread works', async ({ open, model }) => {
    const engine = await open();
    await writeFile(
      join(engine.get(IProjectStoreService).pathsOf(engine.projectId).rolesDir, 'sec-auditor.md'),
      '---\nname: sec-auditor\ndescription: Security auditor\ndisallowedTools: [Bash]\n---\nAudit carefully for injection bugs.\n',
    );
    await expect(engine.threads.create({ title: 'Bad', brief: 'x', model: 'nope' })).rejects.toThrow(/Unknown model/);
    await expect(engine.threads.create({ title: 'Bad', brief: 'x', role: 'nope' })).rejects.toThrow(/Unknown custom role/);
    expect(await engine.threads.list()).toEqual([]);

    const other = await engine.create('Neighbour', { autoStart: false });
    engine.lane('Auth Audit').script(held('audit', say('Audited.')));
    const created = JSON.parse(
      await coordinatorCalls(engine, model, 'ThreadCreate', {
        title: 'Auth Audit',
        brief: 'Review the token refresh.',
        role: 'sec-auditor',
        read_only: true,
        worktree: true,
      }),
    ) as Record<string, unknown>;
    expect(created).toMatchObject({ title: 'Auth Audit', status: 'working', role: 'sec-auditor', read_only: true });
    expect(created['works_in']).toBe(`the main folder, shared with: ${other.title}`);
    const id = String(created['thread_id']);
    const request = await model.hold('audit').reached();
    expect(request.rawBody).toContain('Audit carefully for injection bugs.');
    expect(request.view.tools.map((tool) => tool.name)).not.toContain('Bash');
    const meta = await engine.session.accessor.get(ISessionMetadata).read();
    expect(meta.agents?.[id]).toMatchObject({
      type: 'independent',
      labels: { project_thread: 'true', project_read_only: 'true', project_role: 'sec-auditor' },
    });

    const stopped = JSON.parse(await coordinatorCalls(engine, model, 'ThreadStop', { thread_id: id, reason: 'Enough' }));
    expect(stopped).toEqual({ thread_id: id, title: 'Auth Audit', status: 'stopped' });
    expect(engine.thread(id).lastTurn).toMatchObject({ by: 'coordinator', reason: 'Enough' });
    const listed = JSON.parse(await coordinatorCalls(engine, model, 'ThreadList', {})) as { threads: object[] };
    expect(listed.threads).toContainEqual(
      expect.objectContaining({ thread_id: id, status: 'stopped', last_turn: expect.objectContaining({ by: 'coordinator' }) }),
    );
  });

  test('one message goes to several threads as one record; threads can only write to the coordinator', async ({ open, model }) => {
    const engine = await open();
    const one = await engine.create('One', { autoStart: false });
    const two = await engine.create('Two', { autoStart: false });
    model.route('threads', (request) => request.rawBody.includes('[Message from Coordinator — Rebase]')).script(
      call('SendMessage', { to: two.id, summary: 'Hey', content: 'Hi peer' }),
      call('SendMessage', { to: two.id, summary: 'Hey', content: 'Hi peer' }),
      call('SendMessage', { to: 'coordinator', summary: 'Rebased', content: 'All good.' }),
      call('SendMessage', { to: 'coordinator', summary: 'Rebased', content: 'All good.' }),
      say('Bye.'),
      say('Bye.'),
    );
    model.lane('main').unscripted({ reply: say('Noted.') });
    model.script(
      call('SendMessage', { to: [one.id, two.id], summary: 'Rebase', content: 'Rebase now.' }),
      say('Sent.'),
    );
    await engine.prompt(MAIN_AGENT_ID, 'tell them');
    const answered = await model.lane('main').waitForRequest(1);
    const result = JSON.parse(answered.texts('tool').at(-1)!) as { message_id: string };
    expect(result).toMatchObject({ to: [one.id, two.id], deliveries: [{ thread_id: one.id }, { thread_id: two.id }] });
    for (const { id } of [one, two]) {
      await until(`${id} has answered`, () => engine.thread(id).lastTurn?.outcome === 'completed');
      const history = (await engine.loop(id)).history();
      expect(history.filter((entry) => entry.origin?.kind === 'project_message').map((entry) => entry.origin)).toEqual([
        expect.objectContaining({ messageId: result.message_id, recipients: [one.id, two.id] }),
      ]);
    }
    const all = await engine.messaging.listMessages();
    expect(all.filter((message) => message.id === result.message_id)).toHaveLength(1);
    expect(all.filter((message) => message.content === 'Hi peer')).toEqual([]);
    expect(all.filter((message) => message.content === 'All good.')).toHaveLength(2);
    expect(all.filter((message) => message.report !== undefined)).toEqual([]);
    expect(model.requests('threads').flatMap((request) => request.texts('tool')).join('\n')).toContain(
      'communicate exclusively with the Coordinator',
    );
    await until('the coordinator is idle', async () => (await engine.loop(MAIN_AGENT_ID)).canDispatchImmediately());
  });

  test('a question makes the thread wait for the user, frees its slot, and the coordinator answers it in auto mode', async ({ open, model }) => {
    const engine = await open({ project: { maxConcurrentThreads: 1 } });
    engine.lane('Palette').script(held('ask', question), held('picked', say('Slate it is.')));
    engine.lane('Next').script(held('next', say('Next done.')));
    const { id } = await engine.create('Palette');
    const next = await engine.create('Next');
    expect(next.status).toBe('queued');
    model.hold('ask').release();
    const waiting = await engine.untilStatus(id, 'waiting_on_you');
    expect(waiting.statusNote).toBe('Which palette?');
    await model.hold('next').reached();

    let answer = '';
    model.lane('main').unscripted({ reply: say('Noted.') });
    const main = engine.session.accessor.get(IAgentLifecycleService).handleOf(MAIN_AGENT_ID)!;
    model.script(reply(say('One moment.')));
    main.accessor.get(IAgentPermissionModeService).setMode('auto');
    const asked = await model.lane('main').waitForRequest(0);
    answer = /interaction_id: (\S+?)(?:\\n|\s)/.exec(asked.userTextsSinceReply.join('\n'))![1]!;
    const resolved = await coordinatorCalls(engine, model, 'ResolveThreadInteraction', {
      interaction_id: answer,
      answers: { 'Which palette?': 'Slate' },
    });
    expect(JSON.parse(resolved)).toMatchObject({ resolved: true, thread_id: id });
    const picked = await model.hold('picked').reached();
    expect(picked.texts('tool').at(-1)).toContain('Slate');
    expect(engine.thread(id).status).toBe('working');
    model.releaseHeld();
    await engine.untilStatus(id, 'idle');
    await engine.untilStatus(next.id, 'idle');
    await until('the coordinator is idle', async () => (await engine.loop(MAIN_AGENT_ID)).canDispatchImmediately());
  });

  test('ForwardMessage passes the user text on word for word and ends the turn', async ({ open, model }) => {
    const engine = await open();
    engine.lane('Api').script(held('api', say('Built.')), say('Limited.'));
    model.lane('main').unscripted({ reply: say('Noted.') });
    const { id } = await engine.create('Api');
    await model.hold('api').reached();
    model.script(call('ForwardMessage', { to: id, note: 'Auth routes only' }));
    await engine.prompt(MAIN_AGENT_ID, 'Limit the login to 5 requests a minute.');
    await until('the message waits', () => engine.messaging.listPendingMessages(id).length === 1);
    expect(engine.messaging.listPendingMessages()[0]).toMatchObject({
      forwarded: true,
      note: 'Auth routes only',
      content: 'Limit the login to 5 requests a minute.',
      targetLabel: 'Api',
    });
    model.hold('api').release();
    const second = await engine.lane('Api').waitForRequest(1);
    expect(second.userTextsSinceReply.join('\n')).toContain('Note from Coordinator: Auth routes only');
    await until('the coordinator is idle', async () => (await engine.loop(MAIN_AGENT_ID)).canDispatchImmediately());
    await engine.untilStatus(id, 'idle');
  });
});

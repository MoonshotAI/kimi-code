import { until } from '@moonshot-ai/testkit/fixtures';
import { call, held, reply, say, type FakeModel } from '@moonshot-ai/testkit/model';
import { describe, expect, test as base } from 'vitest';

import { IAgentPermissionModeService } from '#/agent/permissionMode/permissionMode';
import { PROJECT_THREAD_PROFILE_DEF } from '#/features/project/projectProfiles';
import { IProjectStoreService } from '#/features/project/projectStore';
import { IThreadListTool, type ThreadListInput } from '#/features/project/tools/threadListTool';
import { PROJECT_EXCLUDED_TOOLS, PROJECT_THREAD_PROFILE } from '#/features/project/projectTypes';
import { IAgentLifecycleService, MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import { getOrRestoreAgent } from '#/session/agentLifecycle/getOrRestoreAgent';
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
    await engine.get(IProjectStoreService).writeRole(engine.projectId, undefined, {
      name: 'Security Auditor',
      disallowedTools: ['Bash'],
      prompt: 'Audit carefully for injection bugs.',
    });
    await expect(engine.threads.create({ title: 'Bad', brief: 'x', model: 'nope' })).rejects.toThrow(/Unknown model/);
    await expect(engine.threads.create({ title: 'Bad', brief: 'x', role: 'nope' })).rejects.toThrow(/Unknown custom role/);
    expect(await engine.threads.list()).toEqual([]);

    const other = await engine.create('Neighbour', { autoStart: false });
    engine.lane('Auth Audit').script(held('audit', say('Audited.')));
    const created = JSON.parse(
      await coordinatorCalls(engine, model, 'ThreadCreate', {
        title: 'Auth Audit',
        brief: 'Review the token refresh.',
        role: 'Security Auditor',
        read_only: true,
        worktree: true,
      }),
    ) as Record<string, unknown>;
    expect(created).toMatchObject({ title: 'Auth Audit', status: 'working', role: 'security-auditor', read_only: true });
    expect(created['works_in']).toBe(`the main folder, shared with: ${other.title}`);
    const id = String(created['thread_id']);
    const request = await model.hold('audit').reached();
    expect(request.rawBody).toContain('Audit carefully for injection bugs.');
    expect(request.view.tools.map((tool) => tool.name)).not.toContain('Bash');
    const meta = await engine.session.accessor.get(ISessionMetadata).read();
    expect(meta.agents?.[id]).toMatchObject({
      type: 'independent',
      labels: { project_thread: 'true', project_read_only: 'true', project_role: 'security-auditor' },
    });

    const stopped = JSON.parse(await coordinatorCalls(engine, model, 'ThreadStop', { thread_id: id, reason: 'Enough' }));
    expect(stopped).toEqual({ thread_id: id, title: 'Auth Audit', status: 'stopped' });
    expect(engine.thread(id).lastTurn).toMatchObject({ by: 'coordinator', reason: 'Enough' });
    const listed = JSON.parse(await coordinatorCalls(engine, model, 'ThreadList', {})) as { threads: object[] };
    expect(listed.threads).toContainEqual(
      expect.objectContaining({ thread_id: id, status: 'stopped', last_turn: expect.objectContaining({ by: 'coordinator' }) }),
    );
  });

  test('ThreadList stays short with 1,000 threads, puts what needs attention first, and reaches every thread', async ({ open, model }) => {
    const engine = await open();
    model.lane('main').unscripted({ reply: say('Noted.') });
    const { id } = await engine.create('Seed', { autoStart: false });
    const states = ['done', 'idle', 'failed', 'stopped', 'interrupted'] as const;
    await engine.restart((file) => {
      const seed = file.threads.find((thread) => thread.id === id)!;
      const threads = Array.from({ length: 1000 }, (_, index) => ({
        ...seed,
        id: `thread-${String(index)}`,
        title: `Part ${String(index)} ${'of a long plan '.repeat(7)}`.trim(),
        lastSummary: 'A long summary. '.repeat(20),
        status: states[index % states.length]!,
        lastTurn: { outcome: 'failed' as const, reason: 'A long reason. '.repeat(40), at: 1 },
        createdAt: index,
      }));
      Object.assign(file, { threads });
    });
    const tool = (await getOrRestoreAgent(engine.session, MAIN_AGENT_ID))!.accessor.get(IThreadListTool);
    const list = async (args: ThreadListInput) => {
      const { content } = await tool.execute!({ args, context: { turnId: 1 } } as Parameters<NonNullable<typeof tool.execute>>[0]);
      const text = (content as { text: string }[])[0]!.text;
      expect(text.length).toBeLessThan(32_000);
      return JSON.parse(text) as {
        total: number;
        by_status: Record<string, number>;
        matching?: number;
        next_offset?: number;
        threads: { thread_id: string; status: string; works_in: string }[];
      };
    };
    const first = await list({});
    expect(first).toMatchObject({ total: 1000, by_status: { failed: 200, interrupted: 200, stopped: 200, idle: 200, done: 200 } });
    expect(first.threads.length).toBeGreaterThan(20);
    expect(first.threads.length).toBeLessThanOrEqual(50);
    expect(new Set(first.threads.map((thread) => thread.status))).toEqual(new Set(['failed']));
    expect(first.threads[0]!.works_in).toMatch(/^the main folder, shared with 799 threads: .+ and 796 more$/);

    const failed = await list({ status: ['failed'], query: 'PART 997' });
    expect(failed).toMatchObject({ total: 1000, matching: 1, threads: [{ thread_id: 'thread-997' }] });

    const found = new Set(first.threads.map((thread) => thread.thread_id));
    let offset = first.next_offset;
    while (offset !== undefined) {
      const page = await list({ offset });
      for (const thread of page.threads) found.add(thread.thread_id);
      offset = page.next_offset;
    }
    expect(found.size).toBe(1000);
  }, 120_000);

  test('asking ThreadList the same again in one turn is polling, reading on is not', async ({ open, model }) => {
    const engine = await open();
    model.script(...[0, 1, 2, 3].map((offset) => call('ThreadList', { offset })), say('Read all.'));
    await engine.prompt(MAIN_AGENT_ID, 'read');
    const read = await model.lane('main').waitForRequest(4);
    expect(read.texts('tool').join('\n')).not.toContain('Do NOT poll');
    model.script(...[0, 1, 2].map(() => call('ThreadList', {})));
    await engine.prompt(MAIN_AGENT_ID, 'poll');
    expect((await model.lane('main').waitForRequest(7)).texts('tool').at(-1)).toContain('Do NOT poll');
    await until('the coordinator is idle', async () => (await engine.loop(MAIN_AGENT_ID)).canDispatchImmediately());
    expect(model.requests('main')).toHaveLength(8);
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

  test('a forwarded message names threads as @Title, however the composer wrote the link', async ({ open, model }) => {
    const engine = await open();
    engine.lane('Routes').script(say('Built.'), say('GET /search.'));
    model.lane('main').unscripted({ reply: say('Noted.') });
    const { id } = await engine.create('Routes');
    await model.lane('main').waitForRequest(0);
    await until('the report is read', async () => (await engine.loop(MAIN_AGENT_ID)).canDispatchImmediately());
    // The links are written as `serializeMention` of app-composer writes them, the blocks as the client adds them.
    const typed = [
      `[Check the routes](kimi-code://threads/${id}) which route is the slowest?`,
      'Ask [Fix \\[auth\\] \\\\ login](kimi-code://threads/thread-检查%20%281%29-ab12) and',
      '[检查路由 (二)](kimi-code://threads/thread-2), [A %26 B %3C50%25%3E](kimi-code://threads/thread-3), [Old](mention://thread/thread-4).',
      'See [Notes](kimi-code://sessions/s-1), [docs](https://example.test/a) and [routes.ts](src/routes.ts).',
    ].join('\n');
    const added = `\n\n<referenced_threads>\n<thread id="${id}" title="Check the routes" />\n</referenced_threads>`;
    model.script(call('ForwardMessage', { to: id }));
    (await engine.loop(MAIN_AGENT_ID)).submit({
      role: 'user',
      content: [{ type: 'text', text: `${typed}${added}\n\n<referenced_plugins>x</referenced_plugins>` }],
      attributes: { promptId: 'forward', origin: { kind: 'user' } },
    });
    const received = (await engine.lane('Routes').waitForRequest(1)).userTextsSinceReply.join('\n');
    const expected = [
      '@Check the routes which route is the slowest?',
      'Ask @Fix [auth] \\ login and',
      '@检查路由 (二), @A & B <50%>, @Old.',
      'See [Notes](kimi-code://sessions/s-1), [docs](https://example.test/a) and [routes.ts](src/routes.ts).',
    ].join('\n');
    expect(received).toContain(expected);
    expect(received).not.toContain('referenced_threads');
    const forwarded = (await engine.messaging.listMessages()).find((message) => message.forwarded === true);
    expect(forwarded?.summary).toBe('@Check the routes which route is the slowest?');
    expect(forwarded?.content).toContain(expected);
    await engine.untilStatus(id, 'idle');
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

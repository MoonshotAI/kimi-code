import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { bashPathOf, deferred, slashPathOf, solidPng, startFakeMcpHttpServer, TIMEOUTS, writeMcpConfig, type TestHome } from '@moonshot-ai/testkit/fixtures';
import type { KapFrame, KapItem, KapSession, KapSocket, KapTurn, KapTurnsPage } from '@moonshot-ai/testkit/kap';
import { agent, askUserQuestion, bash, batch, call, FAKE_PROVIDER_DEFAULTS, fakeModelConfig, held, httpError, paced, PLAIN_MODEL, reply, say, streamError, think, todoList, withoutReminders, withUsage } from '@moonshot-ai/testkit/model';
import { test as base, describe, expect } from 'vitest';

import { scenarioFixtures, type ScenarioFixtures } from './support/scenario';

const test = base.extend<ScenarioFixtures>(scenarioFixtures());
const visionTest = base.extend<ScenarioFixtures>(
  scenarioFixtures({
    provider: 'openai',
    config: { models: { testkit: { provider: 'testkit', model: PLAIN_MODEL.modelName, maxContextSize: PLAIN_MODEL.maxContextSize, capabilities: ['thinking', 'image_in'] } } },
  }),
);

describe('conversation over KAP', () => {
  test('streams a reply live and persists the same turns', async ({ kap, model }) => {
    model.script(held('before-final-text', think('pondering', say(['Hel', 'lo'])), 2));
    const socket = await kap.connect();
    const session = await kap.createSession();
    await socket.subscribe(session.id);

    const prompt = await kap.prompt(session.id, 'hi');
    const hold = model.hold('before-final-text');
    await hold.reached();
    try {
      await expect.poll(() => socket.turns(session.id)[0]?.items.find(item => item.type === 'assistant_message')?.['text']).toBe('Hel');
    } finally {
      hold.release();
    }
    await kap.waitIdle(session.id);
    await socket.waitFor((frame) => frame.type === 'turn.ended' && frame['session_id'] === session.id);

    const persisted = await kap.turns(session.id);
    expect(socket.turns(session.id)).toEqual(persisted);
    expect(persisted).toHaveLength(1);
    expect(persisted[0]).toMatchObject({ status: 'ended', outcome: 'completed' });
    expect(persisted[0]?.items[0]).toMatchObject({ type: 'user_message', prompt_ids: [prompt.prompt_id] });
    expect(persisted[0]?.items.map((item) => [item.type, item['text']])).toEqual([
      ['user_message', 'hi'],
      ['reasoning', 'pondering'],
      ['assistant_message', 'Hello'],
    ]);
    expect(model.request(0)).toMatchObject({ lane: 'main', firstUserText: 'hi', metadata: { agentRole: 'main', stepReason: 'turn_start' } });
  });

  test('times the thinking without the answer that follows, also after a restart', async ({ kap, model }) => {
    model.script(paced(50, think(['Look ', 'around ', 'first.'], say(['The ', 'answer ', 'takes ', 'longer ', 'than ', 'that.']))));
    const session = await kap.createSession();
    await kap.prompt(session.id, 'hi');
    await kap.waitIdle(session.id);

    const live = await kap.turns(session.id);
    expect(live[0]?.items.map(item => item.type)).toEqual(['user_message', 'reasoning', 'assistant_message']);
    expect(live[0]?.items[1]?.['duration_ms']).toEqual(expect.any(Number));
    await kap.restart();
    expect(await kap.turns(session.id)).toEqual(live);
  });

  test('reports the provider, protocol, and model behind each step in its last item', async ({ kap, model }) => {
    model.script(bash('echo hi'), say('done'));
    const session = await kap.createSession();

    await kap.prompt(session.id, 'run it');
    await kap.waitIdle(session.id);

    const items = (await kap.turns(session.id))[0]?.items ?? [];
    const debugged = items.filter((item) => item['debug'] !== undefined).map((item) => [item.type, item['debug']]);
    expect(debugged).toEqual([
      ['tool_call', expect.objectContaining({ provider: 'testkit', protocol: 'openai', model: FAKE_PROVIDER_DEFAULTS.modelName })],
      ['assistant_message', expect.objectContaining({ provider: 'testkit', protocol: 'openai', model: FAKE_PROVIDER_DEFAULTS.modelName })],
    ]);
  });

  test('keeps streamed item ids in the persisted turn and reports the agent idle only after the turn ends', async ({ kap, model }) => {
    model.script(held('second-chunk', withUsage({ input: 10, output: 4 }, say(['hello ', 'world'])), 1));
    const socket = await kap.connect();
    const session = await kap.createSession();
    await socket.subscribe(session.id);
    expect(snapshotOf(socket, session.id)).toMatchObject({ type: 'turns', session_id: session.id, agent_id: 'main', turns: [], has_more: false });

    const { prompt_id } = await kap.prompt(session.id, 'say hello');
    await model.hold('second-chunk').reached();
    await socket.waitFor((frame) => frame.type === 'item.started' && itemOf(frame)?.type === 'assistant_message');
    model.hold('second-chunk').release();
    await kap.waitIdle(session.id);
    const turnEnd = await socket.waitFor((frame) => isMainTurnEnd(frame, session.id));

    const turns = await kap.turns(session.id);
    expect(turns).toHaveLength(1);
    const [turn] = turns;
    expect(turn).toMatchObject({ ordinal: 0, turn_number: 0, kind: 'agent', status: 'ended', outcome: 'completed', continuation: 'none' });
    expect(turnOf(turnEnd)).toMatchObject({ continuation: 'none' });
    expect(turn?.turn_id).toMatch(/^t_[0-9a-f]{12}$/);
    expect(turn).not.toHaveProperty('end_reason');
    expect(turn?.['ended_at']).toEqual(expect.any(String));
    const steps = turn?.['steps'] as ReadonlyArray<Readonly<Record<string, unknown>>> | undefined;
    expect(steps).toEqual([
      expect.objectContaining({ index: 1, outcome: 'completed', usage: expect.objectContaining({ input_other: expect.any(Number), output: 4 }) }),
    ]);
    expect(turn?.['usage']).toEqual(steps?.[0]?.['usage']);
    expect(turn?.items[0]).toMatchObject({
      type: 'user_message',
      placement: 'opener',
      prompt_ids: [prompt_id],
      origin: { kind: 'user' },
      text: 'say hello',
      attachments: [],
      skills: [],
    });
    const answer = turn?.items.find((item) => item.type === 'assistant_message');
    expect(answer).toMatchObject({ status: 'ended', outcome: 'completed', text: 'hello world' });
    const frames = socket.conversation(session.id);
    expect(frames.some((frame) => frame.type === 'item.started' && itemOf(frame)?.item_id === answer?.item_id)).toBe(true);
    expect(frames.some((frame) => frame.type === 'item.delta' && frame['item_id'] === answer?.item_id && frame['field'] === 'text')).toBe(true);
    expect(frames.filter((frame) => frame.type === 'turn.updated').map((frame) => (frame['step'] as { readonly index?: number } | undefined)?.index)).toEqual([1]);
    expect(socket.turns(session.id)).toEqual(turns);

    const running = await socket.waitFor((frame) => isMainAgentFrame(frame, session.id) && frame['status'] === 'running');
    const idle = await socket.waitFor((frame) => isMainAgentFrame(frame, session.id) && frame['status'] === 'idle', {
      after: socket.frames.indexOf(running) + 1,
    });
    expect(socket.frames.indexOf(idle)).toBeGreaterThan(socket.frames.indexOf(turnEnd));
    const agentFrames = socket.frames.filter((frame) => isMainAgentFrame(frame, session.id));
    expect(agentFrames.every((frame) => frame['compacting'] === false)).toBe(true);
    for (const field of ['turn_number', 'prompt_id', 'retry']) {
      expect(agentFrames.filter((frame) => field in frame)).toEqual([]);
    }
  });

  test('shows a client that subscribes mid-turn the running turn and a running agent', async ({ kap, model }) => {
    model.script(held('slow-answer', say('slow answer')));
    const session = await kap.createSession();
    await kap.prompt(session.id, 'take your time');
    await model.hold('slow-answer').reached();

    const socket = await kap.connect();
    await socket.subscribe(session.id);
    expect(snapshotOf(socket, session.id)?.['turns']).toEqual([expect.objectContaining({ status: 'running', turn_number: 0 })]);
    expect(await socket.waitFor((frame) => isMainAgentFrame(frame, session.id))).toMatchObject({ status: 'running' });
    model.hold('slow-answer').release();
    await kap.waitIdle(session.id);

    await socket.waitFor((frame) => isMainAgentFrame(frame, session.id) && frame['status'] === 'idle');
    await socket.waitFor((frame) => isMainTurnEnd(frame, session.id));
    expect(socket.turns(session.id)).toEqual(await kap.turns(session.id));
  });

  test('gives a client that subscribes after a turn the same turns page as REST', async ({ kap, model }) => {
    model.script(bash('echo after-turn'), say('done'));
    const session = await kap.createSession();
    await kap.prompt(session.id, 'run it');
    await kap.waitIdle(session.id);

    const page = await kap.rest.get<KapTurnsPage>(`/api/v1/sessions/${session.id}/agents/main/turns`);
    const socket = await kap.connect();
    await socket.subscribe(session.id);
    const snapshot = snapshotOf(socket, session.id);
    expect(snapshot?.['turns']).toEqual(page.turns);
    expect(snapshot?.['has_more']).toBe(page.has_more);
    expect(page.turns.flatMap((turn) => turn.items).filter((item) => item.type === 'tool_call' && item['name'] === 'Bash')).toEqual([
      expect.objectContaining({ item_id: model.callId(0, 0), status: 'ended' }),
    ]);
  });

  test('runs a tool call and sends its result back to the model', async ({ kap, model }) => {
    model.script(bash('echo testkit-ok'), say('done'));
    const session = await kap.createSession();

    await kap.prompt(session.id, 'run it');
    await kap.waitIdle(session.id);

    const followUp = model.request(1);
    expect(followUp.metadata).toMatchObject({ stepReason: 'tool_results' });
    expect(followUp.view.messages.find((message) => message.role === 'tool')).toMatchObject({
      callId: model.callId(0, 0),
      text: expect.stringMatching(/^Wall time: \d+\.\d{3} seconds\ntestkit-ok\n$/),
    });
    const [turn] = await kap.turns(session.id);
    expect(turn?.items.find((item) => item.type === 'tool_call')).toMatchObject({
      item_id: model.callId(0, 0),
      name: 'Bash',
      outcome: 'completed',
      output: 'testkit-ok\n',
    });
  });

  test('returns invalid tool arguments as a failed tool result and continues with cache prefix intact', async ({ kap, model }) => {
    model.script(
      withUsage({ input: 2, output: 1 }, call('Bash', {}, { rawArguments: '{"command":', text: 'I will call Bash' })),
      withUsage({ input: 4, output: 3 }, bash('echo testkit-ok')),
      withUsage({ input: 6, output: 2 }, say('done')),
    );
    const session = await kap.createSession();

    await kap.prompt(session.id, 'run it');
    await kap.waitIdle(session.id);

    expect(model.requests('main')).toHaveLength(3);
    expect(model.request(1).view.system).not.toContain('not executed');
    const secondRequestMessages = JSON.stringify(model.request(1).view.messages);
    expect(secondRequestMessages).toContain('Invalid args for tool');
    expect(secondRequestMessages).toContain('Received arguments:');
    const [turn] = await kap.turns(session.id);
    expect(turn).toMatchObject({ status: 'ended', outcome: 'completed' });
    const toolCalls = turn?.items.filter((item) => item.type === 'tool_call') ?? [];
    expect(toolCalls).toHaveLength(2);
    expect(toolCalls[0]).toMatchObject({
      name: 'Bash',
      outcome: 'failed',
      error: expect.stringContaining('Invalid args for tool "Bash"'),
    });
    expect(toolCalls[0]?.['error']).toContain('Received arguments:\n{"command":');
    expect(toolCalls[1]).toMatchObject({ name: 'Bash', outcome: 'completed', output: 'testkit-ok\n' });
    const assistantText = turn?.items
      .filter((item) => item.type === 'assistant_message')
      .map((item) => item['text'])
      .join('') ?? '';
    expect(assistantText).toContain('I will call Bash');
    expect(assistantText).toContain('done');
    const steps = (turn?.['steps'] ?? []) as readonly { usage?: Record<string, unknown> }[];
    const usages = steps.flatMap((step) => step.usage === undefined ? [] : [step.usage]);
    expect(usages).toMatchObject([
      { input_other: 2, output: 1 },
      { input_other: 4, output: 3 },
      { input_other: 6, output: 2 },
    ]);
  });

  test('runs the lazily created main agent of a session started in a repository subdirectory in that directory', async ({ kap, model }) => {
    const repository = join(kap.home.workspace, 'app');
    const subdirectory = join(repository, 'src');
    await mkdir(join(repository, '.git'), { recursive: true });
    await writeFile(join(repository, '.git', 'HEAD'), 'ref: refs/heads/main\n');
    await mkdir(subdirectory);
    model.script(bash('pwd -P'), say('done'));
    const atRoot = await kap.createSession({ cwd: repository });
    const pinned = await kap.createSession({ cwd: subdirectory });

    await kap.prompt(pinned.id, 'where am I');
    await kap.waitIdle(pinned.id);

    expect(pinned.workspace_id).toBe(atRoot.workspace_id);
    const tool = model.request(1).view.messages.find((message) => message.role === 'tool');
    expect(tool?.callId).toBe(model.callId(0, 0));
    expect(tool?.text.replace(/^Wall time: \d+\.\d{3} seconds\n/, '')).toBe(`${bashPathOf(await realpath(subdirectory))}\n`);
  });

  test('waits for approval in manual mode, shows it on the tool item and the session, and runs the tool once approved', async ({ kap, model }) => {
    model.script(bash('printf approved-run'), say('done'));
    const socket = await kap.connect();
    const session = await kap.createSession();
    await socket.subscribe(session.id);

    await kap.prompt(session.id, 'run it', { permissionMode: 'manual' });
    const interaction = await kap.waitForInteraction(session.id);
    const callId = model.callId(0, 0);
    expect(interaction).toMatchObject({ kind: 'approval', tool_call_id: callId, request: { tool_name: 'Bash' } });
    expect(model.requests()).toHaveLength(1);
    await socket.waitFor((frame) => frame.type === 'item.started' && itemOf(frame)?.item_id === callId);
    await socket.waitFor((frame) => frame.type === 'session' && sessionOf(frame)?.id === session.id && sessionOf(frame)?.pending_interaction === 'approval');

    await kap.answer(session.id, interaction.interaction_id, { kind: 'approval', decision: 'approved' });
    await kap.waitIdle(session.id);
    expect(model.request(1).view.messages.at(-1)).toMatchObject({
      role: 'tool',
      text: expect.stringMatching(/^Wall time: \d+\.\d{3} seconds\napproved-run$/),
    });

    const turns = await kap.turns(session.id);
    const tool = turns.flatMap((turn) => turn.items).find((item) => item.type === 'tool_call' && item['name'] === 'Bash');
    expect(tool).toMatchObject({
      item_id: callId,
      status: 'ended',
      outcome: 'completed',
      input: { command: 'printf approved-run' },
      interaction_id: interaction.interaction_id,
    });
    expect(tool).not.toHaveProperty('stage');
    expect(String(tool?.['output'])).toContain('approved-run');
    await socket.waitFor((frame) => isMainTurnEnd(frame, session.id));
    const toolFrames = socket.conversation(session.id).filter((frame) => itemOf(frame)?.item_id === callId || frame['item_id'] === callId);
    expect(toolFrames[0]).toMatchObject({ type: 'item.started', item: { stage: 'input', name: 'Bash' } });
    expect(toolFrames).toContainEqual(
      expect.objectContaining({
        type: 'item.updated',
        set: expect.objectContaining({ stage: 'awaiting_approval', interaction_id: interaction.interaction_id }),
      }),
    );
    expect(toolFrames.filter((frame) => frame.type === 'item.ended')).toHaveLength(1);
    expect(socket.turns(session.id)).toEqual(turns);
  });

  test('asks to approve each of two commands from one reply and runs each once after its approval', async ({ kap, model }) => {
    model.script(batch(bash("printf 'one\\n'"), bash("printf 'two\\n'")), say('both ran'));
    const socket = await kap.connect();
    const session = await kap.createSession();
    await socket.subscribe(session.id);

    await kap.prompt(session.id, 'run both', { permissionMode: 'manual' });
    const asked: unknown[] = [];
    await kap.waitIdle(session.id, {
      onInteraction: async (interaction) => {
        asked.push(interaction.tool_call_id);
        await kap.answer(session.id, interaction.interaction_id, { kind: 'approval', decision: 'approved' });
      },
    });

    expect(asked).toEqual([model.callId(0, 0), model.callId(0, 1)]);
    expect(model.requests('main')).toHaveLength(2);
    expect(model.request(1).view.messages.filter((message) => message.role === 'tool').map((message) => message.callId)).toEqual(asked);
    const [turn] = await kap.turns(session.id);
    expect(turn?.items.filter((item) => item.type === 'tool_call').map((item) => [item.item_id, item['outcome'], item['output']])).toEqual([
      [model.callId(0, 0), 'completed', 'one\n'],
      [model.callId(0, 1), 'completed', 'two\n'],
    ]);
  });

  test('tells the model when the user rejects a tool call', async ({ kap, model }) => {
    model.script(bash('printf never'), say('understood'));
    const session = await kap.createSession();

    await kap.prompt(session.id, 'run it', { permissionMode: 'manual' });
    const answered: string[] = [];
    await kap.waitIdle(session.id, {
      onInteraction: async (interaction) => {
        answered.push(interaction.kind);
        await kap.answer(session.id, interaction.interaction_id, { kind: 'approval', decision: 'rejected', feedback: 'not now' });
      },
    });

    expect(answered).toEqual(['approval']);
    const result = model.request(1).view.messages.at(-1);
    expect(result?.role).toBe('tool');
    expect(result?.text).not.toContain('never\n');
    expect(result?.text).toContain('not now');
  });

  test('queues a prompt sent while the model is still replying and runs it as its own turn', async ({ kap, model }) => {
    model.script(held('first-reply', say('first answer')), say('second answer'));
    const socket = await kap.connect();
    const session = await kap.createSession();
    await socket.subscribe(session.id);

    const first = await kap.prompt(session.id, 'one');
    await model.hold('first-reply').reached();
    const queued = await kap.prompt(session.id, 'two');
    expect(queued.status).toBe('queued');
    model.hold('first-reply').release();
    await kap.waitIdle(session.id);
    await socket.waitFor((frame) => isMainTurnEnd(frame, session.id) && turnOf(frame)?.['continuation'] === 'none');

    expect(model.request(1)).toMatchObject({ firstUserText: 'one', userTextsSinceReply: ['two'] });
    const turns = await kap.turns(session.id);
    expect(turns.map((turn) => turn['continuation'])).toEqual(['turn', 'none']);
    expect(
      socket.conversation(session.id)
        .filter((frame) => isMainTurnEnd(frame, session.id))
        .map((frame) => turnOf(frame)?.['continuation']),
    ).toEqual(['turn', 'none']);
    expect(turns.map((turn) => turn.items.filter((item) => item.type === 'assistant_message').map((item) => item['text']))).toEqual([
      ['first answer'],
      ['second answer'],
    ]);
    expect(turns.map((turn) => [turn['status'], turn.items[0]?.['prompt_ids']])).toEqual([
      ['ended', [first.prompt_id]],
      ['ended', [queued.prompt_id]],
    ]);
  });

  test('reports the interruption on the first wait after cancelling an in-flight request and has nothing to cancel once idle', async ({ kap, model }) => {
    model.script(held('slow', say('never sent')));
    const socket = await kap.connect();
    const session = await kap.createSession();
    expect(session).toMatchObject({ cwd: slashPathOf(kap.home.workspace), activity: 'idle' });
    await socket.subscribe(session.id);

    await kap.prompt(session.id, 'wait for it');
    await model.hold('slow').reached();
    const started = await socket.waitFor((frame) => frame.type === 'turn.started' && frame['session_id'] === session.id);
    const turnId = turnOf(started)?.turn_id;
    await expect(kap.cancel(session.id)).resolves.toEqual({ cancelled: true });
    const firstWait = await kap.wait(session.id, TIMEOUTS.wait);
    const idle = await kap.waitIdle(session.id);

    expect(firstWait).toMatchObject({
      timed_out: false,
      pending_interactions: [],
      session: { id: session.id, activity: 'idle', last_turn_outcome: 'interrupted' },
    });
    expect(idle.last_turn_outcome).toBe('interrupted');
    await expect.poll(() => model.request(0).state).toBe('aborted');
    await socket.waitFor((frame) => isMainTurnEnd(frame, session.id) && turnOf(frame)?.turn_id === turnId);
    expect(socket.turns(session.id).find((turn) => turn.turn_id === turnId)).toMatchObject({
      status: 'ended',
      outcome: 'interrupted',
      end_reason: 'user_cancelled',
    });
    await expect(kap.cancel(session.id)).resolves.toEqual({ cancelled: false });
    expect(await kap.session(session.id)).toMatchObject({ activity: 'idle', last_turn_outcome: 'interrupted' });
  });

  test('leaves no running item in a turn stopped while its reply was streaming', async ({ kap, model }) => {
    model.script(held('mid-reply', think('pondering', say(['partial ', 'answer'])), 2));
    const socket = await kap.connect();
    const session = await kap.createSession();
    await socket.subscribe(session.id);

    await kap.prompt(session.id, 'explain slowly');
    await model.hold('mid-reply').reached();
    await socket.waitFor((frame) => frame.type === 'item.started' && itemOf(frame)?.type === 'assistant_message');
    await expect(kap.cancel(session.id)).resolves.toEqual({ cancelled: true });
    await expect.poll(() => model.request(0).state).toBe('aborted');
    await kap.waitIdle(session.id);
    await socket.waitFor((frame) => isMainTurnEnd(frame, session.id));

    const turns = await kap.turns(session.id);
    expect(turns[0]).toMatchObject({ status: 'ended', outcome: 'interrupted' });
    expect(turns[0]?.items.filter((item) => item['status'] === 'running')).toEqual([]);
    expect(socket.turns(session.id)).toEqual(turns);
  });

  test('keeps what a command printed before the user stopped it on its interrupted tool item, also after a restart', async ({ kap, model }) => {
    model.script(bash(`${printLine('partial output')}; sleep 30`));
    const socket = await kap.connect();
    const session = await kap.createSession();
    await socket.subscribe(session.id);
    const callId = model.callId(0, 0);
    const liveOutput = () => {
      const output = socket.turns(session.id)[0]?.items.find((item) => item.item_id === callId)?.['output'];
      return typeof output === 'string' ? output : '';
    };
    const stoppedCommand = async () => (await kap.turns(session.id)).flatMap((turn) => turn.items).find((item) => item.item_id === callId);

    await kap.prompt(session.id, 'run a long command');
    await socket.waitFor(() => liveOutput().includes('partial output'));
    await expect(kap.cancel(session.id)).resolves.toEqual({ cancelled: true });
    expect((await kap.waitIdle(session.id)).last_turn_outcome).toBe('interrupted');

    const interrupted = { status: 'ended', outcome: 'interrupted', error: expect.stringContaining('partial output') };
    expect(await stoppedCommand()).toMatchObject(interrupted);
    await kap.restart();
    expect(await stoppedCommand()).toMatchObject(interrupted);
  });

  test.for([
    ['an approval', () => bash('echo later > later.txt')],
    ['an answer to its question', () => askUserQuestion({ questions: [{ question: 'Which colour?', header: 'Colour', options: [{ label: 'Blue' }, { label: 'Green' }] }] })],
    ['its subagent', () => agent({ prompt: 'look around', description: 'look' })],
  ] as const)('shows a tool that was stopped while it waited for %s as stopped, not failed, also after a restart', async ([waitedFor, waitingTool], { kap, model }) => {
    model.script(waitingTool());
    model.lane('subagent').unscripted({ reply: held('subagent', say('never said')) });
    const session = await kap.createSession();
    const stoppedTool = async () => (await kap.turns(session.id))[0]?.items.find((item) => item.item_id === model.callId(0, 0));

    await kap.prompt(session.id, 'start', { permissionMode: 'manual' });
    await (waitedFor === 'its subagent' ? model.hold('subagent').reached() : kap.waitForInteraction(session.id));
    await expect(kap.cancel(session.id)).resolves.toEqual({ cancelled: true });
    await kap.waitIdle(session.id);

    expect(await stoppedTool()).toMatchObject({ status: 'ended', outcome: 'interrupted' });
    await kap.restart();
    expect(await stoppedTool()).toMatchObject({ status: 'ended', outcome: 'interrupted' });
  });

  const denialReason = 'This file is private.';
  const permissionTest = base.extend<ScenarioFixtures>(scenarioFixtures({
    config: {
      extra: {
        permission: {
          rules: [
            { decision: 'ask', pattern: 'Bash(git status)' },
            { decision: 'deny', pattern: 'Read(private.txt)', reason: denialReason },
          ],
        },
      },
    },
  }));

  permissionTest('keeps a denied read distinct from a parallel command stopped at approval after a restart', async ({ kap, model }) => {
    model.script(batch(bash('git status'), call('Read', { path: 'private.txt' })));
    const session = await kap.createSession();
    const tools = async () => (await kap.turns(session.id)).flatMap(turn => turn.items.filter(item => item.type === 'tool_call'));
    const denied = { name: 'Read', status: 'ended', outcome: 'failed', error: expect.stringContaining(denialReason) };

    await kap.prompt(session.id, 'Check the repository and read private.txt.', { permissionMode: 'manual' });
    try {
      expect(await kap.waitForInteraction(session.id)).toMatchObject({ kind: 'approval', tool_call_id: model.callId(0, 0) });
      await expect.poll(tools, { timeout: TIMEOUTS.wait }).toMatchObject([{ name: 'Bash', status: 'running' }, denied]);
    } finally {
      await kap.cancel(session.id);
    }
    expect((await kap.waitIdle(session.id)).last_turn_outcome).toBe('interrupted');

    const ended = [{ name: 'Bash', status: 'ended', outcome: 'interrupted' }, denied];
    expect(await tools()).toMatchObject(ended);
    await kap.restart();
    expect(await tools()).toMatchObject(ended);
  });

  test('keeps a background command running on cancel until the client also asks to stop background work, then tells the model it was stopped', async ({ kap, model }) => {
    model.script(bash({ command: 'sleep 10', description: 'long sleep', run_in_background: true }), say('started it'), say('noted the stop'));
    const socket = await kap.connect();
    const session = await kap.createSession();
    await socket.subscribe(session.id);

    await kap.prompt(session.id, 'start a long command in the background');
    const task = await socket.waitFor((frame) => frame.type === 'task' && frame['status'] === 'running' && frame['detached'] === true);
    await socket.waitFor((frame) => isMainTurnEnd(frame, session.id));
    const lastTaskFrame = () => socket.frames.filter((frame) => frame.type === 'task' && frame['task_id'] === task['task_id']).at(-1);

    await expect(kap.cancel(session.id)).resolves.toEqual({ cancelled: false });
    expect(lastTaskFrame()?.['status']).toBe('running');
    expect(await kap.session(session.id)).toMatchObject({ activity: 'background' });
    const beforeStop = socket.mark();
    await expect(kap.cancel(session.id, { includeBackground: true })).resolves.toEqual({ cancelled: true });
    await socket.waitFor((frame) => frame.type === 'task' && frame['task_id'] === task['task_id'] && frame['status'] === 'ended');
    expect(lastTaskFrame()?.['outcome']).toBe('killed');
    await socket.waitFor((frame) => isMainTurnEnd(frame, session.id), { after: beforeStop });
    const [, notified] = await kap.turns(session.id);
    expect(notified?.items.map((item) => item.type)).toEqual(['notification', 'reasoning', 'assistant_message']);
    expect(notified?.items[0]).toMatchObject({
      type: 'notification',
      notification_type: 'task.killed',
      source: { kind: 'background_task', id: task['task_id'] },
      task_id: task['task_id'],
    });
  });

  test('moves a running command to the background on request, keeps its tool item at the hand-off and points the completion notice at a file with its whole output', async ({ kap, model }) => {
    const stepOne = `step-one ${'x'.repeat(3_000)}`;
    model.script(bash({ command: [printLine(stepOne), 'until [ -e finish.go ]; do sleep 0.05; done', printLine('step-two')].join('; '), description: 'long job' }), say('moved it'), say('it finished'));
    const socket = await kap.connect();
    const session = await kap.createSession();
    await socket.subscribe(session.id);
    const callId = model.callId(0, 0);
    const commandItem = (turns: readonly KapTurn[]) => turns.flatMap((turn) => turn.items).find((item) => item.item_id === callId);
    const commandOutput = (turns: readonly KapTurn[]) => {
      const output = commandItem(turns)?.['output'];
      return typeof output === 'string' ? output : '';
    };

    await kap.prompt(session.id, 'run the long job');
    const task = await socket.waitFor((frame) => frame.type === 'task' && frame['kind'] === 'shell' && frame['status'] === 'running' && frame['detached'] === false);
    const taskId = String(task['task_id']);
    await socket.waitFor(() => commandOutput(socket.turns(session.id)).includes('step-one'));
    await expect(socket.command({ type: 'task.background', session_id: session.id, agent_id: 'main', task_id: taskId })).resolves.toMatchObject({
      code: 0,
      task: { task_id: taskId, status: 'running', detached: true },
    });
    await socket.waitFor((frame) => isMainTurnEnd(frame, session.id));

    const beforeFinish = socket.mark();
    await writeFile(join(kap.home.workspace, 'finish.go'), '');
    await socket.waitFor((frame) => frame.type === 'task' && frame['task_id'] === taskId && frame['outcome'] === 'completed', { after: beforeFinish });
    await socket.waitFor((frame) => isMainTurnEnd(frame, session.id), { after: beforeFinish });

    expect(model.requests()).toHaveLength(3);
    const notice = model.request(2).userTextsSinceReply.join('\n');
    expect(notice).toContain(`source_id="${taskId}"`);
    expect(notice).toContain('type="task.completed"');
    const outputFile = /<output-file path="([^"]+)"/.exec(notice)?.[1] ?? '';
    expect(outputFile).not.toBe('');
    expect(await readFile(outputFile, 'utf8')).toBe(`${stepOne}\nstep-two\n`);
    const handedOff = commandOutput(await kap.turns(session.id));
    expect(commandItem(await kap.turns(session.id))).toMatchObject({ status: 'ended', outcome: 'completed' });
    expect(handedOff).toContain('step-one');
    expect(handedOff).not.toContain('step-two');
    await kap.restart();
    expect(commandOutput(await kap.turns(session.id))).toBe(handedOff);
  });

  test('streams background task output to task.watch by byte offset, resumes from since_offset and replays it once the task ended', async ({ kap, model }) => {
    const ready = '  VITE ready\n';
    const local = '  ➜  Local: http://localhost:5173/\n';
    const hmr = '4:42:10 PM [vite] hmr update /src/App.vue\n';
    const waitForFile = (name: string) => `until [ -e ${name} ]; do sleep 0.05; done`;
    model.script(
      bash({
        command: [printLine(ready), waitForFile('local.go'), printLine(local), waitForFile('hmr.go'), printLine(hmr), 'sleep 30'].join('; '),
        description: 'npm run dev',
        run_in_background: true,
      }),
      say('dev server started'),
      say('noted the stop'),
    );
    const socket = await kap.connect();
    const session = await kap.createSession();
    await socket.subscribe(session.id);
    const watch = (watcher: KapSocket, agentId: string, taskId: string, sinceOffset?: number) =>
      watcher.command({ type: 'task.watch', session_id: session.id, agent_id: agentId, task_id: taskId, ...(sinceOffset === undefined ? {} : { since_offset: sinceOffset }) });
    const nextOutput = (watcher: KapSocket, taskId: string, after: number) =>
      watcher.waitFor((frame) => isTaskOutput(frame, taskId) && frame['text'] !== '', { after });
    const outputsBefore = (watcher: KapSocket, taskId: string, after: number, offset: number) =>
      watcher.frames.slice(after).filter((frame) => isTaskOutput(frame, taskId) && Number(frame['offset']) < offset);

    await kap.prompt(session.id, 'start the dev server');
    const task = await socket.waitFor((frame) => frame.type === 'task' && frame['agent_id'] === 'main' && frame['status'] === 'running' && frame['detached'] === true);
    await socket.waitFor((frame) => isMainTurnEnd(frame, session.id));
    const taskId = String(task['task_id']);

    const first = await kap.connect();
    let after = first.mark();
    await watch(first, 'main', taskId);
    expect(await nextOutput(first, taskId, after)).toMatchObject({ session_id: session.id, agent_id: 'main', task_id: taskId, offset: 0, text: ready });
    after = first.mark();
    await writeFile(join(kap.home.workspace, 'local.go'), '');
    expect(await nextOutput(first, taskId, after)).toMatchObject({ offset: Buffer.byteLength(ready), text: local });
    await first.close();

    await writeFile(join(kap.home.workspace, 'hmr.go'), '');
    const since = Buffer.byteLength(ready) + Buffer.byteLength(local);
    const second = await kap.connect();
    after = second.mark();
    await watch(second, 'main', taskId, since);
    expect(await nextOutput(second, taskId, after)).toMatchObject({ offset: since, text: hmr });
    expect(outputsBefore(second, taskId, after, since)).toEqual([]);
    await expect(watch(second, 'main', 'bash-00000000')).rejects.toMatchObject({ response: { code: 40406 } });
    await second.close();

    const beforeStop = socket.mark();
    await expect(kap.cancel(session.id, { includeBackground: true })).resolves.toEqual({ cancelled: true });
    await socket.waitFor((frame) => frame.type === 'task' && frame['task_id'] === taskId && frame['status'] === 'ended');
    const third = await kap.connect();
    after = third.mark();
    expect(await watch(third, 'main', taskId)).toMatchObject({
      code: 0,
      task: { task_id: taskId, kind: 'shell', status: 'ended', outcome: 'killed', description: 'npm run dev' },
    });
    expect(await nextOutput(third, taskId, after)).toMatchObject({ offset: 0, text: `${ready}${local}${hmr}` });
    await third.close();
    await socket.waitFor((frame) => isMainTurnEnd(frame, session.id), { after: beforeStop });
  });

  test('lets task.watch read a task only through the agent that owns it', async ({ kap, model }) => {
    const testRun = ' RUN  v3.2.4\n';
    model.script(agent({ prompt: 'run the tests in watch mode', description: 'tests' }), say('tests are running'));
    model.lane('subagent').script(
      bash({ command: `${printLine(testRun)}; sleep 30`, description: 'pnpm test --watch', run_in_background: true }),
      held('child-reply', say('watching')),
      say('the test run was stopped'),
    );
    const socket = await kap.connect();
    const session = await kap.createSession();
    await socket.subscribe(session.id);

    await kap.prompt(session.id, 'run the tests in the background');
    await model.hold('child-reply').reached();
    const delegation = (await kap.turns(session.id)).flatMap((turn) => turn.items).find((item) => item.type === 'tool_call' && item['name'] === 'Agent');
    const childId = childAgentIdOf(delegation);
    await socket.subscribe(session.id, { agentIds: [childId] });
    const childTasks = (await socket.waitFor((frame) => frame.type === 'task.list' && frame['agent_id'] === childId))['tasks'] as readonly { readonly task_id: string; readonly status: string }[];
    expect(childTasks).toEqual([expect.objectContaining({ status: 'running' })]);
    const childTaskId = childTasks[0]!.task_id;

    const watcher = await kap.connect();
    const watch = (agentId: string) => watcher.command({ type: 'task.watch', session_id: session.id, agent_id: agentId, task_id: childTaskId });
    await expect(watch('main')).rejects.toMatchObject({ response: { code: 40406 } });
    const after = watcher.mark();
    await watch(childId);
    expect(await watcher.waitFor((frame) => isTaskOutput(frame, childTaskId) && frame['text'] !== '', { after })).toMatchObject({
      session_id: session.id,
      agent_id: childId,
      task_id: childTaskId,
      offset: 0,
      text: testRun,
    });
    await watcher.close();

    model.hold('child-reply').release();
    await socket.waitFor((frame) => frame.type === 'turn.ended' && frame['session_id'] === session.id && frame['agent_id'] === childId);
    await expect(kap.cancel(session.id, { agentId: childId, includeBackground: true })).resolves.toEqual({ cancelled: true });
    await socket.waitFor((frame) => isMainTurnEnd(frame, session.id));
  });

  test('cancels a request while its script is preparing a reply and starts the next turn', async ({ kap, model }) => {
    const entered = deferred<AbortSignal>();
    model.script(async (_request, { signal }) => {
      entered.resolve(signal);
      await once(signal, 'abort');
      return say('late reply');
    }, say('next answer'));
    const session = await kap.createSession();
    await kap.prompt(session.id, 'wait');
    const signal = await entered.promise;
    expect(signal).toBeInstanceOf(AbortSignal);
    const aborted = once(signal, 'abort');
    await expect(kap.cancel(session.id)).resolves.toEqual({ cancelled: true });
    await aborted;
    expect((await kap.waitIdle(session.id)).last_turn_outcome).toBe('interrupted');
    await expect.poll(() => model.request(0).state).toBe('aborted');
    expect(model.request(0).step).toBeNull();

    await kap.prompt(session.id, 'continue');
    await kap.waitIdle(session.id);
    const [interrupted, next] = await kap.turns(session.id);
    expect(interrupted?.items.filter((item) => item.type === 'assistant_message')).toEqual([]);
    expect(next?.items.at(-1)).toMatchObject({ type: 'assistant_message', text: 'next answer' });
  });

  test('steering after a visible chunk aborts the active model stream', async ({ kap, model }) => {
    const entered = deferred<AbortSignal>();
    model.script((_request, { signal }) => {
      entered.resolve(signal);
      return held('after-text', say(['partial answer', 'discarded text']), 1);
    }, say('answer after steering'));
    const session = await kap.createSession();
    const socket = await kap.connect();
    await socket.subscribe(session.id);
    await kap.prompt(session.id, 'initial prompt');
    await model.hold('after-text').reached();
    await socket.waitFor((frame) => frame.type === 'item.started' && (frame['item'] as KapItem).type === 'assistant_message');
    const aborted = once(await entered.promise, 'abort');
    await kap.steer(session.id, 'change direction');
    await aborted;
    await kap.waitIdle(session.id);

    expect(model.requests('main').map((request) => request.state)).toEqual(['aborted', 'finished']);
    const turns = await kap.turns(session.id);
    const answers = turns.flatMap((turn) => turn.items.filter((item) => item.type === 'assistant_message').map((item) => item['text']));
    expect(answers).toContain('answer after steering');
    expect(answers.join('')).not.toContain('discarded text');
  });

  test('undoes a steered turn on REST and WebSocket and gives the resent prompt the same ordinal', async ({ kap, model }) => {
    model.script(held('original-answer', say('answer before steer')), say('answer after steer'), say('answer after steer'));
    const session = await kap.createSession();
    await kap.prompt(session.id, 'original request');
    await model.hold('original-answer').reached();
    const socket = await kap.connect();
    await socket.subscribe(session.id);

    const steer = await kap.prompt(session.id, 'steered request');
    await kap.rest.post(`/api/v1/sessions/${session.id}/prompts:steer`, { prompt_ids: [steer.prompt_id] });
    await kap.waitIdle(session.id);
    const before = await kap.turns(session.id);
    expect(before).toHaveLength(2);
    expect(JSON.stringify(before[1])).toContain('answer after steer');
    const steered = before[1]?.items.find((item) => item.type === 'user_message' && item['placement'] === 'opener');
    expect(steered?.['prompt_ids']).toContain(steer.prompt_id);
    const turnIds = before.map((turn) => turn.turn_id);
    await socket.waitFor((frame) => isMainTurnEnd(frame, session.id) && turnOf(frame)?.turn_id === turnIds[1]);
    expect(socket.turns(session.id)).toEqual(before);

    const snapshots = socket.conversation(session.id).filter((frame) => frame.type === 'turns').length;
    model.expectCacheBreak('undo rewrites the history', { at: 'history' });
    expect((await kap.undo(session.id, before[0]!.turn_id)).removed_turn_ids).toEqual(turnIds);
    expect(await kap.turns(session.id)).toEqual([]);
    const removed = await socket.waitFor((frame) => frame.type === 'turns.removed' && frame['session_id'] === session.id);
    expect(removed['turn_ids']).toEqual(turnIds);
    expect(socket.conversation(session.id).filter((frame) => frame.type === 'turns')).toHaveLength(snapshots);
    expect(socket.turns(session.id)).toEqual([]);
    const reconnected = await kap.connect();
    await reconnected.subscribe(session.id);
    expect(snapshotOf(reconnected, session.id)?.['turns']).toEqual([]);
    await reconnected.close();

    await kap.prompt(session.id, 'steered request');
    await kap.waitIdle(session.id);
    const resent = await kap.turns(session.id);
    expect(resent.map((turn) => turn.items[0]?.['text'])).toEqual(['steered request']);
    expect(resent[0]?.ordinal).toBe(before[0]?.ordinal);
    expect(resent[0]?.turn_id).not.toBe(before[0]?.turn_id);
    await socket.waitFor((frame) => isMainTurnEnd(frame, session.id) && turnOf(frame)?.turn_id === resent[0]?.turn_id);
    expect(socket.turns(session.id)).toEqual(resent);

    await kap.restart();
    expect(await kap.turns(session.id)).toEqual(resent);
    await kap.undo(session.id, resent[0]!.turn_id);
    expect(await kap.turns(session.id)).toEqual([]);
  });

  test('retries a retryable model error and shows the retry on the turn', async ({ kap, model }) => {
    model.script(httpError(503, { message: 'testkit overload' }), say('recovered'));
    const socket = await kap.connect();
    const session = await kap.createSession();
    await socket.subscribe(session.id);

    const turnStart = socket.mark();
    await kap.prompt(session.id, 'hello');
    await kap.waitIdle(session.id);
    await socket.waitFor((frame) => isMainTurnEnd(frame, session.id), { after: turnStart });

    expect(model.requests('main')).toHaveLength(2);
    const retries = socket.frames.filter((frame) => frame.type === 'turn.updated' && frame['retry'] !== undefined);
    expect(retries.length).toBeGreaterThan(0);
    const [turn] = await kap.turns(session.id);
    expect(turn).toMatchObject({ outcome: 'completed' });
    expect(turn).not.toHaveProperty('retry');
    expect(turn?.items.at(-1)).toMatchObject({ type: 'assistant_message', text: 'recovered' });
  });

  test('keeps live step ids unified with wire step.begin across 429, 503 and 400 recovery retries without synthetic error closures', async ({ kap, model }) => {
    model.script(
      streamError(say('partial-429'), { status: 429, message: 'temporary upstream busy', retryAfterMs: 1 }),
      say('recovered from 429'),
      httpError(503, { message: 'temporary upstream unavailable', retryAfterMs: 1 }),
      say('recovered from 503'),
      bash(printLine('before-structure-error'), { id: 'call_before_structure' }),
      httpError(400, { message: 'text content blocks must be non-empty' }),
      say('recovered from 400 structure'),
    );
    const socket = await kap.connect();
    const session = await kap.createSession();
    await socket.subscribe(session.id);

    const runRetryTurn = async (text: string) => {
      const mark = socket.mark();
      await kap.prompt(session.id, text);
      expect((await kap.waitIdle(session.id)).last_turn_outcome).toBe('completed');
      await socket.waitFor((frame) => isMainTurnEnd(frame, session.id), { after: mark });
      const frames = socket.frames.slice(mark);
      const failedStepUpdates = frames.filter((frame) => {
        const step = frame['step'] as { readonly outcome?: string; readonly status?: string } | undefined;
        return frame.type === 'turn.updated' && (step?.outcome === 'failed' || step?.status === 'failed');
      }).length;
      const removed = frames.findIndex((frame) => frame.type === 'item.removed');
      const retry = frames.findIndex((frame) => frame.type === 'turn.updated' && frame['retry'] !== undefined);
      const restarted = frames.findIndex((frame, i) => i > removed && frame.type === 'item.started' && itemOf(frame)?.type === 'assistant_message');
      return { failedStepUpdates, removed, retry, restarted };
    };

    const turn429 = await runRetryTurn('trigger 429');
    expect(turn429.failedStepUpdates).toBe(0);
    expect(turn429.removed).toBeGreaterThanOrEqual(0);
    expect(turn429.retry).toBeGreaterThan(turn429.removed);
    expect(turn429.restarted).toBeGreaterThan(turn429.retry);

    const turn503 = await runRetryTurn('trigger 503');
    expect(turn503.failedStepUpdates).toBe(0);
    expect(turn503.removed).toBe(-1);
    expect(turn503.retry).toBeGreaterThanOrEqual(0);
    expect(turn503.restarted).toBeGreaterThan(turn503.retry);

    const turn400 = await runRetryTurn('trigger 400 structure');
    expect(turn400.failedStepUpdates).toBe(0);
    expect(turn400.retry).toBe(-1);
    expect(model.requests('main')).toHaveLength(7);

    const wire = await readMainWireRecords(kap.home, session.id);
    const loopEvents = wire
      .filter((record) => record['type'] === 'context.append_loop_event')
      .map((record) => record['event'] as Record<string, unknown>);
    const begins = loopEvents.filter((event) => event['type'] === 'step.begin');
    const ends = loopEvents.filter((event) => event['type'] === 'step.end');
    expect(begins).toHaveLength(4);
    expect(ends).toHaveLength(4);
    expect(ends.filter((event) => event['finishReason'] === 'error')).toEqual([]);

    const wireStepIds = new Set(begins.map((event) => String(event['uuid'])));
    const liveStepIds = socket.frames
      .filter((frame) => {
        const type = itemOf(frame)?.type;
        return frame.type === 'item.started' && frame['session_id'] === session.id && (type === 'assistant_message' || type === 'reasoning');
      })
      .map((frame) => String(itemOf(frame)?.item_id).split(':')[0]!);
    expect(liveStepIds.length).toBeGreaterThanOrEqual(3);
    for (const stepId of liveStepIds) expect(wireStepIds.has(stepId)).toBe(true);
  });

  test('retries a mid-stream failure after a partial tool call without executing it or leaking it into wire', async ({ kap, model }) => {
    model.script(
      streamError(call('Write', { path: 'never-written.txt', content: 'never' }, { id: 'call_partial_never_ran' }), {
        status: 400,
        message: 'mid-stream failure',
      }),
      say('recovered after stream failure'),
    );
    const session = await kap.createSession();

    await kap.prompt(session.id, 'start a write that breaks mid-stream');
    expect((await kap.waitIdle(session.id)).last_turn_outcome).toBe('completed');

    expect(model.requests('main')).toHaveLength(2);
    expect(model.request(1).view.messages).toEqual(model.request(0).view.messages);
    expect(existsSync(join(kap.home.workspace, 'never-written.txt'))).toBe(false);

    const wire = await readMainWireRecords(kap.home, session.id);
    const loopEvents = wire
      .filter((record) => record['type'] === 'context.append_loop_event')
      .map((record) => record['event'] as Record<string, unknown>);
    expect(loopEvents.filter((event) => event['type'] === 'step.begin')).toHaveLength(1);
    expect(loopEvents.filter((event) => event['type'] === 'step.end')).toHaveLength(1);
    expect(loopEvents.filter((event) => event['type'] === 'step.end' && event['finishReason'] === 'error')).toEqual([]);
    expect(loopEvents.filter((event) => event['type'] === 'tool.call')).toEqual([]);
    expect(JSON.stringify(wire)).not.toContain('call_partial_never_ran');
  });

  test('persists turn.ended without prompt lifecycle or deferred token counting records', async ({ kap, model }) => {
    model.script(withUsage({ input: 64, output: 12 }, say('counted answer')));
    const session = await kap.createSession();
    await kap.prompt(session.id, 'count this turn');
    await kap.waitIdle(session.id);

    const wire = await readMainWireRecords(kap.home, session.id);
    const types = wire.map((record) => String(record['type']));
    const turnEnded = types.indexOf('turn.ended');
    expect(turnEnded).toBeGreaterThanOrEqual(0);
    expect(types.slice(turnEnded)).toEqual(['turn.ended']);
    expect(types.some((type) => type.startsWith('prompt.'))).toBe(false);
    expect(types.some((type) => type.startsWith('token_counting.'))).toBe(false);
  });

  test('replays identical turns after compaction, undo, fork and a server restart', async ({ kap, model }) => {
    model.script(
      withUsage({ input: 80, output: 12 }, say('first answer')),
      withUsage({ input: 90, output: 12 }, say('second answer')),
      withUsage({ input: 100, output: 12 }, say('replacement second answer')),
      withUsage({ input: 60, output: 8 }, say('forked answer')),
    );
    model.lane('compaction').script(withUsage({ input: 120, output: 30 }, say('summary of first answer')));
    const session = await kap.createSession();

    await kap.prompt(session.id, 'first question');
    await kap.waitIdle(session.id);
    await kap.compact(session.id);
    await kap.waitIdle(session.id);
    await kap.prompt(session.id, 'second question');
    await kap.waitIdle(session.id);

    const secondTurn = (await kap.turns(session.id)).find((turn) => turn['kind'] === 'agent' && turn['turn_number'] === 1)!;
    model.expectCacheBreak('undo rewrites the history', { at: 'history' });
    await kap.undo(session.id, secondTurn.turn_id);
    await kap.prompt(session.id, 'replacement second question');
    await kap.waitIdle(session.id);

    const forked = await kap.fork(session.id, { turn_index: 0, title: 'fork at first turn' });
    await kap.prompt(forked.id, 'forked follow up');
    await kap.waitIdle(forked.id);

    const beforeRestart = await kap.turns(session.id);
    const forkedBeforeRestart = await kap.turns(forked.id);
    await kap.restart();

    expect(await kap.turns(session.id)).toEqual(beforeRestart);
    expect(await kap.turns(forked.id)).toEqual(forkedBeforeRestart);
  });

  test('shows how much context the conversation left after undo, compaction, a fork and a server restart takes', async ({ kap, model }) => {
    const short = withUsage({ input: 1_000, output: 50 }, say('short answer'));
    const long = withUsage({ input: 90_000, output: 500 }, say('long answer'));
    model.script(short, long, long, withUsage({ input: 1_200, output: 50 }, say('answer from the summary')));
    model.lane('compaction').script(say('summary of the conversation'));
    const socket = await kap.connect();
    const session = await kap.createSession();
    await socket.subscribe(session.id);
    const expectShown = (sessionId: string) =>
      expect.poll(() => socket.frames.findLast((frame) => isMainContextFrame(frame, sessionId))?.['context_tokens'], { timeout: TIMEOUTS.wait });

    await kap.prompt(session.id, 'short question');
    await kap.waitIdle(session.id);
    await expectShown(session.id).toBe(1_050);
    await kap.prompt(session.id, 'long question');
    await kap.waitIdle(session.id);
    await expectShown(session.id).toBe(90_500);

    const forked = await kap.fork(session.id, { turn_index: 0, title: 'fork before the long answer' });
    await socket.subscribe(forked.id);
    await expectShown(forked.id).toBe(1_050);

    const [, longTurn] = await kap.turns(session.id);
    await kap.undo(session.id, longTurn!.turn_id);
    await expectShown(session.id).toBe(1_050);

    model.expectCacheBreak('undo rewrites the history', { at: 'history' });
    await kap.prompt(session.id, 'long question again');
    await kap.waitIdle(session.id);
    await expectShown(session.id).toBe(90_500);
    await kap.compact(session.id);
    await kap.waitIdle(session.id);
    await expectShown(session.id).toBeLessThan(90_500);
    await kap.prompt(session.id, 'go on from the summary');
    await kap.waitIdle(session.id);
    await expectShown(session.id).toBe(1_250);

    await kap.restart();
    const reopened = await kap.connect();
    for (const [sessionId, tokens] of [[session.id, 1_250], [forked.id, 1_050]] as const) {
      await reopened.subscribe(sessionId);
      expect(await reopened.waitFor((frame) => isMainContextFrame(frame, sessionId))).toMatchObject({ context_tokens: tokens });
    }
  });

  test('fails the turn on a model error that cannot be retried, and no longer reports it once the turn is undone', async ({ kap, model }) => {
    model.script(httpError(400, { message: 'testkit rejects this request' }));
    const session = await kap.createSession();

    await kap.prompt(session.id, 'hello');
    const idle = await kap.waitIdle(session.id);

    expect(idle.last_turn_outcome).toBe('failed');
    expect(model.requests()).toHaveLength(1);
    const [turn] = await kap.turns(session.id);
    expect(turn).toMatchObject({ outcome: 'failed' });
    expect(JSON.stringify(turn?.['error'])).toContain('testkit rejects this request');

    await kap.undo(session.id, turn!.turn_id);
    expect((await kap.session(session.id)).last_turn_outcome).toBeUndefined();
  });

  test('reports the kind and the HTTP status of a failed model request to a connected client, over REST and after a restart', async ({ kap, model }) => {
    model.script(httpError(401, { message: 'The API key was rejected.' }));
    const session = await kap.createSession();
    const client = await kap.connect();
    await client.subscribe(session.id);

    await kap.prompt(session.id, 'hello');
    await kap.waitIdle(session.id);
    await client.waitFor((frame) => frame.type === 'turn.ended' && frame['session_id'] === session.id);

    const failed = [{ outcome: 'failed', error: { code: 'provider.auth_error', status_code: 401, message: 'The API key was rejected.' } }];
    expect(client.turns(session.id)).toMatchObject(failed);
    expect(await kap.turns(session.id)).toMatchObject(failed);
    await kap.restart();
    expect(await kap.turns(session.id)).toMatchObject(failed);
  });

  test('reports HTTP 400 Bad Request when a failed model request carries no message, over REST and after a restart', async ({ kap, model }) => {
    model.script(httpError(400, { message: '' }));
    const session = await kap.createSession();
    await kap.prompt(session.id, 'hello');
    await kap.waitIdle(session.id);

    const failed = [{ outcome: 'failed', error: { status_code: 400, message: 'HTTP 400 Bad Request' } }];
    expect(await kap.turns(session.id)).toMatchObject(failed);
    await kap.restart();
    expect(await kap.turns(session.id)).toMatchObject(failed);
  });
  test('continues an interrupted or failed turn and refuses when nothing is left to continue or a turn is running', async ({ kap, model }) => {
    model.script(
      held('interrupted-answer', say(['half-1 ', 'half-2']), 1),
      say('resumed reply'),
      httpError(400, { message: 'synthetic upstream error' }),
      say('resumed reply'),
      httpError(400, { message: 'synthetic upstream error' }),
      say('resumed reply'),
    );
    model.lane('compaction').script(say('compacted summary'));
    const socket = await kap.connect();
    const session = await kap.createSession();
    await socket.subscribe(session.id);
    const resume = () => kap.rest.post<{ readonly continued: boolean }>(`/api/v1/sessions/${session.id}:continue`, {});
    const lastTurnAfter = async <T>(action: () => Promise<T>): Promise<{ readonly result: T; readonly turn: KapTurn | undefined }> => {
      const mark = socket.mark();
      const result = await action();
      await socket.waitFor((frame) => isMainTurnEnd(frame, session.id), { after: mark });
      return { result, turn: socket.turns(session.id).at(-1) };
    };

    await expect(resume()).rejects.toMatchObject({ code: 40940 });
    await kap.prompt(session.id, 'interrupt me');
    await model.hold('interrupted-answer').reached();
    await expect(resume()).rejects.toMatchObject({ code: 40901 });
    const interrupted = await lastTurnAfter(() => kap.cancel(session.id));
    expect(interrupted.turn).toMatchObject({ status: 'ended', outcome: 'interrupted' });

    const continued = await lastTurnAfter(resume);
    expect(continued.result).toEqual({ continued: true });
    expect(socket.turns(session.id).length).toBeGreaterThanOrEqual(2);
    expect(continued.turn?.['outcome']).toBe('completed');
    expect(continued.turn?.items.filter((item) => item.type === 'user_message')).toEqual([]);
    expect(continued.turn?.items.find((item) => item.type === 'assistant_message')?.['text']).toBe('resumed reply');
    await expect(resume()).rejects.toMatchObject({ code: 40940 });

    expect((await lastTurnAfter(() => kap.prompt(session.id, 'trigger failure'))).turn).toMatchObject({ status: 'ended', outcome: 'failed' });
    const afterFailure = await lastTurnAfter(resume);
    expect(afterFailure.result).toEqual({ continued: true });
    expect(afterFailure.turn).toMatchObject({ status: 'ended', outcome: 'completed' });
    model.expectCacheBreak('undo rewrites the history', { at: 'history' });
    await kap.undo(session.id, socket.turns(session.id)[0]!.turn_id);
    await expect(resume()).rejects.toMatchObject({ code: 40940 });

    expect((await lastTurnAfter(() => kap.prompt(session.id, 'trigger failure before compact'))).turn).toMatchObject({
      status: 'ended',
      outcome: 'failed',
    });
    expect((await lastTurnAfter(() => kap.compact(session.id))).turn).toMatchObject({ kind: 'system', outcome: 'completed' });
    const afterCompaction = await lastTurnAfter(resume);
    expect(afterCompaction.result).toEqual({ continued: true });
    expect(afterCompaction.turn).toMatchObject({ kind: 'agent', status: 'ended', outcome: 'completed' });
  });

  test('keeps the conversation across a server restart', async ({ kap, model }) => {
    model.script(say('first answer'), say('second answer'));
    const session = await kap.createSession();
    await kap.prompt(session.id, 'one');
    await kap.waitIdle(session.id);

    await kap.restart();
    expect(await kap.turns(session.id)).toHaveLength(1);
    await kap.prompt(session.id, 'two');
    await kap.waitIdle(session.id);

    const history = model.request(1).view.messages.filter((message) => !message.text.startsWith('<system-reminder>'));
    expect(history.map((message) => [message.role, message.text])).toEqual([
      ['user', 'one'],
      ['assistant', 'first answer'],
      ['user', 'two'],
    ]);
    expect(await kap.turns(session.id)).toHaveLength(2);
  });

  test('tells a resumed session about a project folder added while it was closed, with its skills', async ({ kap, model }) => {
    const app = join(kap.home.workspace, 'app');
    const lib = join(kap.home.workspace, 'lib');
    for (const dir of [app, lib]) await mkdir(join(dir, '.git'), { recursive: true });
    const libSkill = join(lib, '.agents', 'skills', 'lib-helper');
    await mkdir(libSkill, { recursive: true });
    await writeFile(join(libSkill, 'SKILL.md'), '---\nname: lib-helper\ndescription: Helps with the lib folder\n---\n\nUse the lib folder.\n');
    const project = await kap.rest.post<{ id: string; root: string }>('/api/v1/workspaces', { root: app, idempotency_key: 'resume-added-folder' });
    const session = await kap.rest.post<{ id: string }>('/api/v1/sessions', { metadata: { cwd: project.root }, workspace_id: project.id });
    model.script(say('first answer'), say('second answer'));
    await kap.prompt(session.id, 'one');
    await kap.waitIdle(session.id);

    await kap.restart();
    await kap.rest.patch(`/api/v1/workspaces/${project.id}`, { additional_dirs: [lib] });
    await kap.prompt(session.id, 'two');
    await kap.waitIdle(session.id);

    const libRoot = await realpath(join(lib, '.agents', 'skills'));
    expect(model.request(0).view.system).not.toContain(slashPathOf(libRoot));
    const reminders = model.request(1).remindersSinceReply;
    const libRealPath = slashPathOf(await realpath(lib));
    const skillListings = reminders.filter((text) => text.includes('- lib-helper:'));
    expect(skillListings).toHaveLength(1);
    expect(skillListings[0]).toContain('- lib-helper: Helps with the lib folder');
    expect(skillListings[0]).toContain(`Workspace: ${libRealPath}`);
    const dirChanges = reminders.filter((text) => text.includes('Project directory configuration changed.'));
    expect(dirChanges).toHaveLength(1);
    expect(dirChanges[0]).toContain(`Added directories: ${libRealPath}.`);
  });

  test('routes subagent requests to their own lane', async ({ kap, model }) => {
    model.script(agent({ prompt: 'inspect the workspace', description: 'scout' }), say('summary done'));
    model.lane('subagent').script(say('subagent findings'));
    const session = await kap.createSession();

    await kap.prompt(session.id, 'delegate it');
    await kap.waitIdle(session.id);

    const [subagentRequest] = model.requests('subagent');
    expect(subagentRequest?.metadata).toMatchObject({ agentRole: 'subagent' });
    expect(subagentRequest?.userTextsSinceReply.join('\n')).toContain('inspect the workspace');
    const toolResult = model.requests('main')[1]?.view.messages.find((message) => message.role === 'tool');
    expect(toolResult?.text).toContain('subagent findings');
  });

  test('reports a background subagent as a task and starts a notification turn when it completes', async ({ kap, model }) => {
    model.script(agent({ prompt: 'bg-answer-42', description: 'bg ans', run_in_background: true }), say('noted'), say('noted'));
    model.lane('subagent').script(held('background-answer', say('42')));
    const socket = await kap.connect();
    const session = await kap.createSession();
    await socket.subscribe(session.id);

    await kap.prompt(session.id, 'spawn one background agent');
    await model.hold('background-answer').reached();
    const task = await socket.waitFor((frame) => frame.type === 'task' && frame['kind'] === 'subagent' && frame['status'] === 'running');
    expect(task).toMatchObject({ session_id: session.id, agent_id: 'main', status: 'running', phase: 'working', detached: true });
    expect(task['child_agent_id']).toEqual(expect.any(String));
    await socket.waitFor((frame) => isMainTurnEnd(frame, session.id));
    model.hold('background-answer').release();

    await socket.waitFor((frame) => frame.type === 'task' && frame['task_id'] === task['task_id'] && frame['outcome'] === 'completed');
    await kap.waitIdle(session.id);
    const turns = await kap.turns(session.id);
    expect(turns.map((turn) => turn['continuation'])).toEqual(['background', 'none']);
    await socket.waitFor((frame) => isMainTurnEnd(frame, session.id) && turnOf(frame)?.turn_id === turns.at(-1)?.turn_id);
    expect(
      socket.conversation(session.id)
        .filter((frame) => isMainTurnEnd(frame, session.id))
        .map((frame) => turnOf(frame)?.['continuation']),
    ).toEqual(['background', 'none']);
    const notification = turns.find((turn) => turn.items[0]?.type === 'notification')?.items[0];
    expect(notification).toMatchObject({
      type: 'notification',
      status: 'ended',
      notification_type: 'task.completed',
      severity: 'info',
      source: { kind: 'background_task', id: task['task_id'] },
      task_id: task['task_id'],
      agent_id: task['child_agent_id'],
    });
    expect(notification?.['title']).toEqual(expect.any(String));
    expect(notification?.['title']).not.toBe('');
    expect(JSON.stringify(notification)).not.toContain('<notification');
    const agentTool = turns.flatMap((turn) => turn.items).find((item) => item.type === 'tool_call' && item['name'] === 'Agent');
    expect(agentTool?.['agent_refs']).toEqual([expect.objectContaining({ agent_id: task['child_agent_id'], role: 'child' })]);
    expect(socket.turns(session.id)).toEqual(turns);
  });

  test('points each background subagent completion notice at a file with that subagent\'s own report and gives each subagent only its own prompt', async ({ kap, model }) => {
    const lintReport = `lint report: clean ${'l'.repeat(2_100)}`;
    const auditReport = `audit report: three files ${'a'.repeat(2_100)}`;
    const lint = { prompt: 'lint the sources', description: 'lint', run_in_background: true };
    const audit = { prompt: 'audit the files', description: 'audit', run_in_background: true };
    model.script(batch(agent(lint), agent(audit)), say('both started'), say('lint noted'), say('audit noted'));
    model.scriptFor(lint.prompt, held('lint-report', say(lintReport)));
    model.scriptFor(audit.prompt, held('audit-report', say(auditReport)));
    const socket = await kap.connect();
    const session = await kap.createSession();
    await socket.subscribe(session.id);

    await kap.prompt(session.id, 'lint and audit in the background');
    await model.hold('lint-report').reached();
    await model.hold('audit-report').reached();
    await socket.waitFor((frame) => isMainTurnEnd(frame, session.id));
    const finish = async (hold: string) => {
      const before = socket.mark();
      model.hold(hold).release();
      await socket.waitFor((frame) => isMainTurnEnd(frame, session.id), { after: before });
    };
    await finish('lint-report');
    await finish('audit-report');

    const main = model.requests('main');
    expect(main).toHaveLength(4);
    const reportIn = async (request: (typeof main)[number] | undefined) => {
      const notice = request?.userTextsSinceReply.join('\n') ?? '';
      expect(notice).toContain('type="task.completed"');
      const outputFile = /<output-file path="([^"]+)"/.exec(notice)?.[1] ?? '';
      expect(outputFile).not.toBe('');
      return (await readFile(outputFile, 'utf8')).trim();
    };
    expect(await reportIn(main[2])).toBe(lintReport);
    expect(await reportIn(main[3])).toBe(auditReport);
    for (const { prompt } of [lint, audit]) {
      const requests = model.requests().filter((request) => request.firstUserText === prompt);
      expect(requests).toHaveLength(1);
      expect(requests[0]?.texts('user').map(withoutReminders).filter((text) => text !== '')).toEqual([prompt]);
    }
  });

  test('resumes a foreground subagent with its prior context after a server restart', async ({ kap, model }) => {
    model.script(agent({ prompt: 'remember the token quartz-7731 and reply with ok', description: 'child' }), say('noted'));
    model.lane('subagent').script(say('ok, remembered'));
    const session = await kap.createSession();
    const agentCalls = async () => (await kap.turns(session.id)).flatMap((turn) => turn.items).filter((item) => item.type === 'tool_call' && item['name'] === 'Agent');

    await kap.prompt(session.id, 'spawn the child');
    await kap.waitIdle(session.id);
    const [spawn] = await agentCalls();
    expect(spawn?.['agent_refs']).toEqual([expect.objectContaining({ agent_id: expect.any(String), role: 'child' })]);
    const childId = childAgentIdOf(spawn);

    await kap.restart();
    expect(await agentCalls()).toEqual([spawn]);
    model.script(agent({ prompt: 'recall the token', description: 'child again', resume: childId }), say('the child remembered'));
    model.lane('subagent').script(say('the token is quartz-7731'));
    await kap.prompt(session.id, 'resume the child');
    await kap.waitIdle(session.id);

    const resumed = model.requests('subagent')[1];
    expect(resumed?.texts('user').join('\n')).toContain('remember the token quartz-7731 and reply with ok');
    expect(resumed?.texts('assistant')).toContain('ok, remembered');
    expect(resumed?.userTextsSinceReply.join('\n')).toContain('recall the token');
    const calls = await agentCalls();
    expect(calls).toHaveLength(2);
    expect(String(calls[1]?.['output'])).toContain(`agent_id: ${childId}`);
    expect(String(calls[1]?.['output'])).toContain('the token is quartz-7731');
    const childTurns = await kap.turns(session.id, childId);
    expect(childTurns.map((turn) => turn.items[0]?.['text'])).toEqual(['remember the token quartz-7731 and reply with ok', 'recall the token']);
  });

  test('sends a new subscriber the idle main agent and its empty todo list, then pushes TodoList writes', async ({ kap, model }) => {
    model.script(todoList([{ title: 'write tests', status: 'in_progress' }, { title: 'ship', status: 'pending' }]), say('planned'));
    const socket = await kap.connect();
    const session = await kap.createSession();
    const isTodoFrame = (frame: KapFrame) => frame.type === 'todo' && frame['session_id'] === session.id && frame['agent_id'] === 'main';
    await socket.subscribe(session.id);
    expect(await socket.waitFor((frame) => isMainAgentFrame(frame, session.id))).toMatchObject({ type: 'agent', session_id: session.id, status: 'idle' });
    expect(await socket.waitFor(isTodoFrame)).toMatchObject({ type: 'todo', session_id: session.id, items: [] });

    await kap.prompt(session.id, 'plan the work');
    await kap.waitIdle(session.id);
    await socket.waitFor((frame) => isTodoFrame(frame) && (frame['items'] as readonly unknown[]).length > 0);
    expect(socket.frames.filter(isTodoFrame).at(-1)?.['items']).toEqual([
      { title: 'write tests', status: 'in_progress' },
      { title: 'ship', status: 'pending' },
    ]);
  });

  test('orders agent settings across the profile response and agent frames with profile_revision', async ({ kap }) => {
    const session = await kap.createSession();
    const socket = await kap.connect();
    await socket.subscribe(session.id);
    const initial = await socket.waitFor((frame) => isMainAgentFrame(frame, session.id));
    const initialRevision = initial['profile_revision'];
    expect(initial['permission_mode']).toBe('yolo');
    expect(initialRevision).toEqual(expect.any(Number));

    const profilePath = `/api/v1/sessions/${session.id}/profile`;
    const updated = await kap.rest.post<{ readonly agent: Readonly<Record<string, unknown>> }>(profilePath, {
      agent_config: { permission_mode: 'manual' },
    });
    expect(updated.agent['permission_mode']).toBe('manual');
    expect(updated.agent['profile_revision']).toBeGreaterThan(initialRevision as number);
    const pushed = await socket.waitFor((frame) => isMainAgentFrame(frame, session.id) && frame['permission_mode'] === 'manual');
    expect(pushed['profile_revision']).toBe(updated.agent['profile_revision']);

    const renamed = await kap.rest.post<{ readonly agent: Readonly<Record<string, unknown>> }>(profilePath, { title: 'renamed' });
    expect(renamed.agent['profile_revision']).toBe(updated.agent['profile_revision']);
  });

  test('closes a side agent with an ended agent frame and refuses to close the main agent', async ({ kap }) => {
    const session = await kap.createSession();
    const side = await kap.rest.post<{ readonly agent_id: string }>(`/api/v1/sessions/${session.id}:btw`, {});
    const sideAgent = `/api/v1/sessions/${session.id}/agents/${encodeURIComponent(side.agent_id)}`;
    const isSideAgentFrame = (frame: KapFrame) => frame.type === 'agent' && frame['session_id'] === session.id && frame['agent_id'] === side.agent_id;
    const socket = await kap.connect();
    await socket.subscribe(session.id, { agentIds: [side.agent_id] });
    await socket.waitFor(isSideAgentFrame);

    await expect(kap.rest.post(`/api/v1/sessions/${session.id}/agents/main:close`, {})).rejects.toMatchObject({ code: 40939 });
    expect(await kap.rest.post(`${sideAgent}:close`, {})).toEqual({ closed: true });
    await socket.waitFor((frame) => isSideAgentFrame(frame) && frame['status'] === 'ended');
    expect(socket.frames.filter(isSideAgentFrame).at(-1)).toMatchObject({
      type: 'agent',
      session_id: session.id,
      agent_id: side.agent_id,
      status: 'ended',
      compacting: false,
    });
    await expect(kap.rest.post(`${sideAgent}:close`, {})).rejects.toMatchObject({ code: 40401 });
    await expect(kap.rest.get(`${sideAgent}/turns`)).rejects.toMatchObject({ code: 40401 });
  });

  test('starts a side agent in the permission mode the main agent is using rather than the configured default', async ({ kap, model }) => {
    await kap.writeConfig( { ...{ ...fakeModelConfig(model), defaultPermissionMode: 'manual' }, promptPrediction: { enabled: false } });
    await kap.restart();
    const session = await kap.createSession();
    await kap.rest.post(`/api/v1/sessions/${session.id}/profile`, { agent_config: { permission_mode: 'yolo' } });
    const side = await kap.rest.post<{ readonly agent_id: string }>(`/api/v1/sessions/${session.id}:btw`, {});
    const socket = await kap.connect();
    await socket.subscribe(session.id, { agentIds: [side.agent_id] });

    const frame = await socket.waitFor((candidate) => candidate.type === 'agent' && candidate['session_id'] === session.id && candidate['agent_id'] === side.agent_id);
    expect(frame['permission_mode']).toBe('yolo');
  });

  test('keeps each MCP screenshot with its tool call when switching from text to vision after a restart', async ({ kap, model, onTestFinished }) => {
    const shots = [
      { name: 'before', png: solidPng(32, 24, [220, 30, 30, 255]) },
      { name: 'after', png: solidPng(32, 24, [30, 30, 220, 255]) },
    ];
    const preview = await startFakeMcpHttpServer({
      tools: shots.map(({ name, png }) => ({
        name,
        reply: { content: [{ type: 'image' as const, mimeType: 'image/png', data: png.toString('base64') }] },
      })),
    });
    onTestFinished(() => preview.close());
    await writeMcpConfig(join(kap.home.dataDir, 'mcp.json'), { preview: { transport: 'http', url: preview.url, deferred: false } });
    const text = fakeModelConfig(model, { modelName: 'text-model', capabilities: ['tool_use'] });
    await kap.writeConfig( { ...{
      ...text,
      defaultPermissionMode: 'yolo',
      models: { ...text.models, vision: { provider: 'testkit', model: 'vision-model', maxContextSize: 262_144, capabilities: ['tool_use', 'image_in'] } },
    }, promptPrediction: { enabled: false } });
    await kap.restart();

    const { id } = await kap.createSession();
    model.script(reply(...shots.map(({ name }) => call(`mcp__preview__${name}`, {}, { id: `shot-${name}` }))), say('Saved both.'));
    await kap.prompt(id, 'Get the before and after screenshots.');
    expect((await kap.waitIdle(id)).last_turn_outcome).toBe('completed');
    const before = model.requests('main');
    expect(before.map(request => request.view.model)).toEqual(['text-model', 'text-model']);
    const saved = before[1]!.view;
    expect(saved.messages.flatMap(message => message.parts).filter(part => part.type === 'image')).toEqual([]);
    expect(model.uploads()).toHaveLength(0);

    await kap.restart();
    await kap.rest.post(`/api/v1/sessions/${id}/profile`, { agent_config: { model: 'vision' } });
    for (const [prompt, answer] of [['Compare the saved screenshots.', 'Compared.'], ['Which one is blue?', 'The second one.']] as const) {
      model.script(say(answer));
      await kap.prompt(id, prompt);
      expect((await kap.waitIdle(id)).last_turn_outcome).toBe('completed');
      const request = model.requests('main').at(-1)!;
      expect(request.view.model).toBe('vision-model');
      expect(request.userTextsSinceReply).toContain(prompt);
      expect(model.uploads()).toHaveLength(2);
      for (const { name, png } of shots) {
        const callId = `shot-${name}`;
        const result = request.view.messages.find(message => message.callId === callId);
        const images = result?.parts.filter(part => part.type === 'image');
        expect(images, callId).toHaveLength(1);
        const upload = model.uploads().find(file => images?.[0]?.url === `ms://${file.id}`);
        expect(upload, callId).toMatchObject({ state: 'stored', fileContentType: 'image/png' });
        expect(Buffer.from(await upload!.fileBytes()), callId).toEqual(png);
      }
    }

    expect(model.requests('main')).toHaveLength(4);
    expect(preview.requests.flatMap(request => request.rpcMethods).filter(method => method === 'tools/call')).toHaveLength(2);
    for (const { name, png } of shots) {
      const original = saved.messages.find(message => message.callId === `shot-${name}`);
      const ref = original?.text.match(/kimi-file:\/\/([\w-]+)/)?.[1];
      expect(ref, name).toBeDefined();
      const media = await kap.rest.raw(`/api/v1/sessions/${id}/media/${ref}`);
      expect(media.status).toBe(200);
      expect(Buffer.from(await media.arrayBuffer()), name).toEqual(png);
    }
  });

  visionTest('exposes local session media paths to the model for pasted and steered images without persisting the labels in KAP user messages', async ({ kap, model }) => {
    const png1 = solidPng(1, 1, [0x22, 0x66, 0xcc, 0xff]);
    const png2 = solidPng(1, 1, [0xcc, 0x55, 0x22, 0xff]);
    const entered = deferred<AbortSignal>();
    let firstPath = '';
    let secondPath = '';

    model.script(
      (request, { signal }) => {
        const text = request.texts('user').join('\n');
        firstPath = /<image name="paste-1\.png" path="([^"]+)">/.exec(text)?.[1] ?? '';
        entered.resolve(signal);
        return held('before-steer-image', say(['inspecting', 'discarded']), 1);
      },
      (request) => {
        const text = request.texts('user').join('\n');
        firstPath = /<image name="paste-1\.png" path="([^"]+)">/.exec(text)?.[1] ?? '';
        secondPath = /<image name="steer-2\.png" path="([^"]+)">/.exec(text)?.[1] ?? '';
        const copyScript = [
          'const fs = require("node:fs");',
          `fs.copyFileSync(${JSON.stringify(firstPath)}, "out-1.png");`,
          `fs.copyFileSync(${JSON.stringify(secondPath)}, "out-2.png");`,
        ].join(' ');
        return bash(`node -e ${JSON.stringify(copyScript)}`);
      },
      say('copied both images'),
    );

    const socket = await kap.connect();
    const session = await kap.createSession();
    await socket.subscribe(session.id);

    const uploaded1 = await uploadImageFile(kap.origin, kap.token, png1, 'paste-1.png');
    await kap.prompt(session.id, [
      { type: 'text', text: 'copy pasted image' },
      { type: 'image', source: { kind: 'file', file_id: uploaded1.id }, name: 'paste-1.png' },
    ]);
    await model.hold('before-steer-image').reached();
    await socket.waitFor((frame) => frame.type === 'item.started' && itemOf(frame)?.type === 'assistant_message');
    expect(firstPath).not.toBe('');
    expect(model.request(0).rawBody).toContain('image_url');

    const aborted = once(await entered.promise, 'abort');
    const uploaded2 = await uploadImageFile(kap.origin, kap.token, png2, 'steer-2.png');
    await kap.steer(session.id, [
      { type: 'text', text: 'also copy steered image' },
      { type: 'image', source: { kind: 'file', file_id: uploaded2.id }, name: 'steer-2.png' },
    ]);
    await aborted;
    await kap.waitIdle(session.id);
    await socket.waitFor((frame) => isMainTurnEnd(frame, session.id));

    expect(secondPath).not.toBe('');
    expect(model.request(1).rawBody.match(/"type"\s*:\s*"image_url"/g)).toHaveLength(2);
    expect(await readFile(join(session.cwd, 'out-1.png'))).toEqual(png1);
    expect(await readFile(join(session.cwd, 'out-2.png'))).toEqual(png2);

    const turns = await kap.turns(session.id);
    const userItems = turns.flatMap((turn) => turn.items.filter((item) => item.type === 'user_message'));
    expect(JSON.stringify(userItems)).not.toContain(firstPath);
    expect(JSON.stringify(userItems)).not.toContain(secondPath);
    const wsUserItems = socket.frames.filter((frame) => itemOf(frame)?.type === 'user_message');
    expect(JSON.stringify(wsUserItems)).not.toContain(firstPath);
    expect(JSON.stringify(wsUserItems)).not.toContain(secondPath);
  });

  test('aligns compaction tokens_after with the context summary when compaction thinks', async ({ kap, model }) => {
    model.script(withUsage({ input: 80_000, output: 100 }, say('first reply')));
    model.lane('compaction').script(
      withUsage(
        { input: 80_000, output: 9_000 },
        think('long internal reasoning discarded from summary', say('Concise session summary.')),
      ),
    );
    const session = await kap.createSession();
    await kap.rest.post(`/api/v1/sessions/${session.id}/profile`, { thinking_effort: 'high' });

    await kap.prompt(session.id, 'build the feature');
    await kap.waitIdle(session.id);
    await kap.compact(session.id);
    await kap.waitIdle(session.id);

    const turns = await kap.turns(session.id);
    const compactionItem = turns
      .flatMap((turn) => turn.items)
      .find((item) => item.type === 'system' && item['kind'] === 'compaction');
    const contextSummary = await kap.rest.get<{ readonly tokens: { readonly used: number } }>(
      `/api/v1/sessions/${session.id}/context/summary`,
    );
    const tokensAfter = compactionItem?.['tokens_after'] as number | undefined;
    expect(tokensAfter).toBeDefined();
    expect(Math.abs((tokensAfter ?? 0) - contextSummary.tokens.used)).toBeLessThan(500);
  });
});

async function uploadImageFile(
  origin: string,
  token: string,
  bytes: Buffer,
  name: string,
): Promise<{ readonly id: string }> {
  const form = new FormData();
  form.append('file', new Blob([new Uint8Array(bytes)], { type: 'image/png' }), name);
  const res = await fetch(`${origin}/api/v1/files`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}` },
    body: form,
  });
  const body = (await res.json()) as { readonly code: number; readonly data: { readonly id: string } };
  expect(body.code).toBe(0);
  return body.data;
}

function snapshotOf(socket: KapSocket, sessionId: string): KapFrame | undefined {
  return socket.conversation(sessionId).find((frame) => frame.type === 'turns');
}

function itemOf(frame: KapFrame): KapItem | undefined {
  return frame['item'] as KapItem | undefined;
}

function turnOf(frame: KapFrame): KapTurn | undefined {
  return frame['turn'] as KapTurn | undefined;
}

function sessionOf(frame: KapFrame): KapSession | undefined {
  return frame['session'] as KapSession | undefined;
}

function isMainAgentFrame(frame: KapFrame, sessionId: string): boolean {
  return frame.type === 'agent' && frame['session_id'] === sessionId && frame['agent_id'] === 'main';
}

function isMainContextFrame(frame: KapFrame, sessionId: string): boolean {
  return frame.type === 'context' && frame['session_id'] === sessionId && frame['agent_id'] === 'main';
}

function isMainTurnEnd(frame: KapFrame, sessionId: string): boolean {
  return frame.type === 'turn.ended' && frame['session_id'] === sessionId && frame['agent_id'] === 'main';
}

function isTaskOutput(frame: KapFrame, taskId: string): boolean {
  return frame.type === 'task.output' && frame['task_id'] === taskId;
}

function childAgentIdOf(item: KapItem | undefined): string {
  return String((item?.['agent_refs'] as readonly { readonly agent_id: string }[] | undefined)?.[0]?.agent_id);
}

function printLine(line: string): string {
  return `printf '%s\\n' '${line.trimEnd()}'`;
}

async function readMainWireRecords(home: TestHome, sessionId: string): Promise<readonly Record<string, unknown>[]> {
  const sessions = join(home.dataDir, 'sessions');
  for (const workspace of await readdir(sessions)) {
    const wire = join(sessions, workspace, sessionId, 'agents', 'main', 'wire.jsonl');
    if (!existsSync(wire)) continue;
    const text = (await readFile(wire, 'utf8')).trim();
    return text === '' ? [] : text.split('\n').map((line) => JSON.parse(line) as Record<string, unknown>);
  }
  return [];
}

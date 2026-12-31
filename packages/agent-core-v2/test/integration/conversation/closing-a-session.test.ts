import { readdir, readFile, writeFile } from 'node:fs/promises';

import { deferred, nodeShellCommand, startFakeMcpHttpServer, TIMEOUTS, writeKimiConfig, type KimiConfig, type TestHome } from '@moonshot-ai/testkit/fixtures';
import { bash, fakeModelConfig, held, reply, say, type FakeModel } from '@moonshot-ai/testkit/model';
import { homeFixtures, modelFixtures, type HomeFixtures, type ModelFixtures } from '@moonshot-ai/testkit/vitest';
import { join, normalize } from 'pathe';
import { afterEach, expect, test as base, vi } from 'vitest';

import { IModelSystemPromptService } from '#/features/systemPrompt/model/modelSystemPrompt';
import { AgentClosed, AgentOpened, bootstrap, ensureMainAgentHandle, IAgentGoalService, IAgentLifecycleService, IAgentLoopService, IEventBus, ISessionManager, logSeed, resolveLoggingConfig, type Scope, onLoopEvent } from '#/index';
import { ISessionEventBus } from '#/app/event/eventBus';

import { stubClientIdentity } from '../../app/bootstrap/stubs';

type Facts = Readonly<Record<string, unknown>>;

const test = base.extend<ModelFixtures & HomeFixtures>({ ...modelFixtures(), ...homeFixtures() });
const ID = 'session_1';
const WAIT = { timeout: TIMEOUTS.wait };
let app: Scope | undefined;

async function start({ dataDir, home, workspace }: TestHome, model: FakeModel, config: KimiConfig = {}) {
  await model.listen();
  await writeKimiConfig(dataDir, { ...fakeModelConfig(model), defaultPermissionMode: 'yolo', promptPrediction: { enabled: false }, ...config });
  app = bootstrap(
    // Locks belong to a process, and here the one that quits is also the one that starts again.
    { homeDir: dataDir, osHomeDir: home, cwd: workspace, clientIdentity: stubClientIdentity, env: { KIMI_CODE_SESSION_LOCK: '0' } },
    logSeed(resolveLoggingConfig({ homeDir: dataDir, env: {} })),
  ).app;
  const sessions = app.accessor.get(ISessionManager);
  return { sessions, create: (sessionId = ID) => sessions.create({ sessionId, workDir: workspace, mainAgentBinding: { profile: 'agent' } }) };
}

async function quit(): Promise<void> {
  app?.dispose();
  await app?.instantiation.disposeAsync();
  app = undefined;
}

afterEach(quit);

/** The main conversation of an open session, and what its clients hear from now on. */
async function conversation(session: Awaited<ReturnType<ISessionManager['resume']>>) {
  const agent = (await ensureMainAgentHandle(session!, { binding: { profile: 'agent' } }))!.accessor;
  const loop = agent.get(IAgentLoopService);
  const heard: { readonly type: string; readonly promptId?: string }[] = [];
  const answering = deferred();
  agent.get(IEventBus).subscribe((event) => { heard.push(event); });
  onLoopEvent(agent.get(IEventBus), 'llm.delta.part', ({ part }) => { if (part.type === 'text') answering.resolve(); });
  return {
    loop,
    goals: agent.get(IAgentGoalService),
    answering: answering.promise,
    send: (promptId: string) => loop.submit({ role: 'user', content: [{ type: 'text', text: promptId }], attributes: { promptId } }),
    told: (type: string) => heard.filter((event) => event.type === type),
  };
}

async function saved({ dataDir }: TestHome): Promise<readonly Facts[]> {
  const files = (await readdir(dataDir, { recursive: true })).map((file) => normalize(file)).filter((file) => file.includes(`${ID}/`) && file.endsWith('/wire.jsonl'));
  expect(files).toHaveLength(1);
  return (await readFile(join(dataDir, files[0]!), 'utf8')).trim().split('\n').map((line) => JSON.parse(line) as Facts);
}

/** The messages of each request, without the reminders the engine adds. */
const sent = (model: FakeModel) => model.requests('main').map(({ view }) => view.messages.filter(({ role, text }) => role !== 'tool' && text !== '' && !text.startsWith('<')).map(({ text }) => text));

test('closing a session or quitting stops what it is doing, and it only goes on with the next message after it is opened again', async ({ model, testHome }) => {
  const { sessions, create } = await start(testHome, model);
  const { loop, answering, send, told } = await conversation(await create());
  const serve = nodeShellCommand('setInterval(() => {}, 1_000)');
  model.script(bash({ command: serve, description: 'Serve', run_in_background: true }), held('answer', reply(say('It runs'), say(' on port 80.')), 1));
  send('Serve it.');
  await answering;
  send('Is it up?');
  send('And now?');

  await Promise.all([sessions.close(ID), sessions.close(ID)]);
  expect(sessions.get(ID)).toBeUndefined();
  expect(() => send('Too late.')).toThrow('Agent loop disposed');
  expect(told('prompt.aborted').map(({ promptId }) => promptId).toSorted()).toEqual(['And now?', 'Is it up?', 'Serve it.']);
  expect(told('task.terminated')).toMatchObject([{ info: { description: 'Serve', status: 'killed' } }]);
  const records = await saved(testHome);
  expect(records.filter(({ type }) => type === 'turn.cancel' || type === 'turn.ended')).toMatchObject([
    { type: 'turn.cancel', turnId: 0, target: 'active', reason: 'aborted' },
    { type: 'turn.ended', turnId: 0, reason: 'cancelled' },
  ]);

  const { loop: again, goals, send: ask } = await conversation(await sessions.resume(ID));
  expect(again).not.toBe(loop);
  await again.settled();
  expect(model.requests('main')).toHaveLength(2);
  model.script(say('Not any more.'));
  ask('Still there?');
  await again.settled();
  expect(sent(model).at(-1)).toEqual(['Serve it.', 'It runs', 'Still there?']);
  expect(model.requests('main').at(-1)!.texts('user').filter((text) => text.includes('Serve killed.'))).toHaveLength(1);

  model.script(held('second answer', say('Never finished.')));
  ask('Start over.');
  await model.hold('second answer').reached();
  await goals.createGoal({ objective: 'ship' });
  await goals.cancelGoal();
  ask('Never sent.');
  await quit();
  await expect.poll(() => model.requests('main').at(-1)!.state, WAIT).toBe('aborted');
  const { loop: next, send: tell } = await conversation(await (await start(testHome, model)).sessions.resume(ID));
  model.script(say('Hello again.'));
  tell('Back.');
  await next.settled();
  expect(sent(model).at(-1)!.slice(-3)).toEqual(['Not any more.', 'Start over.', 'Back.']);
  expect(model.requests('main').at(-1)!.texts('user').filter((text) => text.includes('cancelled the current goal'))).toHaveLength(1);
  expect(model.requests('main')).toHaveLength(5);
  expect((await saved(testHome)).filter(({ type }) => type === 'turn.prompt').map(({ turnId }) => turnId)).toEqual([0, 1, 2, 3, 4]);
});

test('the first messages wait until the MCP servers have connected, and a session closed before that sends nothing', async ({ model, testHome, onTestFinished }) => {
  const connected = deferred();
  const server = await startFakeMcpHttpServer({
    tools: [{ name: 'append', inputSchema: { properties: {} } }],
    intercept: async () => { await connected.promise; return undefined; },
  });
  onTestFinished(() => server.close());
  await writeFile(join(testHome.dataDir, 'mcp.json'), JSON.stringify({ mcpServers: { notes: { type: 'http', url: server.url } } }));
  const { sessions, create } = await start(testHome, model, { extra: { mcp: { startup_wait_ms: 60_000 } } });
  const { loop, send, told } = await conversation(await create());
  const closed = await conversation(await create('session_2'));
  const archived = await conversation(await create('session_3'));
  expect(['taken back', 'first', 'second'].map((text) => send(text).acceptedAs)).toEqual(['queue', 'queue', 'queue']);
  expect(loop.cancel()).toBe(true);
  closed.send('never sent');
  archived.send('never sent either');
  const closing = Promise.all([sessions.close('session_2'), sessions.archive('session_3')]);
  await expect.poll(() => [closed, archived].flatMap((one) => one.told('prompt.aborted')).length, WAIT).toBe(2);
  expect(() => closed.send('too late')).toThrow('Agent loop disposed');
  expect(model.requests()).toEqual([]);

  model.script(say('One.'), say('Two.'));
  connected.resolve();
  await Promise.all([closing, loop.settled()]);
  expect(sent(model)).toEqual([['first'], ['first', 'One.', 'second']]);
  expect(model.requests('main')[0]!.rawBody).toContain('mcp__notes__append');
  expect(told('prompt.aborted').map(({ promptId }) => promptId)).toEqual(['taken back']);
});

test.for(['fork during startup', 'close during startup', 'close after startup'] as const)(
  'keeps bound descriptions and discovers new inline MCP tools on the first turn following a %s',
  async (action, { model, testHome, onTestFinished }) => {
    const connected = deferred();
    const server = await startFakeMcpHttpServer({
      tools: [{ name: 'read', inputSchema: { properties: {} } }],
      intercept: async () => { await connected.promise; return undefined; },
    });
    onTestFinished(() => server.close());
    await writeFile(join(testHome.dataDir, 'mcp.json'), JSON.stringify({
      mcpServers: { notes: { type: 'http', url: server.url, deferred: false } },
    }));
    const { sessions, create } = await start(testHome, model, { extra: { mcp: { startup_wait_ms: 60_000 } } });
    vi.spyOn(app!.accessor.get(IModelSystemPromptService), 'resolveForModel').mockResolvedValueOnce({
      configVersion: 7,
      toolDescriptions: new Map([['Bash', 'Bound shell guidance.']]),
    });
    const parent = await conversation(await create());
    const resumeId = action === 'fork during startup' ? 'fork' : ID;
    let closing: Promise<void> | undefined;
    const expectedAborted = action === 'close during startup' ? 1 : 0;
    try {
      if (action === 'fork during startup') {
        await sessions.fork({ sourceSessionId: ID, newSessionId: resumeId });
      } else if (action === 'close during startup') {
        parent.send('never sent');
        closing = sessions.close(ID);
      }
      await expect.poll(() => parent.told('prompt.aborted').length, WAIT).toBe(expectedAborted);
    } finally {
      connected.resolve();
    }
    await parent.loop.ready();
    await (closing ?? sessions.close(ID));
    await quit();

    server.addTool({ name: 'append', inputSchema: { properties: {} } });
    const next = await start(testHome, model);
    const resumed = await conversation(await next.sessions.resume(resumeId));
    model.script(say('Done.'));
    resumed.send('Continue.');
    await resumed.loop.settled();
    const tools = model.requests('main')[0]!.view.tools;
    expect(tools.find((tool) => tool.name === 'Bash')?.description).toBe('Bound shell guidance.');
    expect(tools.some((tool) => tool.name === 'mcp__notes__append')).toBe(true);
  },
);

test('a fork takes what was said so far, and the session it came from answers all its messages', async ({ model, testHome }) => {
  const { sessions, create } = await start(testHome, model);
  const { loop, send } = await conversation(await create());
  const fork = (newSessionId: string) => sessions.fork({ sourceSessionId: ID, newSessionId });
  model.script(held('one', say('One.')), say('Two.'), say('Three.'));
  send('one');
  await model.hold('one').reached();
  send('two');
  await fork('while_answering');
  expect(loop.snapshot()).toMatchObject({ state: 'running', queue: [{ attributes: { promptId: 'two' } }] });
  model.hold('one').release();
  await loop.settled();

  const forking = fork('while_idle');
  await expect.poll(() => loop.snapshot().paused, { ...WAIT, interval: 0 }).toBe(true);
  expect(send('three').acceptedAs).toBe('queue');
  await forking;
  await loop.settled();
  for (const id of ['while_answering', 'while_idle']) {
    const copy = await conversation(await sessions.resume(id));
    model.script(say('Copied.'));
    copy.send(id);
    await copy.loop.settled();
  }
  expect(sent(model)).toEqual([
    ['one'],
    ['one', 'One.', 'two'],
    ['one', 'One.', 'two', 'Two.', 'three'],
    ['one', 'while_answering'],
    ['one', 'One.', 'two', 'Two.', 'while_idle'],
  ]);
});

test('agent open/close lifecycle wraps scope init, precedes the MCP barrier and turns, and never lands in the wire journal', async ({ model, testHome, onTestFinished }) => {
  const connected = deferred();
  const mcpReached = deferred();
  const server = await startFakeMcpHttpServer({
    tools: [{ name: 'append', inputSchema: { properties: {} } }],
    intercept: async () => { mcpReached.resolve(); await connected.promise; return undefined; },
  });
  onTestFinished(() => server.close());
  await writeFile(join(testHome.dataDir, 'mcp.json'), JSON.stringify({ mcpServers: { notes: { type: 'http', url: server.url } } }));
  const { sessions } = await start(testHome, model, { extra: { mcp: { startup_wait_ms: 60_000 } } });
  const session = await sessions.create({ sessionId: ID, workDir: testHome.workspace });
  const lifecycle = session!.accessor.get(IAgentLifecycleService);
  const bus = session!.accessor.get(ISessionEventBus);

  const timeline: string[] = [];
  const busOrder: string[] = [];
  const loopTypes: string[] = [];
  let openedLoop: unknown;
  const lifecycleNames = new Set<unknown>(['agent.opening', 'agent.opened', 'agent.closing', 'agent.closed']);
  bus.subscribe((event) => {
    if (lifecycleNames.has(event.type)) busOrder.push(event.type);
  });
  const watch = (target: typeof lifecycle, sessionBus: typeof bus) => {
    target.registerOpeningHook((event) => {
      expect(target.handleOf(event.agentId)).toBeUndefined();
      timeline.push(`opening:${event.agentId}:${event.source}:${String(event.reopened)}`);
    });
    sessionBus.subscribe(AgentOpened, (event) => {
      timeline.push(`opened:${event.agentId}`);
      expect(sessionBus.sourceOf(event)).toBe(target.get(event.agentId));
      const loop = target.handleOf(event.agentId)!.accessor.get(IAgentLoopService).loop;
      openedLoop = loop;
      loop.subscribe((e) => loopTypes.push(e.type));
    });
    target.registerClosingHook((event) => timeline.push(`closing:${event.agentId}:${event.reason}`));
    sessionBus.subscribe(AgentClosed, (event) => timeline.push(`closed:${event.agentId}:${event.reason}`));
  };
  watch(lifecycle, bus);

  await lifecycle.create({ agentId: 'main', binding: { profile: 'agent' } });
  expect(timeline).toEqual(['opening:main:startup:false', 'opened:main']);
  const loop = lifecycle.handleOf('main')!.accessor.get(IAgentLoopService);
  expect(loop.loop).toBe(openedLoop);

  await mcpReached.promise;
  const ack = loop.submit({ role: 'user', content: [{ type: 'text', text: 'first' }], attributes: { promptId: 'first' } });
  expect(ack.acceptedAs).toBe('queue');
  expect(model.requests()).toEqual([]);
  expect(loopTypes).not.toContain('turn.started');
  expect(timeline).toEqual(['opening:main:startup:false', 'opened:main']);

  model.script(say('One.'));
  connected.resolve();
  await loop.settled();
  expect(sent(model)).toEqual([['first']]);
  expect(loopTypes).toContain('turn.started');
  expect(loopTypes).toContain('step.started');
  expect(timeline.indexOf('opened:main')).toBe(1);

  await sessions.close(ID);
  expect(timeline).toEqual([
    'opening:main:startup:false',
    'opened:main',
    'closing:main:session_close',
    'closed:main:session_close',
  ]);
  expect(busOrder).toEqual(['agent.opened', 'agent.closed']);
  expect((await saved(testHome)).some(({ type }) => lifecycleNames.has(type))).toBe(false);

  const reopenedSession = await sessions.resume(ID);
  expect(reopenedSession).toBeDefined();
  const reopenedLifecycle = reopenedSession!.accessor.get(IAgentLifecycleService);
  const existing = reopenedLifecycle.get('main');
  if (existing !== undefined) await reopenedLifecycle.remove(existing);
  timeline.length = 0;
  busOrder.length = 0;
  loopTypes.length = 0;
  const reopenedBus = reopenedSession!.accessor.get(ISessionEventBus);
  reopenedBus.subscribe((event) => {
    if (lifecycleNames.has(event.type)) busOrder.push(event.type);
  });
  watch(reopenedLifecycle, reopenedBus);

  const handle = await ensureMainAgentHandle(reopenedSession!, { binding: { profile: 'agent' } });
  expect(handle).toBeDefined();
  expect(timeline).toEqual(['opening:main:resume:true', 'opened:main']);
  expect(busOrder).toEqual(['agent.opened']);

  model.script(say('Two.'));
  const reopenedLoop = handle!.accessor.get(IAgentLoopService);
  reopenedLoop.submit({ role: 'user', content: [{ type: 'text', text: 'second' }], attributes: { promptId: 'second' } });
  await reopenedLoop.settled();
  expect(sent(model).at(-1)).toEqual(['first', 'One.', 'second']);
  expect(loopTypes).toContain('turn.started');
  expect(loopTypes).toContain('step.started');
  expect((await saved(testHome)).some(({ type }) => lifecycleNames.has(type))).toBe(false);

  await sessions.close(ID);
  expect(timeline).toEqual([
    'opening:main:resume:true',
    'opened:main',
    'closing:main:session_close',
    'closed:main:session_close',
  ]);
  expect([AgentOpened.type, AgentClosed.type]).toEqual(['agent.opened', 'agent.closed']);
});
